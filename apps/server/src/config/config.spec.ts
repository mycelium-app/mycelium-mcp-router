import { expect, it } from 'vitest'

import { loadConfig } from './config.js'

const environment = {
  DATABASE_URL: 'postgres://router@db.example.com/router',
  ORIGIN: 'https://router.example.com/',
  SEALING_KEY: Buffer.alloc(32, 1).toString('base64'),
  OIDC_ISSUER: 'https://login.example.com/',
  OIDC_CLIENT_ID: 'router',
  OIDC_CLIENT_SECRET: 'an-invented-client-secret',
  SESSION_SECRET: 'an-invented-secret-for-tests-only-0000',
}

it('starts with every setting in place', () => {
  expect(loadConfig(environment)).toMatchObject({
    origin: 'https://router.example.com',
    oidc: {
      issuer: 'https://login.example.com/',
      clientId: 'router',
      clientSecret: 'an-invented-client-secret',
    },
    sessionSecret: 'an-invented-secret-for-tests-only-0000',
    port: 3000,
  })
})

it('points at the page that the server is built beside', () => {
  expect(loadConfig(environment).webDir).toMatch(/apps\/web\/dist$/)
})

it.each([
  ['no issuer', { OIDC_ISSUER: '' }, 'OIDC_ISSUER'],
  ['an issuer that is not a URL', { OIDC_ISSUER: 'login' }, 'OIDC_ISSUER'],
  ['no client ID', { OIDC_CLIENT_ID: '' }, 'OIDC_CLIENT_ID'],
  ['no client secret', { OIDC_CLIENT_SECRET: '' }, 'OIDC_CLIENT_SECRET'],
  ['a short session secret', { SESSION_SECRET: 'invented-short-secret' }, 'SESSION_SECRET'],
  ['a short sealing key', { SEALING_KEY: Buffer.alloc(16).toString('base64') }, 'SEALING_KEY'],
])('does not start with %s, and names the setting without its value', (_, change, name) => {
  expect(() => loadConfig({ ...environment, ...change })).toThrow(
    `Set or correct these environment variables: ${name}.`,
  )
})
