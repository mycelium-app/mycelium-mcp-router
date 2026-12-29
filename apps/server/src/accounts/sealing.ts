import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'

import { CONFIG, type Config } from '../config/config.js'
import { SEALING_NONCE_BYTES, SEALING_TAG_BYTES } from '../constants.js'
import type { Credentials } from '../services/service.js'
import type { AccountRow } from './accounts.repository.js'

export type SealedPlace = {
  accountId: string
  field: 'settings' | 'secret' | 'session' | 'refresh_token' | 'mentions_state' | 'mention'
}

const bound = (place: SealedPlace) => Buffer.from(`${place.accountId}:${place.field}`)

@Injectable()
export class SealingService {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  seal(place: SealedPlace, value: string): string {
    const nonce = randomBytes(SEALING_NONCE_BYTES)
    const cipher = createCipheriv('aes-256-gcm', this.config.sealingKey, nonce).setAAD(bound(place))
    const content = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])

    return Buffer.concat([nonce, cipher.getAuthTag(), content]).toString('base64')
  }

  open(place: SealedPlace, sealed: string): string {
    const bytes = Buffer.from(sealed, 'base64')
    const nonce = bytes.subarray(0, SEALING_NONCE_BYTES)
    const tag = bytes.subarray(SEALING_NONCE_BYTES, SEALING_NONCE_BYTES + SEALING_TAG_BYTES)
    const decipher = createDecipheriv('aes-256-gcm', this.config.sealingKey, nonce, {
      authTagLength: SEALING_TAG_BYTES,
    })
      .setAAD(bound(place))
      .setAuthTag(tag)

    return Buffer.concat([
      decipher.update(bytes.subarray(SEALING_NONCE_BYTES + SEALING_TAG_BYTES)),
      decipher.final(),
    ]).toString('utf8')
  }

  credentialsOf(row: AccountRow): Credentials {
    const settings = JSON.parse(this.open({ accountId: row.id, field: 'settings' }, row.settings))

    return {
      address: row.address,
      account: row.account ?? '',
      secret: this.open({ accountId: row.id, field: 'secret' }, row.secret),
      settings,
      session: row.session && this.open({ accountId: row.id, field: 'session' }, row.session),
    }
  }
}
