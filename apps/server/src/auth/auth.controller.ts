import { Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'

import { CONFIG, type Config } from '../config/config.js'
import { SESSION_COOKIE, SESSION_DAYS, SIGN_IN_COOKIE, SIGN_IN_MINUTES } from '../constants.js'
import { CurrentPerson, type Person, Public } from './actor.js'
import { AuthService } from './auth.service.js'
import { cookieOf } from './credentials.js'

const MINUTE_MS = 60_000

@Controller('api/auth')
export class AuthController {
  private readonly secure: boolean

  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(CONFIG) config: Config,
  ) {
    this.secure = config.origin.startsWith('https:')
  }

  @Public()
  @Get('sign-in')
  async signIn(@Query('next') next: string | undefined, @Res() response: Response): Promise<void> {
    const { address, pending } = await this.auth.startSignIn(next)

    response.cookie(SIGN_IN_COOKIE, pending, {
      ...this.cookie('/api/auth'),
      maxAge: SIGN_IN_MINUTES * MINUTE_MS,
    })
    response.redirect(address)
  }

  @Public()
  @Get('callback')
  async callback(@Req() request: Request, @Res() response: Response): Promise<void> {
    const query = request.originalUrl.split('?')[1] ?? ''
    const { token, next } = await this.auth.finishSignIn(query, cookieOf(request, SIGN_IN_COOKIE))

    response.clearCookie(SIGN_IN_COOKIE, this.cookie('/api/auth'))
    response.cookie(SESSION_COOKIE, token, {
      ...this.cookie('/'),
      maxAge: SESSION_DAYS * 24 * 60 * MINUTE_MS,
    })
    response.redirect(next)
  }

  @Get('me')
  me(@CurrentPerson() person: Person): { name: string } {
    return { name: person.name }
  }

  @Post('sign-out')
  @HttpCode(204)
  async signOut(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    const token = cookieOf(request, SESSION_COOKIE)

    if (token) {
      await this.auth.signOut(token)
    }

    response.clearCookie(SESSION_COOKIE, this.cookie('/'))
  }

  private cookie(path: string) {
    return { path, httpOnly: true, sameSite: 'lax', secure: this.secure } as const
  }
}
