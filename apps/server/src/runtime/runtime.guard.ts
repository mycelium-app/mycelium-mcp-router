import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common'
import type { Request } from 'express'

import { CALL_HEADER } from '../constants.js'
import { bearerOf } from './credentials.js'
import { RuntimeService } from './runtime.service.js'

@Injectable()
export class RuntimeGuard implements CanActivate {
  constructor(@Inject(RuntimeService) private readonly runtime: RuntimeService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>()

    this.runtime.authenticate(bearerOf(request.headers.authorization))
    await this.runtime.verify({
      purpose: 'accounts',
      tool: `${request.method} ${request.originalUrl}`,
      args: request.body ?? {},
      signature: request.get(CALL_HEADER),
    })

    return true
  }
}
