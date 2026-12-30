import { randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'

import PostalMime, { type Email } from 'postal-mime'
import type { SMTPSentMessageInfo } from 'nodemailer/lib/smtp-transport/index.js'

import type { Credentials } from '../service.js'
import { LoginRefused, ServiceError } from '../service.js'

import { type CallState, closeQuietly, connect, smtpRefused, smtpTransport } from './connect.js'
import { addressEntries, readHeaders } from './read.js'
import {
  argAddresses,
  argText,
  errorText,
  folderOf,
  parseMailbox,
  uidOf,
  type MailSettings,
} from './settings.js'

function replySubject(original: string | undefined): string {
  const value = original ?? ''

  return value.toLowerCase().startsWith('re:') ? value : `Re: ${value}`
}

function wrapId(id: string): string {
  return id.startsWith('<') ? id : `<${id}>`
}

function referencesOf(original: Email): string[] {
  return (original.references ?? '')
    .split(/\s+/)
    .filter((entry) => entry !== '')
    .map(wrapId)
}

export async function sendMessage(
  settings: MailSettings,
  credentials: Credentials,
  args: unknown,
  call: CallState,
): Promise<unknown> {
  const body = argText(args, 'body')

  if (body === undefined) {
    throw new ServiceError('Give the message in body.')
  }

  let to = argAddresses(args, 'to')
  let subject = argText(args, 'subject')
  let inReplyTo: string | undefined
  let references: string | undefined

  if (argText(args, 'reply_to_id') !== undefined) {
    const id = uidOf(args, 'reply_to_id')
    const name = folderOf(args, 'reply_to_folder')
    const client = await connect(settings, credentials, call)
    let raw: Buffer

    try {
      raw = await readHeaders(client, name, id)
    } finally {
      await closeQuietly(client)
    }

    let original: Email

    try {
      original = await PostalMime.parse(raw)
    } catch {
      throw new ServiceError('The message being answered could not be read.')
    }

    if (to.length === 0) {
      const senders = original.replyTo ?? original.from

      to = addressEntries(senders)
        .map((entry) => entry.address)
        .filter((address) => address !== '')
    }

    subject = subject ?? replySubject(original.subject)

    const originalId = original.messageId ? wrapId(original.messageId) : null

    if (originalId) {
      inReplyTo = originalId
      references = [...referencesOf(original), originalId].join(' ')
    }
  }

  if (to.length === 0) {
    throw new ServiceError(
      'Give at least one recipient in to, or the id of the message to reply to in reply_to_id.',
    )
  }

  if (subject === undefined) {
    throw new ServiceError('Give the subject of the message.')
  }

  const fromSetting = settings.from ?? credentials.account
  const from = parseMailbox(fromSetting)

  if (!from) {
    throw new ServiceError(
      "Enter the address to send from as an email address in the integration's settings, for example sam@example.com.",
    )
  }

  const messageId = `<${randomUUID()}@${from.domain}>`
  const recipients: { name: string; address: string }[] = []

  for (const recipient of to) {
    const mailbox = parseMailbox(recipient)

    if (!mailbox) {
      throw new ServiceError(`${recipient} is not an email address. Use the form sam@example.com.`)
    }

    recipients.push({ name: mailbox.name, address: mailbox.address })
  }

  const copied: { name: string; address: string }[] = []

  for (const entry of argAddresses(args, 'cc')) {
    const mailbox = parseMailbox(entry)

    if (!mailbox) {
      throw new ServiceError(`${entry} is not an email address. Use the form sam@example.com.`)
    }

    copied.push({ name: mailbox.name, address: mailbox.address })
  }

  call.throwIfExpired()

  const transport = smtpTransport(settings, credentials)
  let info: SMTPSentMessageInfo

  try {
    info = await transport.sendMail({
      from: { name: from.name, address: from.address },
      to: recipients,
      cc: copied,
      subject,
      text: body,
      messageId,
      inReplyTo,
      references,
      signal: call.signal,
    })
  } catch (error) {
    const { code, responseCode = 0 } = error as { code?: string; responseCode?: number }

    if (code === 'EAUTH') {
      const text = smtpRefused(settings.smtpHost)

      throw responseCode >= 500 ? new LoginRefused(text) : new ServiceError(text)
    }

    throw new ServiceError(`The SMTP server did not accept the message: ${errorText(error)}`)
  }

  const result: Record<string, unknown> = { sent: true, message_id: messageId }
  const rejected = info.rejected ?? []

  if (rejected.length > 0) {
    result.refused = rejected
  }

  return result
}
