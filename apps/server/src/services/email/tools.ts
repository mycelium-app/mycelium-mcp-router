import type { ToolDefinition } from '../service.js'

import { DEFAULT_LIMIT, INBOX, MAX_LIMIT } from './settings.js'

const folder = {
  type: 'string',
  description: `The folder's name. Defaults to ${INBOX}.`,
}

const limit = {
  type: 'integer',
  description: `How many messages to return, newest first. Defaults to ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}.`,
}

const addresses = (description: string) => ({
  type: 'array',
  items: { type: 'string' },
  description,
})

export const tools: ToolDefinition[] = [
  {
    name: 'list_accounts',
    description:
      'List your enabled Email integrations with their ids, names and usernames. Use an id as destination_account when moving a message between accounts.',
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'list_folders',
    description: "List the mailbox's folders.",
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'list_messages',
    description: 'List the most recent messages in a folder with sender, subject, date and id.',
    inputSchema: { type: 'object', properties: { folder, limit } },
    effect: 'read',
  },
  {
    name: 'read_message',
    description:
      'Read one message: its plain text body and the names and encoded sizes of its attachments. Attachments are never fetched.',
    inputSchema: {
      type: 'object',
      properties: {
        folder,
        id: { type: 'string', description: 'The message id from list_messages or search_messages.' },
        text_from: {
          type: 'integer',
          description: 'The number of characters of the body to skip. Defaults to 0.',
        },
      },
      required: ['id'],
    },
    effect: 'read',
  },
  {
    name: 'search_messages',
    description:
      'Search a folder. Give at least one of from, subject, text or since. Returns the newest matches.',
    inputSchema: {
      type: 'object',
      properties: {
        folder,
        from: { type: 'string', description: "Part of the sender's name or address." },
        subject: { type: 'string', description: 'Words in the subject.' },
        text: { type: 'string', description: 'Words anywhere in the message.' },
        since: { type: 'string', description: 'Only messages on or after this date, as YYYY-MM-DD.' },
        limit,
      },
    },
    effect: 'read',
  },
  {
    name: 'delete_message',
    description:
      'Permanently delete one message by UID from its folder. Requires UIDPLUS; other messages marked for deletion are left alone.',
    inputSchema: {
      type: 'object',
      properties: {
        folder,
        id: { type: 'string', description: 'The source message UID, from list_messages or search_messages.' },
      },
      required: ['id'],
    },
    effect: 'delete',
  },
  {
    name: 'move_message',
    description:
      'Move one message to destination_folder, optionally into another enabled Email integration identified by destination_account from list_accounts. Keeps full MIME including attachments; cross-account messages over 20 MB are refused. The destination gets a new UID: list its messages afterwards. Source is deleted only after copying succeeds.',
    inputSchema: {
      type: 'object',
      properties: {
        folder,
        id: { type: 'string', description: 'The source message UID.' },
        destination_account: {
          type: 'string',
          description:
            'An enabled Email integration id from list_accounts. Omit to move within this account.',
        },
        destination_folder: {
          type: 'string',
          description: "An existing destination folder, as listed by that account's list_folders.",
        },
      },
      required: ['id', 'destination_folder'],
    },
    effect: 'write',
    otherAccounts: {
      arguments: ['destination_account'],
      refusal:
        'Moving to another account is not possible yet. Leave destination_account out to move within this account.',
    },
  },
  {
    name: 'send_message',
    description:
      'Send an email, or a reply to a message. Give to, or reply_to_id to answer the sender of that message.',
    inputSchema: {
      type: 'object',
      properties: {
        to: addresses("Recipients' email addresses."),
        cc: addresses("Copied recipients' email addresses."),
        subject: {
          type: 'string',
          description: 'The subject. For a reply it defaults to the original subject with Re: in front.',
        },
        body: { type: 'string', description: 'The message, in plain text.' },
        reply_to_id: {
          type: 'string',
          description: 'The id of the message being answered. Sets In-Reply-To and References.',
        },
        reply_to_folder: folder,
      },
      required: ['body'],
    },
    effect: 'write',
  },
]
