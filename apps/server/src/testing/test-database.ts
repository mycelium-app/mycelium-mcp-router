import { randomUUID } from 'node:crypto'

import pg from 'pg'

export const ADMIN_URL =
  process.env['TEST_DATABASE_ADMIN_URL'] ?? 'postgres://router:router@127.0.0.1:15511/postgres'

async function asAdmin(statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: ADMIN_URL })
  await client.connect()

  try {
    await client.query(statement)
  } finally {
    await client.end()
  }
}

export async function createTestDatabase(): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `router_test_${randomUUID().replaceAll('-', '')}`
  await asAdmin(`create database ${name}`)

  const url = new URL(ADMIN_URL)
  url.pathname = `/${name}`

  return { url: url.href, drop: () => asAdmin(`drop database if exists ${name} with (force)`) }
}

export async function checkTestServer(): Promise<void> {
  await asAdmin('select 1')
}
