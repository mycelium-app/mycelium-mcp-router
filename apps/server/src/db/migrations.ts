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

const people = `
drop table used_calls;

create table users (
  id uuid primary key default gen_random_uuid(),
  issuer text not null,
  subject text not null,
  name text not null,
  created_at timestamptz not null default now(),
  unique (issuer, subject)
);
create table sessions (
  token_hash text primary key,
  user_id uuid not null references users (id) on delete cascade,
  expires_at timestamptz not null
);
create index sessions_expiry on sessions (expires_at);

alter table accounts drop constraint accounts_network_tool_prefix_key;
drop index accounts_name;
alter table accounts drop column network;
alter table accounts add column owner_id uuid not null references users (id) on delete cascade;
alter table accounts add constraint accounts_owner_tool_prefix unique (owner_id, tool_prefix);
create unique index accounts_name on accounts (owner_id, lower(name));

create table apps (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references users (id) on delete cascade,
  name text not null,
  network text,
  machines jsonb not null default '[]',
  groups jsonb,
  takes_mentions boolean not null default false,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  disconnected_at timestamptz
);
create unique index apps_network on apps (owner_id, network) where network is not null;
create table app_tokens (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references apps (id) on delete cascade,
  access_hash text not null unique,
  refresh_hash text not null unique,
  access_expires_at timestamptz not null,
  used_at timestamptz
);
create index app_tokens_app on app_tokens (app_id);

create table authorization_codes (
  code_hash text primary key,
  owner_id uuid not null references users (id) on delete cascade,
  client_id text not null,
  name text not null,
  redirect_uri text not null,
  code_challenge text not null,
  network text,
  machines jsonb not null default '[]',
  expires_at timestamptz not null
);

create table mention_rules (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references accounts (id) on delete cascade,
  position integer not null,
  server_id text,
  server_name text,
  channels jsonb,
  people jsonb,
  app_id uuid not null references apps (id) on delete cascade,
  group_id text not null,
  group_name text not null,
  created_at timestamptz not null default now()
);
create index mention_rules_account on mention_rules (account_id, position);
alter table mentions add column rule_id uuid not null references mention_rules (id) on delete cascade;
create index mentions_rule on mentions (rule_id);
`

export const migrations: Record<string, Migration> = {
  '0001_initial': {
    async up(db: Kysely<unknown>) {
      await sql.raw(initial).execute(db)
    },
  },
  '0002_people': {
    async up(db: Kysely<unknown>) {
      await sql.raw(people).execute(db)
    },
  },
  '0003_login_refused': {
    async up(db: Kysely<unknown>) {
      await sql
        .raw('alter table accounts add column login_refused boolean not null default false')
        .execute(db)
    },
  },
}
