import { Inject, Injectable } from '@nestjs/common'

import { AccountsService } from '../accounts/accounts.service.js'
import { AppsRepository } from '../apps/apps.repository.js'
import { shownName } from '../apps/apps.service.js'
import { badRequest, notFound } from '../common/problem.js'
import { problemOf } from './rules.js'
import { type RuleRow, RulesRepository } from './rules.repository.js'
import type { Rule, RuleEntry } from './rules.schemas.js'

const WHAT = 'That mention rule'

@Injectable()
export class RulesService {
  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(AppsRepository) private readonly apps: AppsRepository,
    @Inject(RulesRepository) private readonly rules: RulesRepository,
  ) {}

  async create(ownerId: string, accountId: string, entry: RuleEntry): Promise<Rule> {
    await this.checkAccount(ownerId, accountId)

    const id = await this.rules.create({ accountId, ...(await this.columnsOf(ownerId, entry)) })

    return this.get(accountId, id)
  }

  async list(ownerId: string, accountId: string): Promise<Rule[]> {
    await this.checkAccount(ownerId, accountId)

    const rows = await this.rules.list(accountId)

    return rows.map((row) => this.described(row))
  }

  async update(ownerId: string, accountId: string, id: string, entry: RuleEntry): Promise<Rule> {
    await this.checkAccount(ownerId, accountId)

    if (!(await this.rules.update(accountId, id, await this.columnsOf(ownerId, entry)))) {
      throw notFound(WHAT)
    }

    return this.get(accountId, id)
  }

  async reorder(ownerId: string, accountId: string, ids: string[]): Promise<void> {
    await this.checkAccount(ownerId, accountId)
    await this.rules.reorder(accountId, ids)
  }

  async delete(ownerId: string, accountId: string, id: string): Promise<void> {
    await this.checkAccount(ownerId, accountId)

    if (!(await this.rules.delete(accountId, id))) {
      throw notFound(WHAT)
    }
  }

  private async get(accountId: string, id: string): Promise<Rule> {
    const row = (await this.rules.list(accountId)).find((rule) => rule.id === id)

    if (!row) {
      throw notFound(WHAT)
    }

    return this.described(row)
  }

  private async checkAccount(ownerId: string, accountId: string): Promise<void> {
    const { source } = await this.accounts.mentionsOf(ownerId, accountId)

    if (!source) {
      throw badRequest(
        'mentions_unsupported',
        'Only Discord and Stoat accounts have mentions. Choose one of those.',
      )
    }
  }

  private async columnsOf(ownerId: string, { server, channels, people, appId, groupId }: RuleEntry) {
    const app = await this.apps.find(ownerId, appId)

    if (!app || app.disconnectedAt !== null || app.network === null) {
      throw badRequest('app_missing', 'This app is no longer connected. Choose another one.', [
        { field: 'appId', message: 'Choose a connected app.' },
      ])
    }

    const group = app.groups?.find(({ id }) => id === groupId)

    if (!group) {
      throw badRequest('group_missing', 'This group no longer exists. Choose another one.', [
        { field: 'groupId', message: 'Choose a group.' },
      ])
    }

    return {
      serverId: server?.id ?? null,
      serverName: server?.name ?? null,
      channels: server && channels ? JSON.stringify(channels) : null,
      people: people && JSON.stringify(people),
      appId,
      groupId,
      groupName: group.name,
    }
  }

  private described(row: RuleRow): Rule {
    const { id, serverId, serverName, channels, people, app, appId, groupId, groupName } = row
    const group = app.groups?.find((each) => each.id === groupId)

    return {
      id,
      server: serverId === null ? null : { id: serverId, name: serverName ?? serverId },
      channels: channels as Rule['channels'],
      people: people as Rule['people'],
      app: { id: appId, name: shownName(app) },
      group: { id: groupId, name: group?.name ?? groupName },
      problem: problemOf(row),
    }
  }
}
