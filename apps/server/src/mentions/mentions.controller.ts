import { Controller, Get, Inject, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common'

import { AccountsService } from '../accounts/accounts.service.js'
import { badRequest, Problem } from '../common/problem.js'
import { ACCOUNTS_PATH, MOST_QUERY_CHARACTERS } from '../constants.js'
import { RuntimeGuard } from '../runtime/runtime.guard.js'
import {
  type Credentials,
  type MentionSource,
  type Named,
  type Person,
  ServiceError,
} from '../services/service.js'

@Controller(ACCOUNTS_PATH)
@UseGuards(RuntimeGuard)
export class MentionsController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @Get(':id/servers')
  async servers(@Param('id', ParseUUIDPipe) id: string): Promise<{ servers: Named[] }> {
    return { servers: await this.ask(id, null, (source, credentials) => source.servers(credentials)) }
  }

  @Get(':id/servers/:server/channels')
  async channels(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('server') server: string,
  ): Promise<{ channels: Named[] }> {
    return {
      channels: await this.ask(id, server, (source, credentials) => source.channels(credentials, server)),
    }
  }

  @Get(':id/servers/:server/people')
  async peopleOnServer(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('server') server: string,
    @Query('query') query?: unknown,
  ): Promise<{ people: Person[] }> {
    const entered = this.queryOf(query)

    return {
      people: await this.ask(id, server, (source, credentials) =>
        source.people(credentials, server, entered),
      ),
    }
  }

  @Get(':id/people')
  async people(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('query') query?: unknown,
  ): Promise<{ people: Person[] }> {
    const entered = this.queryOf(query)

    return {
      people: await this.ask(id, null, (source, credentials) => source.people(credentials, null, entered)),
    }
  }

  private queryOf(query: unknown): string {
    const entered = typeof query === 'string' ? query.trim() : ''

    if (entered === '' || entered.length > MOST_QUERY_CHARACTERS) {
      const message = `Enter a name, a username or a user ID, up to ${MOST_QUERY_CHARACTERS} characters.`

      throw badRequest('query_invalid', message, [{ field: 'query', message }])
    }

    return entered
  }

  private async ask<T>(
    id: string,
    server: string | null,
    question: (source: MentionSource, credentials: Credentials) => Promise<T>,
  ): Promise<T> {
    const { source, credentials } = await this.accounts.mentionsOf(id)

    if (!source) {
      throw badRequest(
        'mentions_unsupported',
        'Only Discord and Stoat accounts have mentions. Choose one of those.',
      )
    }

    try {
      if (server !== null && !(await source.servers(credentials)).some((known) => known.id === server)) {
        throw new Problem(404, 'server_not_found', 'This account is not on that server.')
      }

      return await question(source, credentials)
    } catch (error) {
      throw error instanceof ServiceError ? new Problem(502, 'service_failed', error.message) : error
    }
  }
}
