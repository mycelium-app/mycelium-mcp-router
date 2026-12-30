export const MIGRATION_LOCK = 7_402_532

export const SESSION_COOKIE = 'router_session'
export const SIGN_IN_COOKIE = 'router_sign_in'
export const SESSION_DAYS = 30
export const SIGN_IN_MINUTES = 10
export const AUTHORIZATION_CODE_SECONDS = 600

export const MCP_PATH = '/mcp'
export const RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`
export const ACCOUNTS_PATH = '/api/accounts'
export const SERVICES_VERSION = 1
export const ROUTER_EXTENSION = 'mycelium/router'
export const SAVES_META_KEY = 'mycelium/saves'
export const ACCOUNT_META_KEY = 'mycelium/account'
export const ACCOUNTS_META_KEY = 'mycelium/accounts'

export const DATABASE_TIMEOUT_MS = 1000
export const RETRY_FIRST_MS = 500
export const RETRY_LONGEST_MS = 10_000

export const MOST_JSON_BYTES = 2 * 1024 * 1024
export const MOST_MCP_BYTES = 30 * 1024 * 1024
export const MOST_REPLY_BYTES = 64 * 1024 * 1024
export const REQUEST_TIMEOUT_MS = 30_000

export const SEALING_KEY_BYTES = 32
export const SEALING_NONCE_BYTES = 12
export const SEALING_TAG_BYTES = 16

export const SESSION_MARGIN_MS = 60_000
export const EXPIRES_SOON_DAYS = 14
export const MOST_NAME_TRIES = 100

export const LIVE_RUNTIME_PATH = '/api/live/runtime'
export const MENTIONS_KEPT_MS = 7 * 86_400_000
export const MOST_UNANSWERED = 100
export const MOST_MENTION_BYTES = 1024 * 1024
export const MENTION_WRAPPING_BYTES = 2048
export const MOST_RUNTIME_MESSAGE_BYTES = 1024 * 1024
export const MOST_ATTACHMENTS_WHEN_SHORTENED = 100
export const MOST_QUERY_CHARACTERS = 100

export const MOST_MACHINES = 20
export const MOST_NAMED_MACHINES = 3
export const MOST_MACHINE_CHARACTERS = 100
export const MOST_NETWORK_CHARACTERS = 200
export const ACCESS_TOKEN_SECONDS = 3600
export const LONGEST_USE_WRITE_MS = 60_000
