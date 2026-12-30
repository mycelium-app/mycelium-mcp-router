import { Controller, Get, Inject, Param, ParseUUIDPipe, Query } from '@nestjs/common'

import { AccountsService } from '../accounts/accounts.service.js'
import { CurrentPerson, type Person } from '../auth/actor.js'
import { badRequest, Problem } from '../common/problem.js'
import { ACCOUNTS_PATH, MOST_QUERY_CHARACTERS } from '../constants.js'
import {
  type Credentials,
  type MentionSource,
  type Named,
  type Person as ServerPerson,
  ServiceError,
} from '../services/service.js'

@Controller(ACCOUNTS_PATH)
export class MentionsController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @Get(':id/servers')
  async servers(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ servers: Named[] }> {
    return {
      servers: await this.ask(person, id, null, (source, credentials) => source.servers(credentials)),
    }
  }

  @Get(':id/servers/:server/channels')
  async channels(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('server') server: string,
  ): Promise<{ channels: Named[] }> {
    return {
      channels: await this.ask(person, id, server, (source, credentials) =>
        source.channels(credentials, server),
      ),
    }
  }

  @Get(':id/servers/:server/people')
  async peopleOnServer(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('server') server: string,
    @Query('query') query?: unknown,
  ): Promise<{ people: ServerPerson[] }> {
    const entered = this.queryOf(query)

    return {
      people: await this.ask(person, id, server, (source, credentials) =>
        source.people(credentials, server, entered),
      ),
    }
  }

  @Get(':id/people')
  async people(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('query') query?: unknown,
  ): Promise<{ people: ServerPerson[] }> {
    const entered = this.queryOf(query)

    return {
      people: await this.ask(person, id, null, (source, credentials) =>
        source.people(credentials, null, entered),
      ),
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
    person: Person,
    id: string,
    server: string | null,
    question: (source: MentionSource, credentials: Credentials) => Promise<T>,
  ): Promise<T> {
    const { source, credentials } = await this.accounts.mentionsOf(person.ownerId, id)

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
