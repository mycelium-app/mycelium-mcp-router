import { fileURLToPath } from 'node:url'

import { build } from 'vite'

export default async function setup(): Promise<void> {
  const before = process.env['NODE_ENV']
  process.env['NODE_ENV'] = 'production'
  await build({ root: fileURLToPath(new URL('..', import.meta.url)), logLevel: 'error' })
  process.env['NODE_ENV'] = before
}
