import { Buffer } from 'node:buffer'

import { z } from 'zod'

import { SEALING_KEY_BYTES, SHORTEST_TOKEN } from '../constants.js'

export const CONFIG = Symbol('CONFIG')

const address = z.url().transform((value) => value.replace(/\/+$/, ''))
const optionalText = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined)

const publicKey = z.strictObject({
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  x: z.string().length(43),
})
const publicKeys = z
  .string()
  .transform((value, context): unknown => {
    try {
      return JSON.parse(value)
    } catch {
      context.addIssue('This is not JSON.')

      return z.NEVER
    }
  })
  .pipe(z.array(publicKey).min(1))

const environment = z.object({
  DATABASE_URL: z.string().min(1),
  ORIGIN: address,
  SEALING_KEY: z
    .base64()
    .transform((value) => Buffer.from(value, 'base64'))
    .refine((key) => key.length === SEALING_KEY_BYTES),
  RUNTIME_NETWORK: z.string().trim().min(1).max(200),
  RUNTIME_PUBLIC_KEYS: publicKeys,
  RUNTIME_TOKEN: z.string().trim().min(SHORTEST_TOKEN),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  MAIL_EXTRA_CA: optionalText,
  SKIP_MIGRATIONS: z.stringbool().default(false),
})

type PublicKey = z.infer<typeof publicKey>

export type Config = {
  databaseUrl: string
  origin: string
  sealingKey: Buffer
  runtime: { network: string; publicKeys: PublicKey[]; token: string }
  port: number
  mailExtraCa: string | undefined
  skipMigrations: boolean
}

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = environment.safeParse(env)

  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))]

    throw new ConfigError(`Set or correct these environment variables: ${names.join(', ')}.`)
  }

  const value = parsed.data

  return {
    databaseUrl: value.DATABASE_URL,
    origin: value.ORIGIN,
    sealingKey: value.SEALING_KEY,
    runtime: {
      network: value.RUNTIME_NETWORK,
      publicKeys: value.RUNTIME_PUBLIC_KEYS,
      token: value.RUNTIME_TOKEN,
    },
    port: value.PORT,
    mailExtraCa: value.MAIL_EXTRA_CA,
    skipMigrations: value.SKIP_MIGRATIONS,
  }
}
