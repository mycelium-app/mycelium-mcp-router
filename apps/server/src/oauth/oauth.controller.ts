import { Body, Controller, Get, Header, HttpCode, Inject, Options, Post, Query, Res } from '@nestjs/common'
import type { Response } from 'express'

import { CurrentPerson, type Person, Public } from '../auth/actor.js'
import { AppsService } from '../apps/apps.service.js'
import { CONFIG, type Config } from '../config/config.js'
import { MCP_PATH, RESOURCE_METADATA_PATH, ROUTER_EXTENSION } from '../constants.js'
import {
  type Authorization,
  authorization,
  type AuthorizationAnswer,
  authorizationAnswer,
  type AuthorizationDetails,
  registration,
  revocationRequest,
  tokenRequest,
} from './oauth.schemas.js'
import { OauthService } from './oauth.service.js'

const SERVER_METADATA_PATH = '/.well-known/oauth-authorization-server'
const GRANTS = ['authorization_code', 'refresh_token']
const ENDPOINTS = [RESOURCE_METADATA_PATH, '/.well-known/oauth-protected-resource']

@Controller()
export class OauthController {
  constructor(
    @Inject(OauthService) private readonly oauth: OauthService,
    @Inject(AppsService) private readonly apps: AppsService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Public()
  @Get(ENDPOINTS)
  @Header('Access-Control-Allow-Origin', '*')
  resource() {
    return {
      resource: `${this.config.origin}${MCP_PATH}`,
      resource_name: 'MCP router',
      authorization_servers: [this.config.origin],
      bearer_methods_supported: ['header'],
      'mycelium/extensions': [ROUTER_EXTENSION],
    }
  }

  @Public()
  @Get(SERVER_METADATA_PATH)
  @Header('Access-Control-Allow-Origin', '*')
  server() {
    const { origin } = this.config

    return {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: GRANTS,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    }
  }

  @Public()
  @Options(['/oauth/register', '/oauth/token', '/oauth/revoke', ...ENDPOINTS, SERVER_METADATA_PATH])
  @HttpCode(204)
  @Header('Access-Control-Allow-Origin', '*')
  @Header('Access-Control-Allow-Headers', 'content-type, mcp-protocol-version')
  preflight(): void {}

  @Public()
  @Post('oauth/register')
  @Header('Access-Control-Allow-Origin', '*')
  @Header('Cache-Control', 'no-store')
  register(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const parsed = registration.safeParse(body)

    if (!parsed.success) {
      response.status(400)

      return {
        error: 'invalid_client_metadata',
        error_description: parsed.error.issues.map((issue) => issue.message).join(' '),
      }
    }

    return {
      ...parsed.data,
      client_id: this.oauth.register(parsed.data),
      token_endpoint_auth_method: 'none',
      grant_types: GRANTS,
      response_types: ['code'],
    }
  }

  @Get('api/oauth/authorization')
  details(
    @CurrentPerson() person: Person,
    @Query({ schema: authorization }) query: Authorization,
  ): AuthorizationDetails {
    return this.oauth.details(person, query)
  }

  @Post('api/oauth/authorization')
  @HttpCode(200)
  async answer(
    @CurrentPerson() person: Person,
    @Body({ schema: authorizationAnswer }) body: AuthorizationAnswer,
  ): Promise<{ address: string }> {
    return { address: await this.oauth.answer(person, body) }
  }

  @Public()
  @Post('oauth/token')
  @HttpCode(200)
  @Header('Access-Control-Allow-Origin', '*')
  @Header('Cache-Control', 'no-store')
  async token(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const parsed = tokenRequest.safeParse(body)

    if (!parsed.success) {
      response.status(400)

      return { error: 'unsupported_grant_type' }
    }

    if (parsed.data.grant_type === 'refresh_token') {
      const tokens = await this.apps.refresh(parsed.data.refresh_token)

      return this.answered(response, tokens)
    }

    if (parsed.data.grant_type !== 'authorization_code') {
      response.status(400)

      return { error: 'unsupported_grant_type' }
    }

    return this.answered(response, await this.oauth.exchange(parsed.data))
  }

  @Public()
  @Post('oauth/revoke')
  @HttpCode(200)
  @Header('Access-Control-Allow-Origin', '*')
  @Header('Cache-Control', 'no-store')
  async revoke(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const { data } = revocationRequest.safeParse(body)

    if (!data) {
      response.status(400)

      return { error: 'invalid_request', error_description: 'Send the token to end.' }
    }

    await this.apps.revoke(data.token)

    return {}
  }

  private answered(response: Response, tokens: { [key: string]: unknown } | undefined) {
    if (!tokens) {
      response.status(400)

      return {
        error: 'invalid_grant',
        error_description: 'The code or the token was used, has expired or does not match.',
      }
    }

    return { ...tokens, token_type: 'Bearer' }
  }
}
