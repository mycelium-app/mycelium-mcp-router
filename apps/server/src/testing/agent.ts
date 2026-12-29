import { once } from 'node:events'
import type { AddressInfo } from 'node:net'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

import { CALL_META_KEY, SAVES_META_KEY } from '../constants.js'
import { signCall, TOKEN } from './signing.js'
import type { TestApp } from './test-app.js'

export type Answer = { text: string; json: unknown; file: Buffer | undefined; isError: boolean }

export type TestAgent = {
  client: Client
  call(
    tool: string,
    args?: Record<string, unknown>,
    options?: { saves?: boolean; accounts?: string[] },
  ): Promise<Answer>
  close(): Promise<void>
}

export async function connectAgent(test: TestApp): Promise<TestAgent> {
  if (!test.server.listening) {
    test.server.listen(0, '127.0.0.1')
    await once(test.server, 'listening')
  }

  const { port } = test.server.address() as AddressInfo
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    }),
  )

  return {
    client,
    async call(tool, args = {}, options = {}) {
      const signature = signCall({ tool, args, accounts: options.accounts, now: test.clock.now() })
      const answer = await client.callTool({
        name: tool,
        arguments: args,
        _meta: { [CALL_META_KEY]: signature, [SAVES_META_KEY]: options.saves ?? false },
      })
      const part = answer.content[0]
      const text = part?.type === 'text' ? part.text : ''
      const blob = part?.type === 'resource' && 'blob' in part.resource ? part.resource.blob : undefined
      const isError = answer.isError === true

      return {
        text,
        json: text && !isError ? JSON.parse(text) : null,
        file: blob === undefined ? undefined : Buffer.from(blob, 'base64'),
        isError,
      }
    },
    close: () => client.close(),
  }
}
