import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common'
import type { Request, Response } from 'express'

import { CurrentPerson, type Person, Public } from '../auth/actor.js'
import { AuthService } from '../auth/auth.service.js'
import { cookieOf } from '../auth/credentials.js'
import { Problem, signInRequired } from '../common/problem.js'
import { ACCOUNTS_PATH, SESSION_COOKIE } from '../constants.js'
import { closingPage } from './closing-page.js'
import {
  type Account,
  type AccountChange,
  accountChange,
  type AccountCheck,
  accountCheck,
  type CheckedLogin,
  type NewAccount,
  newAccount,
  type SavedApps,
  type ServiceDescriptions,
} from './accounts.schemas.js'
import { AccountsService } from './accounts.service.js'

@Controller(ACCOUNTS_PATH)
export class AccountsController {
  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Post()
  create(
    @CurrentPerson() person: Person,
    @Body({ schema: newAccount }) body: NewAccount,
  ): Promise<Account & CheckedLogin> {
    return this.accounts.create(person.ownerId, body)
  }

  @Post('check')
  @HttpCode(200)
  check(
    @CurrentPerson() person: Person,
    @Body({ schema: accountCheck }) body: AccountCheck,
  ): Promise<CheckedLogin> {
    return this.accounts.check(person.ownerId, body)
  }

  @Get()
  list(@CurrentPerson() person: Person): Promise<Account[]> {
    return this.accounts.list(person.ownerId)
  }

  @Get('services')
  services(): ServiceDescriptions {
    return this.accounts.describedServices()
  }

  @Get('apps/:kind')
  apps(@CurrentPerson() person: Person, @Param('kind') kind: string): Promise<SavedApps> {
    return this.accounts.savedApps(person.ownerId, kind)
  }

  @Public()
  @Get('callback/:kind')
  async callback(
    @Param('kind') kind: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const query = new URLSearchParams(request.originalUrl.split('?')[1] ?? '')

    try {
      const token = cookieOf(request, SESSION_COOKIE)
      const person = token ? await this.auth.personOf(token) : undefined

      if (!person) {
        throw signInRequired()
      }

      const { id } = await this.accounts.finishSignIn(person.ownerId, kind, query)

      response.redirect(`/accounts/${id}`)
    } catch (error) {
      if (!(error instanceof Problem)) {
        throw error
      }

      response.status(error.getStatus()).type('html').send(closingPage(error.detail))
    }
  }

  @Get(':id')
  get(@CurrentPerson() person: Person, @Param('id', ParseUUIDPipe) id: string): Promise<Account> {
    return this.accounts.get(person.ownerId, id)
  }

  @Patch(':id')
  update(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: accountChange }) body: AccountChange,
  ): Promise<Account> {
    return this.accounts.update(person.ownerId, id, body)
  }

  @Delete(':id')
  @HttpCode(204)
  delete(@CurrentPerson() person: Person, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.accounts.delete(person.ownerId, id)
  }

  @Post(':id/sign-in')
  @HttpCode(200)
  startSignIn(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ address: string }> {
    return this.accounts.startSignIn(person.ownerId, id)
  }

  @Delete(':id/sign-in')
  @HttpCode(204)
  signOut(@CurrentPerson() person: Person, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.accounts.signOut(person.ownerId, id)
  }
}
