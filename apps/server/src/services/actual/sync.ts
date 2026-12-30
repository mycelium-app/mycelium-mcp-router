import { Buffer } from 'node:buffer'
import {
  createCipheriv,
  createDecipheriv,
  pbkdf2 as pbkdf2Callback,
  randomBytes,
  randomUUID,
} from 'node:crypto'
import { promisify } from 'node:util'

import {
  EncryptedDataSchema,
  MessageEnvelopeSchema,
  MessageSchema,
  SyncRequestSchema,
  SyncResponseSchema,
  create,
  fromBinary,
  toBinary,
  type EncryptedData,
  type Message,
  type MessageEnvelope,
} from '@actual-app/crdt'

import { at, listAt, textAt, trimmedAt } from '../../common/values.js'
import { Unreachable, parsed, send, type Reply } from '../http.js'
import { LoginRefused, ServiceError } from '../service.js'

export const TIMEOUT_MS = 60_000
const KEY_LENGTH = 32
const IV_LENGTH = 12
const TAG_LENGTH = 16
const LEGACY_ITERATIONS = 10_000
const MOST_ITERATIONS = 10_000_000
const SYNC_CONTENT_TYPE = 'application/actual-sync'
const TOKEN_HEADER = 'x-actual-token'
const FILE_HEADER = 'x-actual-file-id'

export type Stamped = { timestamp: string; message: Message }

export class SignedOut extends Error {}
export class Stale extends Error {}

export class BudgetKey {
  private constructor(
    readonly id: string,
    private readonly key: Buffer,
  ) {}

  static async derive(id: string, password: string, salt: string, iterations: number): Promise<BudgetKey> {
    const pbkdf2 = promisify(pbkdf2Callback)
    const key = (await pbkdf2(password, salt, iterations, KEY_LENGTH, 'sha512')) as Buffer

    return new BudgetKey(id, key)
  }

  open(iv: Uint8Array, authTag: Uint8Array, data: Uint8Array): Buffer | null {
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key, iv, { authTagLength: TAG_LENGTH })

      decipher.setAuthTag(authTag)

      return Buffer.concat([decipher.update(data), decipher.final()])
    } catch {
      return null
    }
  }

  seal(plain: Uint8Array): EncryptedData {
    const iv = randomBytes(IV_LENGTH)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    const data = Buffer.concat([cipher.update(plain), cipher.final()])

    return create(EncryptedDataSchema, { iv, authTag: cipher.getAuthTag(), data })
  }
}

export type Remote = { fileId: string; groupId: string; key: BudgetKey | null }

function base(address: string): string {
  return address.replace(/\/+$/, '')
}

function unreachable(address: string): string {
  return `Mycelium could not reach the Actual server at ${address}. Check the address and that the server is running, then try again.`
}

function foreign(address: string): string {
  return `${address} did not answer like an Actual server. Check the address, then try again.`
}

function statusText(status: number): string {
  return `The Actual server answered with status ${status}. Try again, and check the server's log if it keeps happening.`
}

type Request = {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: Parameters<typeof send>[0]['body']
}

async function transmit(address: string, request: Request, token?: string): Promise<Reply> {
  try {
    return await send({
      url: request.url,
      method: request.method ?? 'GET',
      headers: token === undefined ? (request.headers ?? {}) : { ...request.headers, [TOKEN_HEADER]: token },
      body: request.body ?? null,
      timeoutMs: TIMEOUT_MS,
    })
  } catch (error) {
    if (error instanceof Unreachable) {
      throw new ServiceError(unreachable(address), 'address')
    }

    throw error
  }
}

async function read(address: string, token: string, request: Request): Promise<Reply> {
  const reply = await transmit(address, request, token)

  if (reply.status === 401 || reply.status === 403) {
    throw new SignedOut()
  }

  if (reply.status >= 200 && reply.status < 300) {
    return reply
  }

  throw new ServiceError(statusText(reply.status))
}

export async function signIn(address: string, password: string): Promise<string> {
  const reply = await transmit(address, {
    url: `${base(address)}/account/login`,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginMethod: 'password', password }),
  })

  if (reply.json === null || typeof reply.json !== 'object') {
    throw new ServiceError(foreign(address), 'address')
  }

  if (reply.status === 429 || reply.status >= 500) {
    throw new ServiceError(statusText(reply.status))
  }

  const token = textAt(reply.json, 'data', 'token')

  if (token === undefined) {
    throw new LoginRefused(
      'The Actual server did not accept this password. Enter the password you sign in to your Actual server with.',
    )
  }

  return token
}

export async function find(
  address: string,
  token: string,
  syncId: string,
  password: string | undefined,
): Promise<Remote> {
  const reply = await read(address, token, { url: `${base(address)}/sync/list-user-files` })
  if (reply.json === null) {
    throw new ServiceError(foreign(address), 'address')
  }

  const files = listAt(reply.json, 'data')
  const file = files.find((entry) => at(entry, 'groupId') === syncId && at(entry, 'deleted') !== 1)

  if (!file) {
    throw new ServiceError(
      `There is no budget with sync id ${syncId} on this Actual server. Copy the sync id from Settings, Show advanced settings in Actual Budget. Turning on end-to-end encryption gives a budget a new sync id.`,
      'budget_sync_id',
    )
  }

  const fileId = textAt(file, 'fileId') ?? ''
  const encryptKeyId = trimmedAt(file, 'encryptKeyId')
  let key: BudgetKey | null = null

  if (encryptKeyId !== undefined) {
    if (password === undefined) {
      throw new ServiceError(
        'This budget is end-to-end encrypted. Enter its encryption password.',
        'encryption_password',
      )
    }

    key = await budgetKey(address, token, fileId, password)
  }

  return { fileId, groupId: syncId, key }
}

async function budgetKey(
  address: string,
  token: string,
  fileId: string,
  password: string,
): Promise<BudgetKey> {
  const reply = await read(address, token, {
    url: `${base(address)}/sync/user-get-key`,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, fileId }),
  })
  const answer = reply.json
  const id = textAt(answer, 'data', 'id')
  const salt = textAt(answer, 'data', 'salt')

  if (id === undefined || salt === undefined) {
    throw new ServiceError(
      'The Actual server has no encryption key for this budget. Open the budget in Actual Budget once, then try again.',
      'encryption_password',
    )
  }

  const wrong = () =>
    new ServiceError(
      'The encryption password is not the one this budget was encrypted with. Enter the password you set when you turned on end-to-end encryption.',
      'encryption_password',
    )
  const testText = textAt(answer, 'data', 'test')
  const test = parsed(testText ?? '')
  const kdf = at(test, 'kdf')
  let iterations: number

  if (kdf === null || kdf === undefined) {
    iterations = LEGACY_ITERATIONS
  } else if (at(kdf, 'algorithm') === 'pbkdf2-sha512') {
    const entered = at(kdf, 'iterations')

    if (
      typeof entered !== 'number' ||
      !Number.isInteger(entered) ||
      entered < LEGACY_ITERATIONS ||
      entered > MOST_ITERATIONS
    ) {
      throw wrong()
    }

    iterations = entered
  } else {
    throw new ServiceError(
      "This budget's encryption key uses a method Mycelium does not support yet.",
      'encryption_password',
    )
  }

  const key = await BudgetKey.derive(id, password, salt, iterations)
  const sealed = Buffer.from(String(at(test, 'value') ?? ''), 'base64')
  const iv = Buffer.from(String(at(test, 'meta', 'iv') ?? ''), 'base64')
  const authTag = Buffer.from(String(at(test, 'meta', 'authTag') ?? ''), 'base64')

  if (key.open(iv, authTag, sealed) === null) {
    throw wrong()
  }

  return key
}

export async function download(address: string, token: string, remote: Remote): Promise<Buffer> {
  const info = await read(address, token, {
    url: `${base(address)}/sync/get-user-file-info`,
    headers: { [FILE_HEADER]: remote.fileId },
  })
  const file = await read(address, token, {
    url: `${base(address)}/sync/download-user-file`,
    headers: { [FILE_HEADER]: remote.fileId },
  })
  const meta = at(info.json, 'data', 'encryptMeta')

  if (meta === null || meta === undefined) {
    return file.body
  }

  const key = remote.key

  if (!key) {
    throw new ServiceError(
      'This budget is end-to-end encrypted. Enter its encryption password.',
      'encryption_password',
    )
  }

  const iv = Buffer.from(String(at(meta, 'iv') ?? ''), 'base64')
  const authTag = Buffer.from(String(at(meta, 'authTag') ?? ''), 'base64')
  const opened = key.open(iv, authTag, file.body)

  if (opened === null) {
    throw new Stale()
  }

  return opened
}

export async function sync(
  address: string,
  token: string,
  remote: Remote,
  since: string,
  outgoing: Stamped[],
): Promise<Stamped[]> {
  const messages: MessageEnvelope[] = outgoing.map((stamped) => {
    const plain = toBinary(MessageSchema, stamped.message)

    if (remote.key) {
      const sealed = remote.key.seal(plain)

      return create(MessageEnvelopeSchema, {
        timestamp: stamped.timestamp,
        isEncrypted: true,
        content: toBinary(EncryptedDataSchema, sealed),
      })
    }

    return create(MessageEnvelopeSchema, { timestamp: stamped.timestamp, isEncrypted: false, content: plain })
  })
  const request = create(SyncRequestSchema, {
    messages,
    fileId: remote.fileId,
    groupId: remote.groupId,
    keyId: remote.key?.id ?? '',
    since,
  })
  const reply = await transmit(address, {
    url: `${base(address)}/sync/sync`,
    method: 'POST',
    headers: { [TOKEN_HEADER]: token, 'content-type': SYNC_CONTENT_TYPE },
    body: Buffer.from(toBinary(SyncRequestSchema, request)),
  })

  if (reply.status === 401 || reply.status === 403) {
    throw new SignedOut()
  }

  if (reply.status === 400) {
    throw new Stale()
  }

  if (reply.status < 200 || reply.status >= 300) {
    throw new ServiceError(statusText(reply.status))
  }

  let answer

  try {
    answer = fromBinary(SyncResponseSchema, new Uint8Array(reply.body))
  } catch {
    throw new ServiceError('The Actual server sent changes Mycelium could not read.')
  }

  return answer.messages.map((envelope: MessageEnvelope) => {
    let plain: Uint8Array

    if (!envelope.isEncrypted) {
      plain = envelope.content
    } else {
      if (!remote.key) {
        throw new Stale()
      }

      let sealed: EncryptedData

      try {
        sealed = fromBinary(EncryptedDataSchema, envelope.content)
      } catch {
        throw new Stale()
      }

      const opened = remote.key.open(sealed.iv, sealed.authTag, sealed.data)

      if (opened === null) {
        throw new Stale()
      }

      plain = new Uint8Array(opened)
    }

    try {
      return { timestamp: envelope.timestamp, message: fromBinary(MessageSchema, plain) }
    } catch {
      throw new ServiceError('The Actual server sent changes Mycelium could not read.')
    }
  })
}

export function newNodeId(): string {
  return randomUUID().replace(/-/g, '').slice(16)
}
