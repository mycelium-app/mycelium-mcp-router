import { Buffer } from 'node:buffer'
import { fileURLToPath } from 'node:url'

import { z } from 'zod'

import { SEALING_KEY_BYTES } from '../constants.js'

export const CONFIG = Symbol('CONFIG')

const address = z.url().transform((value) => value.replace(/\/+$/, ''))
const optionalText = z
  .string()
  .optional()
  .transform((value) => value?.trim() || undefined)

const environment = z.object({
  DATABASE_URL: z.string().min(1),
  ORIGIN: address,
  SEALING_KEY: z
    .base64()
    .transform((value) => Buffer.from(value, 'base64'))
    .refine((key) => key.length === SEALING_KEY_BYTES),
  OIDC_ISSUER: z.url(),
  OIDC_CLIENT_ID: z.string().min(1),
  OIDC_CLIENT_SECRET: z.string().min(1),
  SESSION_SECRET: z.string().min(32),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  WEB_DIR: z.string().default(fileURLToPath(new URL('../../../web/dist', import.meta.url))),
  MAIL_EXTRA_CA: optionalText,
  SKIP_MIGRATIONS: z.stringbool().default(false),
})

export type Config = {
  databaseUrl: string
  origin: string
  sealingKey: Buffer
  oidc: { issuer: string; clientId: string; clientSecret: string }
  sessionSecret: string
  port: number
  webDir: string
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
    oidc: {
      issuer: value.OIDC_ISSUER,
      clientId: value.OIDC_CLIENT_ID,
      clientSecret: value.OIDC_CLIENT_SECRET,
    },
    sessionSecret: value.SESSION_SECRET,
    port: value.PORT,
    webDir: value.WEB_DIR,
    mailExtraCa: value.MAIL_EXTRA_CA,
    skipMigrations: value.SKIP_MIGRATIONS,
  }
}
