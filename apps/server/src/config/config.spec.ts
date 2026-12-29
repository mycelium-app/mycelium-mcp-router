import { expect, it } from 'vitest'

import { PUBLIC_KEY, TOKEN } from '../testing/signing.js'
import { loadConfig } from './config.js'

const environment = {
  DATABASE_URL: 'postgres://router@db.example.com/router',
  ORIGIN: 'https://router.example.com/',
  SEALING_KEY: Buffer.alloc(32, 1).toString('base64'),
  RUNTIME_NETWORK: 'harbour',
  RUNTIME_PUBLIC_KEYS: JSON.stringify([PUBLIC_KEY]),
  RUNTIME_TOKEN: TOKEN,
}

it('starts with every setting in place', () => {
  expect(loadConfig(environment)).toMatchObject({
    origin: 'https://router.example.com',
    runtime: { network: 'harbour', publicKeys: [PUBLIC_KEY] },
    port: 3000,
  })
})

it.each([
  ['no token', { RUNTIME_TOKEN: '' }, 'RUNTIME_TOKEN'],
  ['a short token', { RUNTIME_TOKEN: 'invented-short-token' }, 'RUNTIME_TOKEN'],
  ['no public key', { RUNTIME_PUBLIC_KEYS: '[]' }, 'RUNTIME_PUBLIC_KEYS'],
  ['keys that are not JSON', { RUNTIME_PUBLIC_KEYS: 'x' }, 'RUNTIME_PUBLIC_KEYS'],
  [
    'a private key',
    { RUNTIME_PUBLIC_KEYS: JSON.stringify([{ ...PUBLIC_KEY, d: 'x' }]) },
    'RUNTIME_PUBLIC_KEYS',
  ],
  ['a short sealing key', { SEALING_KEY: Buffer.alloc(16).toString('base64') }, 'SEALING_KEY'],
])('does not start with %s, and names the setting without its value', (_, change, name) => {
  expect(() => loadConfig({ ...environment, ...change })).toThrow(
    `Set or correct these environment variables: ${name}.`,
  )
})
