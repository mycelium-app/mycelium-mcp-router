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
  UseGuards,
} from '@nestjs/common'
import type { Request, Response } from 'express'

import { Problem } from '../common/problem.js'
import { ACCOUNTS_PATH } from '../constants.js'
import { RuntimeGuard } from '../runtime/runtime.guard.js'
import { closingPage } from './closing-page.js'
import {
  type Account,
  type AccountChange,
  accountChange,
  type AccountCheck,
  accountCheck,
  type NewAccount,
  newAccount,
  type SavedApps,
} from './accounts.schemas.js'
import { AccountsService } from './accounts.service.js'

@Controller(ACCOUNTS_PATH)
export class AccountsController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @UseGuards(RuntimeGuard)
  @Post()
  create(@Body({ schema: newAccount }) body: NewAccount): Promise<Account & { found: unknown }> {
    return this.accounts.create(body)
  }

  @UseGuards(RuntimeGuard)
  @Post('check')
  @HttpCode(200)
  check(@Body({ schema: accountCheck }) body: AccountCheck): Promise<{ found: unknown }> {
    return this.accounts.check(body)
  }

  @UseGuards(RuntimeGuard)
  @Get()
  list(): Promise<Account[]> {
    return this.accounts.list()
  }

  @UseGuards(RuntimeGuard)
  @Get('apps/:kind')
  apps(@Param('kind') kind: string): Promise<SavedApps> {
    return this.accounts.savedApps(kind)
  }

  @Get('callback/:kind')
  async callback(
    @Param('kind') kind: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    const query = new URLSearchParams(request.originalUrl.split('?')[1] ?? '')

    try {
      const { name } = await this.accounts.finishSignIn(kind, query)

      response.type('html').send(closingPage(`${name} is signed in. You can close this tab.`))
    } catch (error) {
      if (!(error instanceof Problem)) {
        throw error
      }

      response.status(error.getStatus()).type('html').send(closingPage(error.detail))
    }
  }

  @UseGuards(RuntimeGuard)
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<Account> {
    return this.accounts.get(id)
  }

  @UseGuards(RuntimeGuard)
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: accountChange }) body: AccountChange,
  ): Promise<Account> {
    return this.accounts.update(id, body)
  }

  @UseGuards(RuntimeGuard)
  @Delete(':id')
  @HttpCode(204)
  delete(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.accounts.delete(id)
  }

  @UseGuards(RuntimeGuard)
  @Post(':id/sign-in')
  @HttpCode(200)
  startSignIn(@Param('id', ParseUUIDPipe) id: string): Promise<{ address: string }> {
    return this.accounts.startSignIn(id)
  }

  @UseGuards(RuntimeGuard)
  @Delete(':id/sign-in')
  @HttpCode(204)
  signOut(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.accounts.signOut(id)
  }
}
