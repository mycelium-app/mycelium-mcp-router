import { type Kysely, sql } from 'kysely'
import type { Migration } from 'kysely/migration'

const initial = `
create table used_calls (
  key_id text not null,
  call_id text not null,
  expires_at timestamptz not null,
  primary key (key_id, call_id)
);
create index used_calls_expiry on used_calls (expires_at);

create table accounts (
  id uuid primary key,
  network text not null,
  kind text not null,
  name text not null check (length(name) between 1 and 100),
  tool_prefix text not null,
  named_by_service boolean not null,
  address text not null,
  account text,
  settings text not null,
  secret text not null,
  session text,
  refresh_token text,
  session_expires_at timestamptz,
  signed_in_at timestamptz,
  token_expires_at timestamptz,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  last_error text,
  mentions_last_at timestamptz,
  mentions_error text,
  bot_name text,
  mentions_state text,
  unique (network, tool_prefix)
);
create unique index accounts_name on accounts (network, lower(name));

create table mentions (
  account uuid not null references accounts (id) on delete cascade,
  message_id text not null,
  at timestamptz not null,
  contents text,
  primary key (account, message_id)
);
create index mentions_expiry on mentions (at);
`

export const migrations: Record<string, Migration> = {
  '0001_initial': {
    async up(db: Kysely<unknown>) {
      await sql.raw(initial).execute(db)
    },
  },
}
