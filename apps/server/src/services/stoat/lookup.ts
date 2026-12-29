import { at, listAt, textAt } from '../../common/values.js'
import { bestMatches, fromEverySource } from '../people.js'
import { type Credentials, type Named, type Person, ServiceError } from '../service.js'
import { stoatReply, stoatRequest, stoatSend, userName, withReadyEvent } from './stoat.js'

function named(list: unknown[]): Named[] {
  return list.flatMap((entry) => {
    const id = textAt(entry, '_id')

    return id === undefined ? [] : [{ id, name: textAt(entry, 'name') ?? id }]
  })
}

function peopleOf(users: unknown[], nicknames = new Map<string, string>()): Person[] {
  return users.flatMap((user) => {
    const id = textAt(user, '_id')

    if (id === undefined || at(user, 'bot') !== null) {
      return []
    }

    return [{ id, name: nicknames.get(id) ?? userName(user) ?? id, username: textAt(user, 'username') ?? '' }]
  })
}

async function search(credentials: Credentials, server: string, query: string): Promise<Person[]> {
  const path = `servers/${encodeURIComponent(server)}/members`
  const body = await stoatSend(stoatRequest(credentials, 'GET', path))
  const nicknames = new Map(
    listAt(body, 'members').flatMap((member): [string, string][] => {
      const id = textAt(member, '_id', 'user')
      const nickname = textAt(member, 'nickname')

      return id === undefined || nickname === undefined ? [] : [[id, nickname]]
    }),
  )
  const entered = query.toLowerCase()

  return listAt(body, 'users').flatMap((user) => {
    const names = [textAt(user, 'username'), userName(user), nicknames.get(textAt(user, '_id') ?? '')]
    const isMatch = names.some((name) => name?.toLowerCase().includes(entered))

    return isMatch || textAt(user, '_id') === query ? peopleOf([user], nicknames) : []
  })
}

async function byId(credentials: Credentials, id: string): Promise<Person[]> {
  const reply = await stoatReply(stoatRequest(credentials, 'GET', `users/${id}`))

  if (reply.status === 403 || reply.status === 404) {
    return []
  }

  if (reply.status !== 200) {
    throw new ServiceError(`Stoat answered with status ${reply.status}. Try again in a moment.`)
  }

  return peopleOf([reply.json])
}

export function servers(credentials: Credentials): Promise<Named[]> {
  return withReadyEvent(credentials, (ready) => named(listAt(ready, 'servers')))
}

export function channels(credentials: Credentials, server: string): Promise<Named[]> {
  return withReadyEvent(credentials, (ready) =>
    named(listAt(ready, 'channels').filter((channel) => at(channel, 'server') === server)),
  )
}

export async function people(
  credentials: Credentials,
  server: string | null,
  query: string,
): Promise<Person[]> {
  if (server !== null) {
    return bestMatches(await search(credentials, server, query), query)
  }

  const searches = (await servers(credentials)).map(
    ({ id }) =>
      () =>
        search(credentials, id, query),
  )
  const known = /^[0-9A-Za-z]{26}$/.test(query) ? [() => byId(credentials, query)] : []

  return bestMatches(await fromEverySource([...searches, ...known]), query)
}
