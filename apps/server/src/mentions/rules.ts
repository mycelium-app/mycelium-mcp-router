import type { Mention } from '../services/service.js'
import type { RuleRow } from './rules.repository.js'
import type { RuleEntry, RuleProblem } from './rules.schemas.js'

export function matches(
  { serverId, channels, people }: Pick<RuleRow, 'serverId' | 'channels' | 'people'>,
  { server, place, author }: Pick<Mention, 'server' | 'place' | 'author'>,
): boolean {
  const places = [place.id, place.parent?.id]
  const chosenChannels = channels as RuleEntry['channels']
  const chosenPeople = people as RuleEntry['people']

  return (
    !author.bot &&
    serverId === (server?.id ?? null) &&
    (chosenChannels === null || chosenChannels.some(({ id }) => places.includes(id))) &&
    (chosenPeople === null || chosenPeople.some(({ id }) => id === author.id))
  )
}

export function problemOf({ app, groupId }: Pick<RuleRow, 'app' | 'groupId'>): RuleProblem | null {
  if (app.disconnectedAt !== null) {
    return 'app_disconnected'
  }

  if (!app.takesMentions) {
    return 'mentions_off'
  }

  return app.groups?.some(({ id }) => id === groupId) ? null : 'group_deleted'
}
