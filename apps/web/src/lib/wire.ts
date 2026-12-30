import type { Account as ServerAccount } from '@router/server/accounts/accounts.schemas'
import type { ConnectedApp as ServerConnectedApp } from '@router/server/apps/apps.schemas'

type Wire<Value> = Value extends Date
  ? string
  : Value extends (infer Item)[]
    ? Wire<Item>[]
    : Value extends object
      ? { [Key in keyof Value]: Wire<Value[Key]> }
      : Value

export type {
  CheckedLogin,
  SavedApps,
  ServiceDescription,
  ServiceDescriptions,
} from '@router/server/accounts/accounts.schemas'
export type { Rule, RuleEntry } from '@router/server/mentions/rules.schemas'
export type { AuthorizationDetails } from '@router/server/oauth/oauth.schemas'
export type { Field } from '@router/server/services/form'
export type { Found, Named, Person } from '@router/server/services/service'

export type Account = Wire<Omit<ServerAccount, 'settings'>> & { settings: Record<string, unknown> }
export type ConnectedApp = Wire<ServerConnectedApp>
