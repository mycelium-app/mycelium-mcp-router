import { Inject, Injectable } from '@nestjs/common'

import { type AccountRow, AccountsRepository } from '../accounts/accounts.repository.js'
import { SealingService } from '../accounts/sealing.js'
import { CLOCK, type Clock } from '../common/clock.js'
import { MENTIONS_KEPT_MS, MOST_ATTACHMENTS_WHEN_SHORTENED, MOST_MENTION_BYTES } from '../constants.js'
import type { Mention } from '../services/service.js'
import { MentionsRepository } from './mentions.repository.js'

export type WaitingMention = { id: string; message: string }

type IsCurrent = () => boolean

const isTooLong = (message: string) => Buffer.byteLength(message) > MOST_MENTION_BYTES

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

  for (let characters = MOST_MENTION_BYTES / 2; isTooLong(message); characters /= 2) {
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
    @Inject(SealingService) private readonly sealing: SealingService,
  ) {}

  create(accountId: string, mention: Mention, isCurrent: IsCurrent = () => true): Promise<void> {
    const message = withinLimit({ id: `${accountId}:${mention.message}`, account: accountId, ...mention })

    return this.enqueue(accountId, isCurrent, () =>
      this.mentions.create({
        account: accountId,
        messageId: mention.message,
        at: new Date(mention.at),
        contents: this.sealing.seal({ accountId, field: 'mention' }, message),
      }),
    )
  }

  async listWaiting(limit: number): Promise<WaitingMention[]> {
    await this.deleteExpired()

    const rows = await this.mentions.listWaiting(limit)

    return rows.map(({ account, messageId, contents }) => ({
      id: `${account}:${messageId}`,
      message: this.sealing.open({ accountId: account, field: 'mention' }, contents ?? ''),
    }))
  }

  savedState(row: AccountRow): unknown {
    return row.mentionsState === null
      ? null
      : JSON.parse(this.sealing.open({ accountId: row.id, field: 'mentions_state' }, row.mentionsState))
  }

  async accept(id: string): Promise<void> {
    const [, account, messageId] = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}):(\w+)$/.exec(id) ?? []

    if (account !== undefined && messageId !== undefined) {
      await this.mentions.empty(account, messageId)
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
