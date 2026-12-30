import { z } from 'zod'

import { MOST_MACHINE_CHARACTERS, MOST_MACHINES } from '../constants.js'

export const runtimeState = z.object({
  runtime: z.object({
    network: z.string(),
    machines: z.array(z.string().max(MOST_MACHINE_CHARACTERS)).max(MOST_MACHINES),
    groups: z.array(z.object({ id: z.string().min(1).max(200), name: z.string() })),
    mentions: z.boolean(),
  }),
})

export type RuntimeState = z.infer<typeof runtimeState>

export type Tokens = { access_token: string; refresh_token: string; expires_in: number }

export type AppSession = { appId: string; ownerId: string; network: string | null }

export type NewApp = { name: string; network: string | null; machines: string[] }

export type ConnectedApp = {
  id: string
  name: string
  network: string | null
  machines: string[]
  groups: { id: string; name: string }[] | null
  takesMentions: boolean
  connectedAt: Date
  lastUsedAt: Date | null
  mentionRules: number
}
