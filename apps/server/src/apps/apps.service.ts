import { Inject, Injectable } from '@nestjs/common'
import { Subject } from 'rxjs'

import { hashToken, newToken } from '../auth/tokens.js'
import { CLOCK, type Clock } from '../common/clock.js'
import { notFound, Problem } from '../common/problem.js'
import { ACCESS_TOKEN_SECONDS, LONGEST_USE_WRITE_MS, MOST_NAMED_MACHINES } from '../constants.js'
import { AppsRepository } from './apps.repository.js'
import type { AppSession, ConnectedApp, NewApp, RuntimeState, Tokens } from './apps.schemas.js'

const MILLISECONDS = 1000

export function shownName(app: { name: string; network: string | null; machines: string[] }): string {
  if (app.network === null) {
    return app.name
  }

  const shown = app.machines.slice(0, MOST_NAMED_MACHINES).join(', ')
  const more = app.machines.length - MOST_NAMED_MACHINES
  const machines = more > 0 ? `${shown} and ${more} more` : shown

  return machines ? `Runtime on ${machines}` : 'Runtime'
}

@Injectable()
export class AppsService {
  readonly ended = new Subject<string>()

  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AppsRepository) private readonly apps: AppsRepository,
  ) {}

  async signIn(ownerId: string, { name, network, machines }: NewApp): Promise<Tokens> {
    const kept = network === null ? undefined : await this.apps.findByNetwork(ownerId, network)
    const tokens = this.tokens()

    if (kept) {
      await this.apps.update(kept.id, {
        name,
        machines: JSON.stringify(machines),
        disconnectedAt: null,
      })
      await this.apps.deleteTokens(kept.id)
      await this.apps.createPair(kept.id, tokens.pair)
    } else {
      const created = await this.apps.create({
        ownerId,
        name,
        network,
        machines: JSON.stringify(machines),
      })

      await this.apps.createPair(created.id, tokens.pair)
    }

    return tokens.tokens
  }

  async refresh(refreshToken: string): Promise<Tokens | undefined> {
    const tokens = this.tokens()
    const appId = await this.apps.refreshPair(hashToken(refreshToken), tokens.pair)

    return appId === undefined ? undefined : tokens.tokens
  }

  async authenticate(accessToken: string): Promise<AppSession> {
    const accessHash = hashToken(accessToken)
    const found = await this.apps.findByAccess(accessHash)
    const now = this.clock.now()

    if (!found || found.disconnectedAt !== null || found.accessExpiresAt <= now) {
      throw new Problem(
        401,
        'connection_refused',
        'This connection has ended. Connect the router again in the app.',
      )
    }

    await this.apps.markUsed(accessHash, now, LONGEST_USE_WRITE_MS)

    return { appId: found.appId, ownerId: found.ownerId, network: found.network }
  }

  async revoke(token: string): Promise<void> {
    const pair = await this.apps.pairOf(hashToken(token))

    if (pair) {
      await this.end(pair.ownerId, pair.appId)
    }
  }

  async describe(id: string, runtime: RuntimeState['runtime']): Promise<void> {
    await this.apps.update(id, {
      machines: JSON.stringify(runtime.machines),
      groups: JSON.stringify(runtime.groups),
      takesMentions: runtime.mentions,
    })
  }

  async disconnect(ownerId: string, id: string): Promise<void> {
    if (!(await this.apps.find(ownerId, id))) {
      throw notFound('That connected app')
    }

    await this.end(ownerId, id)
  }

  async list(ownerId: string): Promise<ConnectedApp[]> {
    const rows = await this.apps.list(ownerId)
    const described = await Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        name: shownName({ name: row.name, network: row.network, machines: row.machines }),
        network: row.network,
        machines: row.machines,
        groups: row.groups,
        takesMentions: row.takesMentions,
        connectedAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
        mentionRules: await this.apps.countMentionRules(ownerId, row.id),
      })),
    )

    return described
  }

  private async end(ownerId: string, appId: string): Promise<void> {
    const app = await this.apps.find(ownerId, appId)

    if (!app) {
      return
    }

    await this.apps.deleteTokens(appId)

    if (app.network === null) {
      await this.apps.delete(appId)
    } else {
      await this.apps.update(appId, { disconnectedAt: this.clock.now() })
    }

    this.ended.next(appId)
  }

  private tokens(): {
    tokens: Tokens
    pair: { accessHash: string; refreshHash: string; accessExpiresAt: Date }
  } {
    const access = newToken()
    const refresh = newToken()

    return {
      tokens: {
        access_token: access,
        refresh_token: refresh,
        expires_in: ACCESS_TOKEN_SECONDS,
      },
      pair: {
        accessHash: hashToken(access),
        refreshHash: hashToken(refresh),
        accessExpiresAt: new Date(this.clock.now().getTime() + ACCESS_TOKEN_SECONDS * MILLISECONDS),
      },
    }
  }
}
