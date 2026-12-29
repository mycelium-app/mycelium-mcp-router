import { All, Controller, Inject, Req, Res } from '@nestjs/common'
import type { Request as HttpRequest, Response as HttpResponse } from 'express'

import { bearerOf } from '../runtime/credentials.js'
import { CONFIG, type Config } from '../config/config.js'
import { RuntimeService } from '../runtime/runtime.service.js'
import { MCP_PATH } from '../constants.js'
import { McpService } from './mcp.service.js'

@Controller()
export class McpController {
  constructor(
    @Inject(McpService) private readonly mcp: McpService,
    @Inject(RuntimeService) private readonly runtime: RuntimeService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @All(MCP_PATH)
  async answer(@Req() request: HttpRequest, @Res() response: HttpResponse): Promise<void> {
    this.runtime.authenticate(bearerOf(request.headers.authorization))

    const headers = Object.entries(request.headers).flatMap(([name, value]) =>
      typeof value === 'string' && name !== 'content-length' ? [[name, value] as [string, string]] : [],
    )
    const answer = await this.mcp.answer(
      new Request(`${this.config.origin}${request.originalUrl}`, { method: request.method, headers }),
      request.body,
    )

    response.status(answer.status)
    answer.headers.forEach((value, name) => response.setHeader(name, value))
    response.end(Buffer.from(await answer.arrayBuffer()))
  }
}
