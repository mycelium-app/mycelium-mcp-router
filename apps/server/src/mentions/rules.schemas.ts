import { z } from 'zod'

const named = z.object({ id: z.string().min(1).max(200), name: z.string().min(1).max(200) })
const person = named.extend({ username: z.string().max(200) })

export const ruleEntry = z.object({
  server: named.nullable(),
  channels: z.array(named).min(1, 'Choose at least one channel.').max(200).nullable(),
  people: z.array(person).min(1, 'Choose at least one person.').max(200).nullable(),
  appId: z.uuid(),
  groupId: z.string().min(1).max(200),
})

export const ruleOrder = z.object({ ids: z.array(z.uuid()).max(500) })

export type RuleEntry = z.infer<typeof ruleEntry>
export type RuleOrder = z.infer<typeof ruleOrder>

export type RuleProblem = 'group_deleted' | 'mentions_off' | 'app_disconnected'

export type Rule = {
  id: string
  server: RuleEntry['server']
  channels: RuleEntry['channels']
  people: RuleEntry['people']
  app: { id: string; name: string }
  group: { id: string; name: string }
  problem: RuleProblem | null
}
