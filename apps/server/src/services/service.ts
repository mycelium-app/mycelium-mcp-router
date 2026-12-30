import type { Field } from './form.js'

export type Settings = Record<string, unknown>

export type Credentials = {
  address: string
  account: string
  secret: string
  settings: Settings
  session: string | null
}

export type ToolEffect = 'read' | 'write' | 'delete'

export type ToolDefinition = {
  name: string
  description: string
  inputSchema: { type: 'object'; [key: string]: unknown }
  effect: ToolEffect
  otherAccounts?: { arguments: string[]; refusal: string }
}

export type ToolOutput = { json: unknown } | { file: Buffer; mediaType: string }

export type Sibling = { id: string; name: string; credentials: Credentials }

export type CallContext = {
  accountId: string
  credentials: Credentials
  saves: boolean
  siblings(): Promise<Sibling[]>
}

export type ServiceSession = { access: string; refresh: string | null; expiresAt: Date | null }

export type BrowserSignIn = {
  required: string
  address(credentials: Credentials, callback: string, state: string): string
  finish(credentials: Credentials, query: URLSearchParams, callback: string): Promise<ServiceSession>
  refresh?(credentials: Credentials, refreshToken: string): Promise<ServiceSession>
  appOf?(credentials: Credentials): string
  nameOf?(credentials: Credentials): Promise<string | undefined>
  signedInAsLabel?: string
  stateLabel?: string
}

export type Fact = { label: string; value: string }

export type Found = {
  facts: Fact[]
  items: { name: string; note: string | null }[]
  [detail: string]: unknown
}

export type Verified = { settings?: Settings; found?: Found }

export type Named = { id: string; name: string }

export type Person = Named & { username: string }

export type Mention = {
  service: string
  message: string
  at: number
  server: Named | null
  place: { id: string; name: string | null; parent: Named | null }
  author: { id: string; name: string; bot: boolean }
  text: string
  link: string | null
  reply_to: { message: string; author: Named | null; text: string | null } | null
  attachments: { name: string; link: string | null }[]
  context: { author: Named; text: string; at: number }[]
}

export type MentionEvents = {
  signedIn(name: string): void
  mention(mention: Mention): Promise<void>
  saved(state: unknown): void
}

export type MentionSource = {
  listen(credentials: Credentials, saved: unknown, on: MentionEvents, signal: AbortSignal): Promise<void>
  servers(credentials: Credentials): Promise<Named[]>
  channels(credentials: Credentials, server: string): Promise<Named[]>
  people(credentials: Credentials, server: string | null, query: string): Promise<Person[]>
}

export type Service = {
  kind: string
  title: string
  icon: string[]
  rows: Field[][]
  accountLabel?: string
  submitLabel?: string
  canChangeLogin?: boolean
  needsAddress: boolean
  defaultAddress?: string
  accountPrompt?: string
  secretPrompt: string
  secretSettings: string[]
  tools: ToolDefinition[]
  mentions?: MentionSource
  signIn?: BrowserSignIn
  readSettings(settings: Settings): Settings
  verify(credentials: Credentials): Promise<Verified>
  call(context: CallContext, tool: string, args: unknown): Promise<ToolOutput>
  forget?(accountId: string): void
}

export class ServiceError extends Error {
  constructor(
    message: string,
    readonly field = 'secret',
  ) {
    super(message)
  }
}

export class LoginRefused extends ServiceError {}

export class ListeningRefused extends ServiceError {}

export class SessionRefused extends Error {}
