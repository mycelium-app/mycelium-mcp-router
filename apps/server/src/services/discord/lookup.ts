import { at, booleanAt, listAt, numberAt, textAt } from '../../common/values.js'
import { bestMatches, fromEverySource } from '../people.js'
import { type Credentials, type Named, type Person, ServiceError } from '../service.js'
import { discordReply, discordRequest, discordSend } from './discord.js'

const MOST_FOUND = 100
const CATEGORY = 4

export function shownName(user: unknown, member?: unknown): string | undefined {
  return textAt(member, 'nick') ?? textAt(user, 'global_name') ?? textAt(user, 'username')
}

function named(list: unknown): Named[] {
  return listAt(list).flatMap((entry) => {
    const id = textAt(entry, 'id')

    return id === undefined ? [] : [{ id, name: textAt(entry, 'name') ?? id }]
  })
}

function peopleOf(members: unknown[]): Person[] {
  return members.flatMap((member) => {
    const user = at(member, 'user')
    const id = textAt(user, 'id')

    if (id === undefined || booleanAt(user, 'bot') === true) {
      return []
    }

    return [{ id, name: shownName(user, member) ?? id, username: textAt(user, 'username') ?? '' }]
  })
}

async function search(credentials: Credentials, server: string, query: string): Promise<Person[]> {
  const parameters = new URLSearchParams({ query, limit: String(MOST_FOUND) })
  const path = `guilds/${encodeURIComponent(server)}/members/search?${parameters}`

  return peopleOf(listAt(await discordSend(discordRequest(credentials, 'GET', path))))
}

async function byId(credentials: Credentials, server: string | null, id: string): Promise<Person[]> {
  const path = server === null ? `users/${id}` : `guilds/${encodeURIComponent(server)}/members/${id}`
  const reply = await discordReply(discordRequest(credentials, 'GET', path))

  if (reply.status === 404) {
    return []
  }

  if (reply.status !== 200) {
    throw new ServiceError(`Discord answered with status ${reply.status}. Try again in a moment.`)
  }

  return peopleOf([server === null ? { user: reply.json } : reply.json])
}

export async function servers(credentials: Credentials): Promise<Named[]> {
  return named(await discordSend(discordRequest(credentials, 'GET', 'users/@me/guilds')))
}

export async function channels(credentials: Credentials, server: string): Promise<Named[]> {
  const path = `guilds/${encodeURIComponent(server)}/channels`
  const body = await discordSend(discordRequest(credentials, 'GET', path))

  return named(listAt(body).filter((channel) => numberAt(channel, 'type') !== CATEGORY))
}

export async function people(
  credentials: Credentials,
  server: string | null,
  query: string,
): Promise<Person[]> {
  const known = /^\d{15,20}$/.test(query) ? [() => byId(credentials, server, query)] : []

  if (server !== null) {
    const found = await Promise.all(
      [...known, () => search(credentials, server, query)].map((find) => find()),
    )

    return bestMatches(found.flat(), query)
  }

  const searches = (await servers(credentials)).map(
    ({ id }) =>
      () =>
        search(credentials, id, query),
  )

  return bestMatches(await fromEverySource([...known, ...searches]), query)
}
