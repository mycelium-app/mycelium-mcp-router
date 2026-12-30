import { readFileSync } from 'node:fs'
import { rootCertificates, type ConnectionOptions } from 'node:tls'

import { ImapFlow } from 'imapflow'
import { createTransport } from 'nodemailer'

import type { Credentials, Verified } from '../service.js'
import { LoginRefused, ServiceError } from '../service.js'

import {
  EXTRA_CA_VARIABLE,
  MAX_TRANSFER_BYTES,
  TIMEOUT_MS,
  type MailSettings,
  parseSettings,
} from './settings.js'

export function unreachableServer(protocol: string, host: string): string {
  return `Mycelium could not connect to the ${protocol} server ${host}. Check the server, port and security setting, then try again.`
}

export const IMAP_LOGIN_REFUSED =
  'The IMAP server did not accept this username and password. Check them, and use an app password if your provider needs one, then try again.'

export function smtpRefused(host: string): string {
  return `The SMTP server ${host} did not accept this username and password, or could not be reached. Check the server, port, security setting and password, then try again.`
}

function extraCa(): string[] {
  const path = process.env[EXTRA_CA_VARIABLE]

  if (!path) {
    return []
  }

  try {
    return readFileSync(path, 'utf8')
      .split(/(?=-----BEGIN CERTIFICATE-----)/)
      .filter((block) => block.includes('-----BEGIN CERTIFICATE-----'))
  } catch {
    return []
  }
}

function tlsOptions(): ConnectionOptions {
  return { ca: [...rootCertificates, ...extraCa()] }
}

const CERTIFICATE_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_CERT_ALTNAME_FORMAT',
  'HOSTNAME_MISMATCH',
  'IP_ADDRESS_MISMATCH',
])

type ConnectFailure = {
  code?: string
  message?: string
  tlsFailed?: boolean
  responseStatus?: string
  serverResponseCode?: string
}

const TEMPORARY_CODES = new Set(['UNAVAILABLE', 'INUSE', 'LIMIT', 'SERVERBUG'])

function classify(error: unknown, host: string): ServiceError {
  const failure = error as ConnectFailure
  const isCertificate =
    CERTIFICATE_CODES.has(failure.code ?? '') || /certificate/i.test(failure.message ?? '')

  if (typeof failure.message === 'string' && failure.message.includes('STARTTLS')) {
    return new ServiceError(
      `The IMAP server ${host} does not offer STARTTLS. Choose TLS or check the port, then try again.`,
      'imap_tls',
    )
  }

  if (failure.tlsFailed || isCertificate) {
    return new ServiceError(
      `Mycelium could not set up a secure connection to ${host}. Check the security setting and that the server's certificate is valid, then try again.`,
      'imap_tls',
    )
  }

  if (failure.responseStatus === 'NO' || failure.responseStatus === 'BAD') {
    return TEMPORARY_CODES.has(failure.serverResponseCode ?? '')
      ? new ServiceError(IMAP_LOGIN_REFUSED)
      : new LoginRefused(IMAP_LOGIN_REFUSED)
  }

  return new ServiceError(unreachableServer('IMAP', host), 'imap_host')
}

export class TimedOut extends Error {}

export class CallState {
  private readonly ending = new AbortController()

  get signal(): AbortSignal {
    return this.ending.signal
  }

  closeAtEnd(client: ImapFlow): void {
    this.signal.addEventListener('abort', () => client.close(), { once: true })
  }

  throwIfExpired(): void {
    if (this.signal.aborted) {
      throw new TimedOut()
    }
  }

  expire(): void {
    this.ending.abort()
  }
}

export async function connect(
  settings: MailSettings,
  credentials: Credentials,
  call?: CallState,
): Promise<ImapFlow> {
  call?.throwIfExpired()

  const client = new ImapFlow({
    host: settings.imapHost,
    port: settings.imapPort,
    secure: settings.imapTls === 'tls',
    doSTARTTLS: settings.imapTls === 'starttls' ? true : undefined,
    auth: { user: credentials.account, pass: credentials.secret },
    logger: false,
    maxLiteralSize: MAX_TRANSFER_BYTES + 65536,
    tls: tlsOptions(),
  })

  client.on('error', () => undefined)
  call?.closeAtEnd(client)

  try {
    await client.connect()
  } catch (error) {
    client.close()
    throw classify(error, settings.imapHost)
  }

  call?.throwIfExpired()

  return client
}

export async function closeQuietly(client: ImapFlow): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), 2000)
    timer.unref()
  })
  const done = await Promise.race([
    client.logout().then(
      () => true as const,
      () => true as const,
    ),
    expired,
  ])

  clearTimeout(timer)

  if (!done) {
    client.close()
  }
}

export function smtpTransport(settings: MailSettings, credentials: Credentials) {
  return createTransport({
    host: settings.smtpHost,
    port: settings.smtpPort,
    secure: settings.smtpTls === 'tls',
    requireTLS: settings.smtpTls === 'starttls' ? true : undefined,
    auth: { user: credentials.account, pass: credentials.secret },
    logger: false,
    disableFileAccess: true,
    disableUrlAccess: true,
    tls: tlsOptions(),
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  })
}

export async function verify(credentials: Credentials): Promise<Verified> {
  const settings = parseSettings(credentials.settings)
  const client = await connect(settings, credentials)

  await closeQuietly(client)

  const transport = smtpTransport(settings, credentials)

  try {
    const accepted = await transport.verify()

    if (!accepted) {
      throw new ServiceError(unreachableServer('SMTP', settings.smtpHost), 'smtp_host')
    }
  } catch (error) {
    if (error instanceof ServiceError) {
      throw error
    }

    const code = (error as { code?: string }).code

    throw new ServiceError(smtpRefused(settings.smtpHost), code === 'EAUTH' ? 'secret' : 'smtp_host')
  }

  return {}
}
