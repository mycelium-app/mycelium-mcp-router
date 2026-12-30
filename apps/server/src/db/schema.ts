import type { ColumnType, Generated } from 'kysely'

type Created = ColumnType<Date, Date | undefined, Date>
type Json = ColumnType<unknown, string, string>

export type Database = {
  users: {
    id: Generated<string>
    issuer: string
    subject: string
    name: string
    createdAt: Created
  }
  sessions: { tokenHash: string; userId: string; expiresAt: Date }
  accounts: {
    id: string
    ownerId: string
    kind: string
    name: string
    toolPrefix: string
    namedByService: boolean
    address: string
    account: string | null
    settings: string
    secret: string
    session: string | null
    refreshToken: string | null
    sessionExpiresAt: Date | null
    signedInAt: Date | null
    tokenExpiresAt: Date | null
    enabled: Generated<boolean>
    createdAt: Created
    lastUsedAt: Date | null
    lastError: string | null
    loginRefused: Generated<boolean>
    mentionsLastAt: Date | null
    mentionsError: string | null
    botName: string | null
    mentionsState: string | null
  }
  mentions: {
    account: string
    messageId: string
    at: Date
    contents: string | null
    ruleId: string
  }
  apps: {
    id: Generated<string>
    ownerId: string
    name: string
    network: string | null
    machines: ColumnType<string[], string, string>
    groups: ColumnType<{ id: string; name: string }[] | null, string | null, string | null>
    takesMentions: Generated<boolean>
    createdAt: Created
    lastUsedAt: Date | null
    disconnectedAt: Date | null
  }
  appTokens: {
    id: Generated<string>
    appId: string
    accessHash: string
    refreshHash: string
    accessExpiresAt: Date
    usedAt: Date | null
  }
  authorizationCodes: {
    codeHash: string
    ownerId: string
    clientId: string
    name: string
    redirectUri: string
    codeChallenge: string
    network: string | null
    machines: ColumnType<string[], string, string>
    expiresAt: Date
  }
  mentionRules: {
    id: Generated<string>
    accountId: string
    position: number
    serverId: string | null
    serverName: string | null
    channels: Json | null
    people: Json | null
    appId: string
    groupId: string
    groupName: string
    createdAt: Created
  }
}
