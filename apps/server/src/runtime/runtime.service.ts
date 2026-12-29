import { createHash, timingSafeEqual } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'

import { CLOCK, type Clock } from '../common/clock.js'
import { forbidden, Problem } from '../common/problem.js'
import { CONFIG, type Config } from '../config/config.js'
import { ACCOUNTS_PATH, MCP_PATH } from '../constants.js'
import { type CallPurpose, type SignedCall, verifyCall } from './signed-call.js'
import { UsedCallsRepository } from './used-calls.repository.js'

export type Call = { purpose: CallPurpose; tool: string; args: unknown; signature: string | undefined }

const digest = (token: string) => createHash('sha256').update(token).digest()

@Injectable()
export class RuntimeService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(UsedCallsRepository) private readonly usedCalls: UsedCallsRepository,
  ) {}

  authenticate(token: string | undefined): void {
    if (!timingSafeEqual(digest(token ?? ''), digest(this.config.runtime.token))) {
      throw new Problem(401, 'connection_refused', 'The token for the router is wrong. Enter it again.')
    }
  }

  async verify(call: Call): Promise<SignedCall> {
    const signed =
      call.signature &&
      (await verifyCall(call.signature, {
        purpose: call.purpose,
        network: this.config.runtime.network,
        audience: `${this.config.origin}${call.purpose === 'accounts' ? ACCOUNTS_PATH : MCP_PATH}`,
        tool: call.tool,
        args: call.args,
        publicKeys: this.config.runtime.publicKeys,
        now: this.clock.now(),
      }))

    if (!signed) {
      throw forbidden(
        'call_not_signed',
        'The connected app did not sign this call correctly, so it was refused.',
      )
    }

    const isNew = await this.usedCalls.record(
      { keyId: signed.keyId, callId: signed.id, expiresAt: signed.expiresAt },
      this.clock.now(),
    )

    if (!isNew) {
      throw forbidden(
        'call_repeated',
        'This signed call was already used, so it was refused. Sign each call afresh.',
      )
    }

    return signed
  }
}
