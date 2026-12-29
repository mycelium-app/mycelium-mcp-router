import type { CallContext, Service, ToolOutput } from '../service.js'
import { ServiceError } from '../service.js'

import { CallState, TimedOut, closeQuietly, connect, verify } from './connect.js'
import { deleteOrMove } from './move.js'
import { listFolders, listMessages, readMessage, searchMessages } from './read.js'
import { sendMessage } from './send.js'
import { LIMITS, normaliseSettings, parseSettings } from './settings.js'
import { tools } from './tools.js'

function withTimeout<T>(work: Promise<T>, call: CallState): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      call.expire()
      reject(new TimedOut())
    }, LIMITS.callMs)

    timer.unref()
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

async function callTool(context: CallContext, tool: string, args: unknown): Promise<ToolOutput> {
  if (tool === 'list_accounts') {
    const siblings = await context.siblings()

    return {
      json: siblings.map((sibling) => ({
        id: sibling.id,
        name: sibling.name,
        account: sibling.credentials.account,
      })),
    }
  }

  const settings = parseSettings(context.credentials.settings)
  const call = new CallState()
  const state = { destinationCopied: false }
  const work = async (): Promise<unknown> => {
    call.throwIfExpired()

    if (tool === 'send_message') {
      return sendMessage(settings, context.credentials, args, call)
    }

    if (tool === 'delete_message' || tool === 'move_message') {
      return deleteOrMove(context, settings, tool, args, state, call)
    }

    const client = await connect(settings, context.credentials, call)

    try {
      switch (tool) {
        case 'list_folders':
          return await listFolders(client)
        case 'list_messages':
          return await listMessages(client, args)
        case 'read_message':
          return await readMessage(client, args, context.saves)
        case 'search_messages':
          return await searchMessages(client, args)
        default:
          throw new ServiceError(`Email has no tool called ${tool}.`)
      }
    } finally {
      await closeQuietly(client)
    }
  }

  try {
    return { json: await withTimeout(work(), call) }
  } catch (error) {
    if (error instanceof TimedOut) {
      if (state.destinationCopied) {
        throw new ServiceError(
          'A complete copy is retained in the destination account, but source removal was not confirmed before the operation timed out. Check both folders before trying again.',
        )
      }

      if (tool === 'delete_message' || tool === 'move_message') {
        throw new ServiceError(
          'The mail operation timed out. Source removal was not confirmed. Check the source and destination folders before trying again.',
        )
      }

      throw new ServiceError('The mail server took too long to answer. Try again in a moment.')
    }

    throw error
  }
}

export const email: Service = {
  kind: 'email',
  title: 'Email',
  needsAddress: false,
  accountPrompt: 'Enter your email username, usually your full email address.',
  secretPrompt: 'Enter your email password, or an app password if your provider needs one.',
  secretSettings: [],
  tools,
  readSettings: (settings) => normaliseSettings(settings),
  verify,
  call: (context, tool, args) => callTool(context, tool, args),
}
