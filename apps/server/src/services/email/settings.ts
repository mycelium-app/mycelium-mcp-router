import { clamp, countAt, listAt, trimmedAt } from '../../common/values.js'
import { ServiceError, type Settings } from '../service.js'

export const MAX_TRANSFER_BYTES = 20 * 1024 * 1024
export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100
export const MAX_BODY_CHARACTERS = 20_000
export const MAX_BODY_BYTES = MAX_BODY_CHARACTERS * 12
export const INBOX = 'INBOX'
export const TIMEOUT_MS = 45_000
export const LIMITS = { callMs: TIMEOUT_MS }
export const EXTRA_CA_VARIABLE = 'MAIL_EXTRA_CA'

export type Encryption = 'tls' | 'starttls'

export type MailSettings = {
  imapHost: string
  imapPort: number
  imapTls: Encryption
  smtpHost: string
  smtpPort: number
  smtpTls: Encryption
  from: string | undefined
}

function parseEncryption(value: string | undefined, label: string, key: string): Encryption {
  if (value === undefined) {
    return 'tls'
  }

  if (value === 'tls') {
    return 'tls'
  }

  if (value === 'starttls') {
    return 'starttls'
  }

  if (value === 'none') {
    throw new ServiceError(
      `Choose TLS or STARTTLS for ${label}. Mycelium does not send your password unencrypted.`,
      key,
    )
  }

  throw new ServiceError(`Choose how to secure the ${label} connection: TLS or STARTTLS.`, key)
}

function settingText(settings: Settings, key: string): string | undefined {
  return trimmedAt(settings, key)
}

function settingPort(
  settings: Settings,
  key: string,
  encryption: Encryption,
  defaults: [number, number],
): number {
  const entered = settings[key]

  if (entered === null || entered === undefined) {
    return encryption === 'tls' ? defaults[0] : defaults[1]
  }

  const port = countAt(settings, key)

  if (port === undefined || port < 1 || port > 65535) {
    throw new ServiceError(`Enter ${key.replace('_', ' ')} as a number from 1 to 65535.`, key)
  }

  return port
}

export function parseSettings(settings: Settings): MailSettings {
  const imapTls = parseEncryption(trimmedAt(settings, 'imap_tls'), 'IMAP', 'imap_tls')
  const smtpTls = parseEncryption(trimmedAt(settings, 'smtp_tls'), 'SMTP', 'smtp_tls')
  const imapHost = settingText(settings, 'imap_host')

  if (!imapHost) {
    throw new ServiceError('Enter the IMAP server, for example imap.example.com.', 'imap_host')
  }

  const smtpHost = settingText(settings, 'smtp_host')

  if (!smtpHost) {
    throw new ServiceError('Enter the SMTP server, for example smtp.example.com.', 'smtp_host')
  }

  return {
    imapHost,
    imapPort: settingPort(settings, 'imap_port', imapTls, [993, 143]),
    imapTls,
    smtpHost,
    smtpPort: settingPort(settings, 'smtp_port', smtpTls, [465, 587]),
    smtpTls,
    from: settingText(settings, 'from'),
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function argText(args: unknown, key: string): string | undefined {
  return trimmedAt(args, key)
}

export function argAddresses(args: unknown, key: string): string[] {
  return listAt(args, key)
    .flatMap((entry) => (typeof entry === 'string' ? [entry.trim()] : []))
    .filter((entry) => entry !== '')
}

export function limitOf(args: unknown): number {
  return clamp(countAt(args, 'limit') ?? DEFAULT_LIMIT, 1, MAX_LIMIT)
}

export function folderOf(args: unknown, key: string): string {
  return trimmedAt(args, key) ?? INBOX
}

export function uidOf(args: unknown, key: string): number {
  const value = trimmedAt(args, key)
  const id = value !== undefined && /^\d+$/.test(value) ? Number(value) : Number.NaN

  if (!Number.isInteger(id) || id <= 0 || id > 4_294_967_295) {
    throw new ServiceError(`Give the message's id in ${key}, as listed by list_messages or search_messages.`)
  }

  return id
}

export function parseMailbox(value: string): { name: string; address: string; domain: string } | null {
  const trimmed = value.trim()
  const angle = /^("[^"\r\n]*"\s*|[^<>@,;:"\r\n]*)<([^<>]+)>$/.exec(trimmed)
  const address = (angle ? angle[2] : trimmed) ?? ''

  if (!/^[^\s@,;:<>()"]+@[^\s@,;:<>()"]+$/.test(address)) {
    return null
  }

  const domain = address.slice(address.indexOf('@') + 1)

  return { name: (angle?.[1] ?? '').trim().replace(/^"|"$/g, ''), address, domain }
}

export function normaliseSettings(settings: Settings): Settings {
  const parsed = parseSettings(settings)
  const normalised: Settings = {
    imap_host: parsed.imapHost,
    imap_port: parsed.imapPort,
    imap_tls: parsed.imapTls,
    smtp_host: parsed.smtpHost,
    smtp_port: parsed.smtpPort,
    smtp_tls: parsed.smtpTls,
  }

  if (parsed.from !== undefined && parseMailbox(parsed.from) === null) {
    throw new ServiceError(
      'Enter the address to send from as an email address, for example sam@example.com.',
      'from',
    )
  }

  if (parsed.from !== undefined) {
    normalised.from = parsed.from
  }

  return normalised
}
