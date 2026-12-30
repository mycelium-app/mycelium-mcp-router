import { createHash, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import express from 'express'
import { type CryptoKey, exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose'

export const CLIENT_SECRET = 'an-invented-client-secret'

type Grant = { subject: string; name: string; nonce: string; challenge: string }

export class TestIssuer {
  private readonly grants = new Map<string, Grant>()
  private person = { subject: 'sam', name: 'Sam' }
  refuses = false

  private constructor(
    private readonly server: Server,
    private readonly key: CryptoKey,
    private readonly jwk: JWK,
    readonly url: string,
  ) {}

  static async start(): Promise<TestIssuer> {
    const { privateKey, publicKey } = await generateKeyPair('RS256')
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' }
    const app = express()
    const server = createServer(app)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/router/`
    const issuer = new TestIssuer(server, privateKey, jwk, url)
    const router = express.Router()
    issuer.route(router)
    app.use(new URL(url).pathname, router)

    return issuer
  }

  signInAs(subject: string, name: string): void {
    this.person = { subject, name }
  }

  async close(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  private route(router: express.Router): void {
    router.get('/.well-known/openid-configuration', (_, response) => {
      response.json({
        issuer: this.url,
        authorization_endpoint: `${this.url}authorize`,
        token_endpoint: `${this.url}token`,
        jwks_uri: `${this.url}jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
      })
    })
    router.get('/jwks', (_, response) => {
      response.json({ keys: [this.jwk] })
    })
    router.get('/authorize', (request, response) => {
      const code = randomUUID()
      const target = new URL(String(request.query['redirect_uri']))

      this.grants.set(code, {
        ...this.person,
        nonce: String(request.query['nonce']),
        challenge: String(request.query['code_challenge']),
      })
      target.searchParams.set('code', code)
      target.searchParams.set('state', String(request.query['state']))
      response.redirect(target.href)
    })
    router.post('/token', express.urlencoded({ extended: false }), async (request, response) => {
      if (!this.withClientSecret(request)) {
        response.status(401).json({ error: 'invalid_client' })

        return
      }

      const grant = this.grants.get(String(request.body.code))
      const challenge = createHash('sha256').update(String(request.body.code_verifier)).digest('base64url')

      if (this.refuses || !grant || grant.challenge !== challenge) {
        response.status(400).json({ error: 'invalid_grant' })

        return
      }

      this.grants.delete(String(request.body.code))

      const idToken = await new SignJWT({ nonce: grant.nonce, name: grant.name })
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .setIssuer(this.url)
        .setAudience('router')
        .setSubject(grant.subject)
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(this.key)

      response.json({ access_token: randomUUID(), token_type: 'Bearer', id_token: idToken })
    })
  }

  private withClientSecret(request: express.Request): boolean {
    const basic = /^Basic (.+)$/i.exec(request.headers.authorization ?? '')

    if (basic) {
      const [, secret = ''] = Buffer.from(basic[1] ?? '', 'base64')
        .toString()
        .split(':')

      return secret === CLIENT_SECRET
    }

    return request.body.client_secret === CLIENT_SECRET
  }
}
