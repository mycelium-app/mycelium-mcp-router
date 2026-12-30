import { inspect } from 'node:util'

import { Inject, Injectable, Logger } from '@nestjs/common'
import * as oidc from 'openid-client'
import { z } from 'zod'

import { CLOCK, type Clock } from '../common/clock.js'
import { badRequest, unavailable } from '../common/problem.js'
import { CONFIG, type Config } from '../config/config.js'
import { SESSION_DAYS } from '../constants.js'
import type { Person } from './actor.js'
import { PeopleRepository } from './people.repository.js'
import { hashToken, newToken, seal, unseal } from './tokens.js'

const pendingSignIn = z.object({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  next: z.string(),
})
const DAY_MS = 86_400_000

@Injectable()
export class AuthService {
  private readonly logger = new Logger('SignIn')
  private discovered: Promise<oidc.Configuration> | undefined

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PeopleRepository) private readonly people: PeopleRepository,
  ) {}

  async startSignIn(next: string | undefined): Promise<{ address: string; pending: string }> {
    const provider = await this.provider()
    const verifier = oidc.randomPKCECodeVerifier()
    const state = oidc.randomState()
    const nonce = oidc.randomNonce()
    const address = oidc.buildAuthorizationUrl(provider, {
      redirect_uri: this.callbackAddress(),
      scope: 'openid profile',
      state,
      nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    })

    return {
      address: address.href,
      pending: seal(this.config.sessionSecret, 'sign-in', {
        state,
        nonce,
        verifier,
        next: this.localPath(next),
      }),
    }
  }

  async finishSignIn(query: string, sealed: string | undefined): Promise<{ token: string; next: string }> {
    const pending = pendingSignIn.safeParse(sealed && unseal(this.config.sessionSecret, 'sign-in', sealed))

    if (!pending.success) {
      throw badRequest(
        'sign_in_expired',
        'The sign-in took too long or was opened in another browser. Start again.',
      )
    }

    const provider = await this.provider()
    const claims = await oidc
      .authorizationCodeGrant(provider, new URL(`${this.callbackAddress()}?${query}`), {
        pkceCodeVerifier: pending.data.verifier,
        expectedState: pending.data.state,
        expectedNonce: pending.data.nonce,
        idTokenExpected: true,
      })
      .then(
        (tokens) => tokens.claims(),
        (error: unknown) => {
          const { message, code, error_description: description } = error as Partial<oidc.ResponseBodyError>
          this.logger.error(
            `The identity provider refused a sign-in: ${[message, code, description].filter(Boolean).join(', ')}`,
          )

          return undefined
        },
      )

    if (!claims) {
      throw badRequest('sign_in_refused', 'The identity provider did not sign you in. Start again.')
    }

    const name = [claims['name'], claims['preferred_username']].find((value) => typeof value === 'string')
    const ownerId = await this.people.save({
      issuer: this.config.oidc.issuer,
      subject: claims.sub,
      name: typeof name === 'string' ? name : 'You',
    })

    return { token: await this.createSession(ownerId), next: pending.data.next }
  }

  async createSession(ownerId: string): Promise<string> {
    const token = newToken()
    const now = this.clock.now()

    await this.people.deleteExpiredSessions(now)
    await this.people.createSession({
      tokenHash: hashToken(token),
      userId: ownerId,
      expiresAt: new Date(now.getTime() + SESSION_DAYS * DAY_MS),
    })

    return token
  }

  personOf(sessionToken: string): Promise<Person | undefined> {
    return this.people.findBySession(hashToken(sessionToken), this.clock.now())
  }

  signOut(sessionToken: string): Promise<void> {
    return this.people.deleteSession(hashToken(sessionToken))
  }

  private callbackAddress(): string {
    return `${this.config.origin}/api/auth/callback`
  }

  private localPath(next: string | undefined): string {
    if (!next) {
      return '/'
    }

    const address = URL.parse(next, this.config.origin)

    return address?.origin === new URL(this.config.origin).origin
      ? `${address.pathname.replace(/^\/+/, '/')}${address.search}`
      : '/'
  }

  private async provider(): Promise<oidc.Configuration> {
    const { issuer, clientId, clientSecret } = this.config.oidc

    this.discovered ??= oidc.discovery(
      new URL(issuer),
      clientId,
      clientSecret,
      undefined,
      issuer.startsWith('http:') ? { execute: [oidc.allowInsecureRequests] } : undefined,
    )

    try {
      return await this.discovered
    } catch (error) {
      this.discovered = undefined
      this.logger.error(`Sign-in cannot use the identity provider ${issuer}: ${inspect(error)}`)

      throw unavailable(
        'provider_unreachable',
        'The identity provider cannot be reached. Try again in a minute.',
      )
    }
  }
}
