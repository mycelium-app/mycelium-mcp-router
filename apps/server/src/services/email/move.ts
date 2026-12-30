import { type ImapFlow } from 'imapflow'

import { at } from '../../common/values.js'
import type { CallContext, Sibling } from '../service.js'
import { LoginRefused, ServiceError } from '../service.js'

import { type CallState, closeQuietly, connect } from './connect.js'
import { fetchAll } from './read.js'
import {
  INBOX,
  MAX_TRANSFER_BYTES,
  argText,
  errorText,
  parseSettings,
  uidOf,
  type MailSettings,
} from './settings.js'

type RawConnection = {
  exec(command: string, attributes: { type: 'SEQUENCE'; value: string }[]): Promise<{ next?: () => unknown }>
}

async function uidExpunge(client: ImapFlow, id: number): Promise<boolean> {
  const raw = client as unknown as RawConnection

  try {
    const response = await raw.exec('UID EXPUNGE', [{ type: 'SEQUENCE', value: String(id) }])

    response.next?.()

    return true
  } catch {
    return false
  }
}

export async function deleteUid(client: ImapFlow, id: number, alreadyDeleted: boolean): Promise<void> {
  const stored = await client
    .messageFlagsAdd(String(id), ['\\Deleted'], { uid: true, silent: true })
    .catch(() => false)

  if (stored !== true) {
    throw new ServiceError('The mail server did not allow this message to be marked for deletion.')
  }

  const expunged = await uidExpunge(client, id)
  let remaining: number[] | false | undefined

  try {
    remaining = await client.search({ uid: String(id) }, { uid: true })
  } catch {
    remaining = false
  }

  if (expunged && Array.isArray(remaining) && !remaining.includes(id)) {
    return
  }

  if (!alreadyDeleted) {
    const restored = await client
      .messageFlagsRemove(String(id), ['\\Deleted'], { uid: true, silent: true })
      .catch(() => false)

    if (restored !== true) {
      throw new ServiceError(
        'The source could not be removed and may still be marked for deletion. Check the source folder before trying again.',
      )
    }
  }

  throw new ServiceError(
    'The mail server did not remove the source message. It remains in the source folder.',
  )
}

async function openWrite(client: ImapFlow, name: string): Promise<unknown> {
  try {
    return await client.mailboxOpen(name)
  } catch {
    throw new ServiceError(
      `The mail server did not allow changes in ${name}. Check the folder and its permissions.`,
    )
  }
}

function folderArgument(args: unknown): string {
  const folder = at(args, 'folder')

  if (folder === null || folder === undefined) {
    return INBOX
  }

  if (typeof folder === 'string' && folder.trim() !== '') {
    return folder.trim()
  }

  throw new ServiceError('Give folder as an existing folder name, or omit it to use INBOX.')
}

function destinationAccountArgument(args: unknown, ownId: string): string {
  const value = at(args, 'destination_account')

  if (value === null || value === undefined) {
    return ownId
  }

  if (typeof value === 'string') {
    const trimmed = value.trim()
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)

    if (!isId) {
      throw new ServiceError('Give destination_account as an Email integration id from list_accounts.')
    }

    return trimmed
  }

  throw new ServiceError(
    'Give destination_account as an Email integration id from list_accounts, or omit it to use this account.',
  )
}

async function findSibling(context: CallContext, id: string): Promise<Sibling> {
  const siblings = await context.siblings()
  const found = siblings.find((sibling) => sibling.id === id)

  if (!found) {
    throw new ServiceError('Choose a destination from your enabled Email integrations using list_accounts.')
  }

  return found
}

function isCustomFlag(flag: string): boolean {
  return !flag.startsWith('\\') && flag !== '' && [...flag].every((char) => /[a-zA-Z0-9_\-$.]/.test(char))
}

export async function deleteOrMove(
  context: CallContext,
  settings: MailSettings,
  tool: string,
  args: unknown,
  state: { destinationCopied: boolean },
  call: CallState,
): Promise<unknown> {
  const id = uidOf(args, 'id')
  const name = folderArgument(args)
  let destinationFolder = ''

  if (tool === 'move_message') {
    destinationFolder = argText(args, 'destination_folder') ?? ''

    if (destinationFolder === '') {
      throw new ServiceError('Give an existing destination folder in destination_folder.')
    }
  }

  const destinationId = destinationAccountArgument(args, context.accountId)
  const destination =
    tool === 'move_message' && destinationId !== context.accountId
      ? await findSibling(context, destinationId)
      : null

  if (tool === 'move_message' && !destination && destinationFolder === name) {
    throw new ServiceError('Choose a different destination folder, or another email account.')
  }

  const client = await connect(settings, context.credentials, call)

  try {
    if (tool === 'delete_message' || destination) {
      if (!client.capabilities.has('UIDPLUS')) {
        throw new ServiceError(
          'This mail server does not support UIDPLUS, which is needed to delete only this message safely. No messages were changed.',
        )
      }
    } else if (!client.capabilities.has('MOVE')) {
      throw new ServiceError(
        'This mail server does not support UID MOVE. Move the message in your mail app instead; no messages were changed.',
      )
    }

    await openWrite(client, name)

    const metadata = await fetchAll(
      client,
      String(id),
      { uid: true, flags: true, size: true, internalDate: true },
      true,
      'The source message could not be checked.',
    )
    const original = metadata.find((entry) => entry.uid === id)

    if (!original) {
      throw new ServiceError(`There is no message with id ${id} in ${name}.`)
    }

    const alreadyDeleted = original.flags?.has('\\Deleted') ?? false

    if (tool === 'delete_message') {
      await deleteUid(client, id, alreadyDeleted)

      return { deleted: true, id: String(id), folder: name }
    }

    const result = {
      moved: true,
      source_id: String(id),
      source_folder: name,
      destination_account: destinationId,
      destination_folder: destinationFolder,
    }

    if (destination) {
      const size = original.size

      if (size === undefined) {
        throw new ServiceError(
          'The source server did not report the message size, so it cannot be moved safely between accounts.',
        )
      }

      if (size > MAX_TRANSFER_BYTES) {
        throw new ServiceError(
          'This message is larger than the 20 MB cross-account transfer limit. Move it in your mail app instead; the source was not changed.',
        )
      }

      const flags = [...(original.flags ?? [])].filter(
        (flag) => ['\\Seen', '\\Answered', '\\Flagged', '\\Draft'].includes(flag) || isCustomFlag(flag),
      )
      const downloaded = await fetchAll(
        client,
        String(id),
        { source: { start: 0, maxLength: MAX_TRANSFER_BYTES + 1 } },
        true,
        'The source message could not be downloaded for transfer. The source was not changed.',
      )
      const bytes = downloaded.find((entry) => entry.uid === id)?.source

      if (!bytes) {
        throw new ServiceError(
          'The source message could not be downloaded for transfer. The source was not changed.',
        )
      }

      if (bytes.length !== size || bytes.length > MAX_TRANSFER_BYTES) {
        throw new ServiceError(
          'The source server returned an incomplete or oversized message. Nothing was copied or deleted.',
        )
      }

      call.throwIfExpired()

      const destinationSettings = parseSettings(destination.credentials.settings)
      const target = await connect(destinationSettings, destination.credentials, call).catch(
        (error: unknown) => {
          throw error instanceof LoginRefused ? new ServiceError(error.message) : error
        },
      )
      let appended: unknown

      try {
        appended = await target
          .append(destinationFolder, bytes, flags, original.internalDate)
          .catch(() => false)
      } finally {
        await closeQuietly(target)
      }

      if (!appended) {
        throw new ServiceError(
          'The destination did not confirm the copy. The source was not changed; check the destination before trying again.',
        )
      }

      state.destinationCopied = true
      call.throwIfExpired()

      try {
        await deleteUid(client, id, alreadyDeleted)
      } catch (reason) {
        throw new ServiceError(
          `A complete copy is retained in the destination account, but the move did not finish. ${errorText(reason)} Check both folders before trying again.`,
        )
      }

      return result
    }

    call.throwIfExpired()

    const moved = await client.messageMove(String(id), destinationFolder, { uid: true }).catch(() => false)

    if (!moved) {
      throw new ServiceError(
        'The server did not confirm the move. Check the source and destination folders before trying again.',
      )
    }

    return result
  } finally {
    await closeQuietly(client)
  }
}
