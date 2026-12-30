import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'

import { forbidden, signInRequired } from '../common/problem.js'
import { CONFIG, type Config } from '../config/config.js'
import { SESSION_COOKIE } from '../constants.js'
import { IS_PUBLIC, type RequestWithPerson } from './actor.js'
import { AuthService } from './auth.service.js'
import { cookieOf } from './credentials.js'

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly origin: string

  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(CONFIG) config: Config,
  ) {
    this.origin = new URL(config.origin).origin
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()])) {
      return true
    }

    const request = context.switchToHttp().getRequest<RequestWithPerson>()
    const token = cookieOf(request, SESSION_COOKIE)
    const person = token ? await this.auth.personOf(token) : undefined

    if (!person) {
      throw signInRequired()
    }

    const reading = request.method === 'GET' || request.method === 'HEAD'

    if (!reading && request.headers.origin !== this.origin) {
      throw forbidden('other_site', "Make this change from the router's own page.")
    }

    request.person = person

    return true
  }
}
