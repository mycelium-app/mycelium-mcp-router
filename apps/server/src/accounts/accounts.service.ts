import { randomUUID } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'
import { z } from 'zod'

import { seal, unseal } from '../auth/tokens.js'
import { CLOCK, type Clock } from '../common/clock.js'
import { badRequest, conflict, notFound } from '../common/problem.js'
import { trimmedAt } from '../common/values.js'
import { CONFIG, type Config } from '../config/config.js'
import {
  ACCOUNTS_PATH,
  EXPIRES_SOON_DAYS,
  MOST_NAME_TRIES,
  SERVICES_VERSION,
  SESSION_MARGIN_MS,
  SIGN_IN_MINUTES,
} from '../constants.js'
import { Unreachable } from '../services/http.js'
import {
  type BrowserSignIn,
  type Credentials,
  type Fact,
  LoginRefused,
  type MentionSource,
  type Service,
  ServiceError,
  type ServiceSession,
  SessionRefused,
  type Settings,
  type ToolDefinition,
  type ToolOutput,
} from '../services/service.js'
import { SERVICES } from '../services/services.js'
import { MentionsService } from '../mentions/mentions.service.js'
import { ListenersService } from '../mentions/listeners.service.js'
import { type AccountRow, AccountsRepository } from './accounts.repository.js'
import type {
  Account,
  AccountAction,
  AccountChange,
  AccountCheck,
  AccountStatus,
  CheckedLogin,
  NewAccount,
  SavedApps,
  ServiceDescriptions,
} from './accounts.schemas.js'
import { AccountChanges } from './account-changes.js'
import { SealingService } from './sealing.js'

const DAY_MS = 86_400_000
const MINUTE_MS = 60_000
const SIGN_IN_PURPOSE = 'service-sign-in'
const NAME_TAKEN = 'Enter a different name. Another account already has this one.'
const NOT_ON_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]+/u

const NEEDS_LOGIN = new Set<AccountStatus>(['needs_sign_in', 'expired', 'login_refused'])

const pendingSignIn = z.object({ accountId: z.uuid(), ownerId: z.uuid(), until: z.number() })

export type ToolAccount = {
  id: string
  name: string
  tool: string
  service: string
  icon: { paths: string[] }
  state: 'connected' | 'needs_login'
  expires_at?: number
}

export type OfferedTool = ToolDefinition & {
  accountId: string
  accountName: string
  offeredAs: string
  account: ToolAccount
}

function slug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/gu, '_')
    .replaceAll(/^_+|_+$/g, '')
}

@Injectable()
export class AccountsService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(SERVICES) private readonly services: Service[],
    @Inject(AccountsRepository) private readonly accounts: AccountsRepository,
    @Inject(SealingService) private readonly sealing: SealingService,
    @Inject(MentionsService) private readonly mentions: MentionsService,
    @Inject(ListenersService) private readonly listeners: ListenersService,
    @Inject(AccountChanges) private readonly changes: AccountChanges,
  ) {}

  async check(ownerId: string, request: AccountCheck): Promise<CheckedLogin> {
    const service = this.serviceOf(request.kind)
    const { found } = await this.verified(service, await this.entered(ownerId, service, request))

    return { found: found ?? null }
  }

  async create(ownerId: string, request: NewAccount): Promise<Account & CheckedLogin> {
    const service = this.serviceOf(request.kind)
    const namedByService = !request.name && service.signIn?.nameOf !== undefined
    const name = namedByService ? await this.freeName(ownerId, service.title) : request.name

    await this.checkName(ownerId, name)
    this.checkExpiry(request.tokenExpiresAt)

    const credentials = await this.entered(ownerId, service, request)
    const { settings, found } = await this.verified(service, credentials)
    const id = randomUUID()
    const created = await this.accounts.create({
      id,
      ownerId,
      kind: service.kind,
      name,
      toolPrefix: await this.freePrefix(ownerId, name),
      namedByService,
      address: credentials.address,
      account: credentials.account || null,
      settings: this.sealedSettings(id, { ...credentials.settings, ...settings }),
      secret: this.sealing.seal({ accountId: id, field: 'secret' }, credentials.secret),
      tokenExpiresAt: request.tokenExpiresAt,
    })

    if (!created) {
      throw nameTaken()
    }

    this.listeners.start(id)
    this.changes.changed.next()

    return { ...this.described(created), found: found ?? null }
  }

  async mentionsOf(
    ownerId: string,
    id: string,
  ): Promise<{ source: MentionSource | undefined; credentials: Credentials }> {
    const row = await this.found(ownerId, id)

    return { source: this.serviceOf(row.kind).mentions, credentials: this.credentialsOf(row) }
  }

  async get(ownerId: string, id: string): Promise<Account> {
    return this.described(await this.found(ownerId, id))
  }

  describedServices(): ServiceDescriptions {
    return {
      version: SERVICES_VERSION,
      services: this.services.map((service) => ({
        id: service.kind,
        title: service.title,
        icon: { paths: service.icon },
        rows: service.rows,
        signIn: service.signIn ? { required: needsSignIn(service) } : null,
        reusesApps: service.signIn?.appOf !== undefined,
        canChangeLogin: service.canChangeLogin ?? true,
        submitLabel: service.submitLabel ?? null,
        abilities: service.mentions ? ['mentions'] : [],
      })),
    }
  }

  async savedApps(ownerId: string, kind: string): Promise<SavedApps> {
    const { appOf } = this.serviceOf(kind).signIn ?? {}
    const rows = appOf ? await this.accounts.list(ownerId) : []
    const apps = new Map(
      rows
        .filter((row) => row.kind === kind)
        .map((row) => ({
          accountId: row.id,
          name: row.name,
          identifier: appOf?.(this.credentialsOf(row)) ?? '',
        }))
        .map((app) => [app.identifier, app]),
    )

    return { callbackAddress: this.callbackAddress(kind), apps: [...apps.values()] }
  }

  async list(ownerId: string): Promise<Account[]> {
    const rows = await this.accounts.list(ownerId)

    return rows.map((row) => this.described(row))
  }

  async update(ownerId: string, id: string, change: AccountChange): Promise<Account> {
    const row = await this.found(ownerId, id)
    const service = this.serviceOf(row.kind)

    if (change.name !== undefined) {
      await this.checkName(ownerId, change.name, id)
    }

    this.checkExpiry(change.tokenExpiresAt ?? null)

    const changesLogin =
      change.address !== undefined ||
      change.account !== undefined ||
      change.secret !== undefined ||
      change.settings !== undefined
    const login = changesLogin ? await this.changedLogin(service, row, change) : {}

    await this.accounts.update(id, {
      ...login,
      enabled: change.enabled ?? row.enabled,
      name: change.name ?? row.name,
      namedByService: change.name === undefined && row.namedByService,
      tokenExpiresAt: change.tokenExpiresAt === undefined ? row.tokenExpiresAt : change.tokenExpiresAt,
    })
    service.forget?.(id)

    if (changesLogin || (change.enabled ?? row.enabled) !== row.enabled) {
      this.listeners.stop(id)
      await this.mentions.deleteForAccount(id)
      this.listeners.start(id)
    }

    this.changes.changed.next()

    return this.described(await this.found(ownerId, id))
  }

  async delete(ownerId: string, id: string): Promise<void> {
    const row = await this.found(ownerId, id)

    await this.accounts.delete(ownerId, id)
    this.serviceOf(row.kind).forget?.(id)
    this.listeners.stop(id)
    this.changes.changed.next()
  }

  async startSignIn(ownerId: string, id: string): Promise<{ address: string }> {
    const row = await this.found(ownerId, id)
    const state = seal(this.config.sessionSecret, SIGN_IN_PURPOSE, {
      accountId: id,
      ownerId,
      until: this.clock.now().getTime() + SIGN_IN_MINUTES * MINUTE_MS,
    })

    return {
      address: this.signInOf(row).address(this.credentialsOf(row), this.callbackAddress(row.kind), state),
    }
  }

  async finishSignIn(ownerId: string, kind: string, query: URLSearchParams): Promise<Account> {
    const pending = pendingSignIn.safeParse(
      unseal(this.config.sessionSecret, SIGN_IN_PURPOSE, query.get('state') ?? ''),
    )

    if (
      !pending.success ||
      pending.data.ownerId !== ownerId ||
      pending.data.until < this.clock.now().getTime()
    ) {
      throw badRequest('sign_in_expired', 'This sign-in has expired. Start it again.')
    }

    const row = await this.found(ownerId, pending.data.accountId)

    if (row.kind !== kind) {
      throw badRequest('sign_in_expired', 'This sign-in has expired. Start it again.')
    }

    const signIn = this.signInOf(row)
    const credentials = this.credentialsOf(row)
    let session: ServiceSession

    try {
      session = await signIn.finish(credentials, query, this.callbackAddress(kind))
    } catch (error) {
      if (!(error instanceof ServiceError)) {
        throw error
      }

      await this.accounts.update(row.id, { lastError: error.message })
      this.changes.changed.next()

      return this.described(await this.found(ownerId, row.id))
    }

    await this.accounts.update(row.id, {
      ...this.sealedSession(row.id, session),
      signedInAt: this.clock.now(),
      lastError: null,
      loginRefused: false,
    })
    await this.nameAfterService(row, signIn, { ...credentials, session: session.access })
    this.changes.changed.next()

    return this.described(await this.found(ownerId, row.id))
  }

  async signOut(ownerId: string, id: string): Promise<void> {
    const row = await this.found(ownerId, id)

    this.signInOf(row)
    await this.accounts.update(row.id, { session: null, refreshToken: null, sessionExpiresAt: null })
    this.changes.changed.next()
  }

  async tools(ownerId: string): Promise<OfferedTool[]> {
    const rows = await this.accounts.list(ownerId)

    return rows
      .filter((row) => row.enabled)
      .flatMap((row) => {
        const service = this.serviceOf(row.kind)
        const status = this.statusOf(row, service)
        const state = NEEDS_LOGIN.has(status) ? 'needs_login' : 'connected'

        return service.tools.map((tool) => ({
          ...tool,
          accountId: row.id,
          accountName: row.name,
          offeredAs: `${row.toolPrefix}__${tool.name}`,
          account: {
            id: row.id,
            name: row.name,
            tool: tool.name,
            service: service.title,
            icon: { paths: service.icon },
            state,
            ...(row.tokenExpiresAt && { expires_at: row.tokenExpiresAt.getTime() }),
          },
        }))
      })
  }

  async call(
    ownerId: string,
    tool: OfferedTool,
    args: unknown,
    { saves }: { saves: boolean },
  ): Promise<ToolOutput> {
    const row = await this.found(ownerId, tool.accountId)
    const { otherAccounts } = tool
    const allowed = new Set(
      (await this.accounts.list(ownerId)).filter((each) => each.enabled).map((each) => each.id),
    )
    const isRefused = otherAccounts?.arguments
      .map((name) => trimmedAt(args, name)?.toLowerCase())
      .some((id) => id !== undefined && id !== row.id && !allowed.has(id))

    if (otherAccounts && isRefused) {
      throw new ServiceError(otherAccounts.refusal)
    }

    try {
      const output = await this.run(row, tool.name, args, saves)
      await this.accounts.update(row.id, { lastUsedAt: this.clock.now(), lastError: null })
      await this.changes.setLoginRefused(row, false)

      return output
    } catch (error) {
      if (error instanceof ServiceError) {
        await this.accounts.update(row.id, { lastUsedAt: this.clock.now(), lastError: error.message })
      }

      if (error instanceof LoginRefused) {
        await this.changes.setLoginRefused(row, true)
      }

      throw error
    }
  }

  private async run(row: AccountRow, tool: string, args: unknown, saves: boolean) {
    const service = this.serviceOf(row.kind)
    const callWith = (credentials: Credentials) =>
      service.call(
        {
          accountId: row.id,
          credentials,
          saves,
          siblings: () => this.siblings(row.ownerId, row.kind),
        },
        tool,
        args,
      )
    const credentials = this.credentialsOf(row)
    const { signIn } = service

    if (!signIn) {
      return callWith(credentials)
    }

    const isExpiring =
      signIn.refresh &&
      row.sessionExpiresAt &&
      row.sessionExpiresAt.getTime() - this.clock.now().getTime() < SESSION_MARGIN_MS
    const session = isExpiring ? await this.renewed(row.id, signIn, credentials.session) : credentials.session

    try {
      return await callWith({ ...credentials, session })
    } catch (error) {
      if (!(error instanceof SessionRefused)) {
        throw error
      }
    }

    const renewed = await this.renewed(row.id, signIn, session)

    try {
      return await callWith({ ...credentials, session: renewed })
    } catch (error) {
      throw error instanceof SessionRefused ? new ServiceError(signIn.required) : error
    }
  }

  private async renewed(accountId: string, signIn: BrowserSignIn, used: string | null): Promise<string> {
    let hasEnded = false
    const session = await this.accounts.withLocked(accountId, async (row, accounts) => {
      if (!row) {
        return undefined
      }

      const credentials = this.credentialsOf(row)

      if (credentials.session !== used) {
        return credentials.session ?? undefined
      }

      const fresh = row.refreshToken && (await this.refreshed(signIn, credentials, row, row.refreshToken))

      await accounts.update(
        accountId,
        fresh
          ? this.sealedSession(accountId, fresh)
          : { session: null, refreshToken: null, sessionExpiresAt: null },
      )

      hasEnded = !fresh && row.session !== null

      return fresh ? fresh.access : undefined
    })

    if (hasEnded) {
      this.changes.changed.next()
    }

    if (!session) {
      throw new ServiceError(signIn.required)
    }

    return session
  }

  private async refreshed(
    signIn: BrowserSignIn,
    credentials: Credentials,
    row: AccountRow,
    sealedToken: string,
  ): Promise<ServiceSession | undefined> {
    const token = this.sealing.open({ accountId: row.id, field: 'refresh_token' }, sealedToken)

    try {
      const fresh = await signIn.refresh?.(credentials, token)

      return fresh && { ...fresh, refresh: fresh.refresh ?? token }
    } catch (error) {
      if (error instanceof SessionRefused) {
        return undefined
      }

      throw error instanceof Unreachable
        ? new ServiceError(
            `Mycelium could not reach ${this.serviceOf(row.kind).title}. Try again in a moment.`,
          )
        : error
    }
  }

  private async siblings(ownerId: string, kind: string) {
    const rows = await this.accounts.list(ownerId)

    return rows
      .filter((row) => row.kind === kind && row.enabled)
      .map((row) => ({ id: row.id, name: row.name, credentials: this.credentialsOf(row) }))
  }

  private async nameAfterService(
    row: AccountRow,
    signIn: BrowserSignIn,
    credentials: Credentials,
  ): Promise<void> {
    const found = await signIn.nameOf?.(credentials).catch(() => undefined)
    const account = found?.split(NOT_ON_ONE_LINE).join(' ').trim()

    if (!account) {
      return
    }

    const name = row.namedByService ? await this.freeName(row.ownerId, account, row.id) : row.name

    await this.accounts.update(row.id, {
      account,
      name,
      namedByService: false,
      toolPrefix: row.namedByService ? await this.freePrefix(row.ownerId, name, row.id) : row.toolPrefix,
    })
  }

  private async entered(ownerId: string, service: Service, request: AccountCheck): Promise<Credentials> {
    if (request.sameAppAs) {
      const app = await this.found(ownerId, request.sameAppAs)

      if (app.kind !== service.kind || !service.signIn?.refresh) {
        throw badRequest(
          'app_invalid',
          `Choose one of your ${service.title} accounts to copy the app from.`,
          [{ field: 'sameAppAs', message: `Choose one of your ${service.title} accounts.` }],
        )
      }

      const { address, secret, settings } = this.credentialsOf(app)

      return { address, account: '', secret, settings, session: null }
    }

    if (service.accountPrompt && !request.account) {
      throw wrongField('account_required', 'account', service.accountPrompt)
    }

    if (!request.secret) {
      throw wrongField('api_key_required', 'secret', service.secretPrompt)
    }

    const settings = await this.explained('settings_invalid', async () =>
      service.readSettings({ ...request.settings }),
    )

    return {
      address: this.addressOf(service, request.address),
      account: request.account,
      secret: request.secret,
      settings,
      session: null,
    }
  }

  private async changedLogin(service: Service, row: AccountRow, change: AccountChange) {
    const current = this.credentialsOf(row)
    const identifier = service.signIn?.appOf?.(current)
    const kept = Object.fromEntries(
      service.secretSettings.map((name) => [name, current.settings[name]]).filter(([, value]) => value),
    )
    const credentials = await this.entered(row.ownerId, service, {
      kind: row.kind,
      address: change.address ?? current.address,
      account: change.account ?? identifier ?? current.account,
      secret: change.secret ?? current.secret,
      settings: change.settings ? { ...kept, ...change.settings } : current.settings,
    })

    if (credentials.address !== current.address && change.secret === undefined) {
      throw wrongField('api_key_required', 'secret', 'Enter the login again when you change the address.')
    }

    const { settings } = await this.verified(service, credentials)

    return {
      address: credentials.address,
      account: change.account ?? row.account,
      settings: this.sealedSettings(row.id, { ...credentials.settings, ...settings }),
      secret: this.sealing.seal({ accountId: row.id, field: 'secret' }, credentials.secret),
      lastError: null,
      loginRefused: false,
    }
  }

  private addressOf(service: Service, entered: string): string {
    if (!service.needsAddress) {
      return ''
    }

    const address = URL.parse(entered || (service.defaultAddress ?? ''))

    if (!address || !['http:', 'https:'].includes(address.protocol) || !address.hostname) {
      throw wrongField(
        'url_invalid',
        'address',
        'Enter the server address, starting with http:// or https://, for example https://example.com.',
      )
    }

    if (address.username || address.password) {
      throw wrongField(
        'url_invalid',
        'address',
        'Enter the server address without a username or password, for example https://example.com.',
      )
    }

    return address.href
  }

  private verified(service: Service, credentials: Credentials) {
    return this.explained('service_refused', () => service.verify(credentials))
  }

  private async explained<T>(code: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      if (error instanceof ServiceError) {
        throw wrongField(code, error.field, error.message)
      }

      throw error
    }
  }

  private async checkName(ownerId: string, name: string, except?: string): Promise<void> {
    if (NOT_ON_ONE_LINE.test(name)) {
      throw wrongField('name_invalid', 'name', 'Enter the name on one line, without control characters.')
    }

    if (!slug(name)) {
      throw wrongField('name_required', 'name', 'Enter a name for this account, using letters or numbers.')
    }

    const rows = await this.accounts.list(ownerId)

    if (slug(name) === 'mycelium' || rows.some((row) => row.id !== except && slug(row.name) === slug(name))) {
      throw nameTaken()
    }
  }

  private async freeName(ownerId: string, base: string, except?: string): Promise<string> {
    const rows = await this.accounts.list(ownerId)
    const taken = new Set(rows.filter((row) => row.id !== except).map((row) => slug(row.name)))

    return firstFree(
      (number) => (number === 1 ? base : `${base} ${number}`),
      (name) => !taken.has(slug(name)),
    )
  }

  private async freePrefix(ownerId: string, name: string, except?: string): Promise<string> {
    const rows = await this.accounts.list(ownerId)
    const taken = new Set(rows.filter((row) => row.id !== except).map((row) => row.toolPrefix))

    return firstFree(
      (number) => (number === 1 ? slug(name) : `${slug(name)}_${number}`),
      (prefix) => !taken.has(prefix),
    )
  }

  private checkExpiry(expiresAt: Date | null): void {
    if (expiresAt && expiresAt <= this.clock.now()) {
      throw wrongField('expiry_in_past', 'tokenExpiresAt', 'Choose an expiry date in the future.')
    }
  }

  private async found(ownerId: string, id: string): Promise<AccountRow> {
    const row = await this.accounts.find(ownerId, id)

    if (!row) {
      throw notFound('That account')
    }

    return row
  }

  private serviceOf(kind: string): Service {
    const service = this.services.find((each) => each.kind === kind)

    if (!service) {
      throw badRequest('kind_invalid', 'Choose one of the services this router offers.')
    }

    return service
  }

  private signInOf(row: AccountRow): BrowserSignIn {
    const { signIn, title } = this.serviceOf(row.kind)

    if (!signIn) {
      throw badRequest('no_sign_in', `${title} has no sign-in in the browser.`)
    }

    return signIn
  }

  private callbackAddress(kind: string): string {
    return `${this.config.origin}${ACCOUNTS_PATH}/callback/${kind}`
  }

  private credentialsOf(row: AccountRow): Credentials {
    return this.sealing.credentialsOf(row)
  }

  private sealedSettings(accountId: string, settings: Settings): string {
    return this.sealing.seal({ accountId, field: 'settings' }, JSON.stringify(settings))
  }

  private sealedSession(accountId: string, session: ServiceSession) {
    return {
      session: this.sealing.seal({ accountId, field: 'session' }, session.access),
      refreshToken:
        session.refresh && this.sealing.seal({ accountId, field: 'refresh_token' }, session.refresh),
      sessionExpiresAt: session.expiresAt,
    }
  }

  private statusOf(row: AccountRow, service: Service): AccountStatus {
    const now = this.clock.now().getTime()
    const expiresAt = row.tokenExpiresAt?.getTime() ?? Infinity

    if (!row.enabled) {
      return 'off'
    }

    if (needsSignIn(service) && !row.session) {
      return 'needs_sign_in'
    }

    if (expiresAt <= now) {
      return 'expired'
    }

    if (row.loginRefused) {
      return 'login_refused'
    }

    return expiresAt - now < EXPIRES_SOON_DAYS * DAY_MS ? 'expires_soon' : 'connected'
  }

  private described(row: AccountRow): Account {
    const service = this.serviceOf(row.kind)
    const credentials = this.credentialsOf(row)
    const { settings } = credentials
    const { nameOf, appOf } = service.signIn ?? {}
    const isNamed = row.session !== null && nameOf !== undefined && row.account !== appOf?.(credentials)
    const isSecret = ([name]: [string, unknown]) => service.secretSettings.includes(name)

    const status = this.statusOf(row, service)
    const signedInAs = row.botName ?? (isNamed ? row.account : null)

    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      toolPrefix: row.toolPrefix,
      address: row.address,
      account: row.account,
      settings: Object.fromEntries(Object.entries(settings).filter((entry) => !isSecret(entry))),
      secretSettings: Object.entries(settings)
        .filter(isSecret)
        .map(([name]) => name),
      status,
      facts: factsOf(service, row, signedInAs),
      action: actionOf(service, status, row.session !== null),
      enabled: row.enabled,
      signedIn: row.session !== null,
      signedInAs,
      signedInAt: row.signedInAt,
      tokenExpiresAt: row.tokenExpiresAt,
      createdAt: row.createdAt,
      lastUsedAt: row.lastUsedAt,
      lastError: row.lastError,
      mentions: service.mentions ? { lastAt: row.mentionsLastAt, error: row.mentionsError } : null,
      tools: service.tools.map(({ name, description, effect }) => ({ name, description, effect })),
    }
  }
}

function needsSignIn(service: Service): boolean {
  return service.signIn?.refresh !== undefined
}

function factsOf(service: Service, row: AccountRow, signedInAs: string | null): Fact[] {
  const { signedInAsLabel, stateLabel } = service.signIn ?? {}
  const hasAddress = service.rows.flat().some(({ key }) => key === 'address')
  const address = row.address.replace(/^https:\/\//, '').replace(/\/+$/, '')
  const facts = [
    { label: hasAddress ? 'Address' : undefined, value: address },
    { label: service.accountLabel, value: row.account },
    { label: signedInAsLabel, value: signedInAs },
    { label: stateLabel, value: row.session === null ? 'Needs sign-in' : 'Signed in' },
  ]

  return facts.flatMap(({ label, value }) => (label && value ? [{ label, value }] : []))
}

function actionOf(service: Service, status: AccountStatus, isSignedIn: boolean): AccountAction {
  if (status === 'off') {
    return null
  }

  if (status === 'login_refused') {
    return 'replace_login'
  }

  if (service.signIn) {
    return isSignedIn && status !== 'needs_sign_in' ? null : 'sign_in'
  }

  return status === 'connected' ? null : 'replace_login'
}

function nameTaken() {
  return conflict('name_taken', NAME_TAKEN, [{ field: 'name', message: NAME_TAKEN }])
}

function wrongField(code: string, field: string, message: string) {
  return badRequest(code, message, [{ field, message }])
}

function firstFree(candidate: (number: number) => string, isFree: (candidate: string) => boolean): string {
  for (let number = 1; number < MOST_NAME_TRIES; number += 1) {
    if (isFree(candidate(number))) {
      return candidate(number)
    }
  }

  throw conflict('name_taken', 'Enter a name for this account. Every name the router tried is taken.')
}
