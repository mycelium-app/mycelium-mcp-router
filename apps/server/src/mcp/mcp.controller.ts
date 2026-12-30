import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'

import { All, Controller, Inject, Req, Res } from '@nestjs/common'
import type { Request as HttpRequest, Response as HttpResponse } from 'express'

import { Public } from '../auth/actor.js'
import { bearerOf } from '../auth/credentials.js'
import { AppsService } from '../apps/apps.service.js'
import { CONFIG, type Config } from '../config/config.js'
import { MCP_PATH, RESOURCE_METADATA_PATH } from '../constants.js'
import { McpService } from './mcp.service.js'

@Controller()
export class McpController {
  constructor(
    @Inject(McpService) private readonly mcp: McpService,
    @Inject(AppsService) private readonly apps: AppsService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Public()
  @All(MCP_PATH)
  async answer(@Req() request: HttpRequest, @Res() response: HttpResponse): Promise<void> {
    const token = bearerOf(request.headers.authorization) ?? ''

    response.setHeader(
      'WWW-Authenticate',
      `Bearer resource_metadata="${this.config.origin}${RESOURCE_METADATA_PATH}"`,
    )
    const session = await this.apps.authenticate(token)
    response.removeHeader('WWW-Authenticate')

    const headers = Object.entries(request.headers).flatMap(([name, value]) =>
      typeof value === 'string' && name !== 'content-length' ? [[name, value] as [string, string]] : [],
    )
    const answer = await this.mcp.answer(
      new Request(`${this.config.origin}${request.originalUrl}`, { method: request.method, headers }),
      session,
      request.body,
    )

    response.status(answer.status)
    answer.headers.forEach((value, name) => response.setHeader(name, value))

    const stream = answer.body

    if (!stream) {
      response.end()

      return
    }

    const ending = this.apps.ended.subscribe((appId) => {
      if (appId === session.appId) {
        response.destroy()
      }
    })

    response.on('close', () => {
      ending.unsubscribe()
      void stream.cancel().catch(() => undefined)
    })
    await pipeline(Readable.fromWeb(stream as unknown as WebReadableStream<Uint8Array>), response).catch(
      () => undefined,
    )
  }
}
