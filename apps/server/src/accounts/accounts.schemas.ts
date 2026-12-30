import { z } from 'zod'

import type { Field } from '../services/form.js'
import type { Fact, Found } from '../services/service.js'

const name = z.string().trim().max(100, 'Name must be 100 characters or fewer.')
const settings = z.record(z.string(), z.unknown())
const tokenExpiresAt = z.iso.datetime({ offset: true }).transform((value) => new Date(value))

const login = {
  kind: z.string(),
  address: z.string().trim().default(''),
  account: z.string().trim().default(''),
  secret: z.string().trim().default(''),
  settings: settings.default({}),
  sameAppAs: z.uuid().optional(),
}

export const accountCheck = z.object(login)

export const newAccount = z.object({
  ...login,
  name: name.default(''),
  tokenExpiresAt: tokenExpiresAt.nullable().default(null),
})

export const accountChange = z.object({
  name: name.optional(),
  enabled: z.boolean().optional(),
  address: z.string().trim().min(1, 'Enter the server address.').optional(),
  account: z.string().trim().min(1, 'Enter the username.').optional(),
  secret: z.string().trim().min(1, 'Enter the new login.').optional(),
  settings: settings.optional(),
  tokenExpiresAt: tokenExpiresAt.nullable().optional(),
})

export type AccountCheck = z.infer<typeof accountCheck>
export type NewAccount = z.infer<typeof newAccount>
export type AccountChange = z.infer<typeof accountChange>

export type AccountStatus =
  'connected' | 'needs_sign_in' | 'expires_soon' | 'expired' | 'login_refused' | 'off'

export type AccountAction = 'sign_in' | 'replace_login' | null

export type CheckedLogin = { found: Found | null }

export type ServiceDescription = {
  id: string
  title: string
  icon: { paths: string[] }
  rows: Field[][]
  signIn: { required: boolean } | null
  reusesApps: boolean
  canChangeLogin: boolean
  submitLabel: string | null
  abilities: 'mentions'[]
}

export type ServiceDescriptions = { version: number; services: ServiceDescription[] }

export type SavedApps = {
  callbackAddress: string
  apps: { accountId: string; name: string; identifier: string }[]
}

export type Account = {
  id: string
  kind: string
  name: string
  toolPrefix: string
  address: string
  account: string | null
  settings: Record<string, unknown>
  secretSettings: string[]
  status: AccountStatus
  facts: Fact[]
  action: AccountAction
  enabled: boolean
  signedIn: boolean
  signedInAs: string | null
  signedInAt: Date | null
  tokenExpiresAt: Date | null
  createdAt: Date
  lastUsedAt: Date | null
  lastError: string | null
  mentions: { lastAt: Date | null; error: string | null } | null
  tools: { name: string; description: string; effect: string }[]
}
