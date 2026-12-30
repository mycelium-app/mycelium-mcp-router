import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import process from 'node:process'

import { createTestApp } from './test-app.js'

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, 'close')

  return port
}

const { WEB_DIR, PORT } = process.env
const passedOn = Object.entries({ WEB_DIR }).filter(
  (entry): entry is [string, string] => entry[1] !== undefined,
)
const port = Number(PORT) || (await freePort())
const url = `http://127.0.0.1:${port}`
const test = await createTestApp({ ...Object.fromEntries(passedOn), ORIGIN: url }, { hasRealClock: true })
const cookie = test.sam.cookie

test.server.listen(port, '127.0.0.1')
await once(test.server, 'listening')
process.stdout.write(`${JSON.stringify({ url, cookie })}\n`)

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => void test.close().then(() => process.exit(0)))
}
