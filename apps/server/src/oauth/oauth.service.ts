import { createHash } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'
import { z } from 'zod'

import type { Person } from '../auth/actor.js'
import { hashToken, newToken, seal, unseal } from '../auth/tokens.js'
import { AppsService } from '../apps/apps.service.js'
import type { Tokens } from '../apps/apps.schemas.js'
import { CLOCK, type Clock } from '../common/clock.js'
import { badRequest } from '../common/problem.js'
import { CONFIG, type Config } from '../config/config.js'
import { AUTHORIZATION_CODE_SECONDS, MCP_PATH } from '../constants.js'
import { OauthRepository } from './oauth.repository.js'
import type {
  Authorization,
  AuthorizationAnswer,
  AuthorizationDetails,
  Registration,
  TokenRequest,
} from './oauth.schemas.js'

const client = z.object({ name: z.string(), redirectUris: z.array(z.string()) })

type Client = z.infer<typeof client>

const SECOND_MS = 1000

const anyPort = (url: URL) => `${url.protocol}//${url.hostname}${url.pathname}${url.search}`

function isRegistered(app: Client, address: string): boolean {
  if (app.redirectUris.includes(address)) {
    return true
  }

  const wanted = new URL(address)

  return (
    wanted.protocol === 'http:' && app.redirectUris.some((each) => anyPort(new URL(each)) === anyPort(wanted))
  )
}

@Injectable()
export class OauthService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(OauthRepository) private readonly codes: OauthRepository,
    @Inject(AppsService) private readonly apps: AppsService,
  ) {}

  register({ client_name: name, redirect_uris: redirectUris }: Registration): string {
    return seal(this.config.sessionSecret, 'oauth-client', { name, redirectUris } satisfies Client)
  }

  details(person: Person, request: Authorization): AuthorizationDetails {
    const app = this.requested(request)
    const isRuntime = request.network !== undefined
    const appName = isRuntime ? 'Mycelium Runtime' : app.name
    const machines = request.machines ?? []

    return {
      appName,
      isRuntime,
      machines,
      returnsTo: new URL(request.redirect_uri).host,
    }
  }

  async answer(person: Person, { request, allow }: AuthorizationAnswer): Promise<string> {
    const app = this.requested(request)
    const address = new URL(request.redirect_uri)

    address.searchParams.set('iss', this.config.origin)

    if (request.state !== undefined) {
      address.searchParams.set('state', request.state)
    }

    if (!allow) {
      address.searchParams.set('error', 'access_denied')

      return address.href
    }

    const code = newToken()

    await this.codes.createCode({
      codeHash: hashToken(code),
      ownerId: person.ownerId,
      clientId: request.client_id,
      name: app.name,
      redirectUri: request.redirect_uri,
      codeChallenge: request.code_challenge,
      network: request.network ?? null,
      machines: JSON.stringify(request.machines ?? []),
      expiresAt: new Date(this.clock.now().getTime() + AUTHORIZATION_CODE_SECONDS * SECOND_MS),
    })
    address.searchParams.set('code', code)

    return address.href
  }

  async exchange(request: TokenRequest): Promise<Tokens | undefined> {
    const code = await this.codes.takeCode(hashToken(request.code), this.clock.now())
    const challenge = createHash('sha256').update(request.code_verifier).digest('base64url')

    if (
      !code ||
      code.clientId !== request.client_id ||
      code.redirectUri !== request.redirect_uri ||
      code.codeChallenge !== challenge
    ) {
      return undefined
    }

    return this.apps.signIn(code.ownerId, {
      name: code.name,
      network: code.network,
      machines: code.machines,
    })
  }

  private requested(request: Authorization): Client {
    const app = this.clientOf(request.client_id)

    if (!app || !isRegistered(app, request.redirect_uri)) {
      throw badRequest(
        'app_not_registered',
        'The app that sent you here is not registered with this address. Connect it again from the app.',
      )
    }

    if (
      request.resource !== undefined &&
      request.resource.replace(/\/+$/, '') !== `${this.config.origin}${MCP_PATH}`
    ) {
      throw badRequest(
        'wrong_resource',
        `The app asked for another address. In the app, use ${this.config.origin}${MCP_PATH}.`,
      )
    }

    return app
  }

  private clientOf(clientId: string): Client | undefined {
    const { data } = client.safeParse(unseal(this.config.sessionSecret, 'oauth-client', clientId))

    return data ?? undefined
  }
}
