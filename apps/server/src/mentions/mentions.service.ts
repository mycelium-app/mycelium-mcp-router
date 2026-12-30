import { Inject, Injectable } from '@nestjs/common'

import { type AccountRow, AccountsRepository } from '../accounts/accounts.repository.js'
import { SealingService } from '../accounts/sealing.js'
import { CLOCK, type Clock } from '../common/clock.js'
import {
  MENTION_WRAPPING_BYTES,
  MENTIONS_KEPT_MS,
  MOST_ATTACHMENTS_WHEN_SHORTENED,
  MOST_MENTION_BYTES,
} from '../constants.js'
import type { Mention } from '../services/service.js'
import { MentionsRepository } from './mentions.repository.js'
import { matches, problemOf } from './rules.js'
import { RulesRepository } from './rules.repository.js'

export type WaitingMention = { id: string; message: string }

type IsCurrent = () => boolean

const MOST_CONTENT_BYTES = MOST_MENTION_BYTES - MENTION_WRAPPING_BYTES
const isTooLong = (message: string) => Buffer.byteLength(message) > MOST_CONTENT_BYTES

function withinLimit(mention: Mention & { id: string; account: string }): string {
  let shorter = mention
  let message = JSON.stringify(shorter)

  while (isTooLong(message) && shorter.context.length > 0) {
    shorter = { ...shorter, context: shorter.context.slice(1) }
    message = JSON.stringify(shorter)
  }

  if (isTooLong(message)) {
    shorter = { ...shorter, attachments: shorter.attachments.slice(0, MOST_ATTACHMENTS_WHEN_SHORTENED) }
    message = JSON.stringify(shorter)
  }

  for (let characters = MOST_CONTENT_BYTES / 2; isTooLong(message); characters /= 2) {
    message = JSON.stringify(shorter, (_, value: unknown) =>
      typeof value === 'string' ? value.slice(0, characters).toWellFormed() : value,
    )
  }

  return message
}

@Injectable()
export class MentionsService {
  private readonly queues = new Map<string, Promise<void>>()

  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AccountsRepository) private readonly accounts: AccountsRepository,
    @Inject(MentionsRepository) private readonly mentions: MentionsRepository,
    @Inject(RulesRepository) private readonly rules: RulesRepository,
    @Inject(SealingService) private readonly sealing: SealingService,
  ) {}

  create(accountId: string, mention: Mention, isCurrent: IsCurrent = () => true): Promise<void> {
    return this.enqueue(accountId, isCurrent, async () => {
      const at = new Date(mention.at)

      await this.mentions.markMentioned(accountId, at)

      const rule = (await this.rules.list(accountId)).find((each) => matches(each, mention))

      if (!rule || problemOf(rule) !== null) {
        return
      }

      const message = withinLimit({ id: `${accountId}:${mention.message}`, account: accountId, ...mention })

      await this.mentions.create({
        account: accountId,
        messageId: mention.message,
        at,
        ruleId: rule.id,
        contents: this.sealing.seal({ accountId, field: 'mention' }, message),
      })
    })
  }

  async listWaiting(appId: string, limit: number): Promise<WaitingMention[]> {
    await this.deleteExpired()

    const rows = await this.mentions.listWaiting(appId, limit)

    return rows.map(({ account, messageId, contents, groupId }) => {
      const mention = JSON.parse(
        this.sealing.open({ accountId: account, field: 'mention' }, contents ?? ''),
      ) as Mention

      return {
        id: `${account}:${messageId}`,
        message: JSON.stringify({ mention: { group: groupId, ...mention } }),
      }
    })
  }

  savedState(row: AccountRow): unknown {
    return row.mentionsState === null
      ? null
      : JSON.parse(this.sealing.open({ accountId: row.id, field: 'mentions_state' }, row.mentionsState))
  }

  async accept(ownerId: string, id: string): Promise<void> {
    const [, account, messageId] = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):(\w+)$/.exec(id) ?? []

    if (account !== undefined && messageId !== undefined) {
      await this.mentions.empty(ownerId, account, messageId)
    }
  }

  setSignedIn(accountId: string, botName: string, isCurrent: IsCurrent): Promise<void> {
    return this.enqueue(accountId, isCurrent, () =>
      this.accounts.update(accountId, { botName, mentionsError: null }),
    )
  }

  setError(accountId: string, mentionsError: string, isCurrent: IsCurrent): Promise<void> {
    return this.enqueue(accountId, isCurrent, () => this.accounts.update(accountId, { mentionsError }))
  }

  setState(accountId: string, state: unknown, isCurrent: IsCurrent): Promise<void> {
    const mentionsState =
      state === null ? null : this.sealing.seal({ accountId, field: 'mentions_state' }, JSON.stringify(state))

    return this.enqueue(accountId, isCurrent, () => this.accounts.update(accountId, { mentionsState }))
  }

  async settled(accountId: string): Promise<void> {
    await this.queues.get(accountId)
  }

  keepOnly(appId: string, groupIds: string[]): Promise<void> {
    return this.mentions.emptyExcept(appId, groupIds)
  }

  deleteExpired(): Promise<void> {
    return this.mentions.deleteBefore(new Date(this.clock.now().getTime() - MENTIONS_KEPT_MS))
  }

  deleteForAccount(accountId: string): Promise<void> {
    return this.enqueue(
      accountId,
      () => true,
      async () => {
        await this.mentions.deleteForAccount(accountId)
        await this.accounts.update(accountId, { botName: null, mentionsError: null, mentionsState: null })
      },
    )
  }

  private enqueue(accountId: string, isCurrent: IsCurrent, work: () => Promise<void>): Promise<void> {
    const done = this.settled(accountId).then(() => (isCurrent() ? work() : undefined))
    const queue = done
      .catch(() => undefined)
      .then(() => {
        if (this.queues.get(accountId) === queue) {
          this.queues.delete(accountId)
        }
      })

    this.queues.set(accountId, queue)

    return done
  }
}
