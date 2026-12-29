import type { ColumnType, Generated } from 'kysely'

type Created = ColumnType<Date, Date | undefined, Date>

export type Database = {
  usedCalls: { keyId: string; callId: string; expiresAt: Date }
  accounts: {
    id: string
    network: string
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
  }
}
