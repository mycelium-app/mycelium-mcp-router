import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import express from 'express'

export type SeenRequest = {
  method: string
  path: string
  query: URLSearchParams
  headers: Record<string, string | string[] | undefined>
  body: Buffer
  json: unknown
}

export type StandIn = { url: string; server: Server; seen: SeenRequest[]; close(): Promise<void> }

function parsed(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString())
  } catch {
    return null
  }
}

export async function startStandIn(route: (app: express.Express) => void): Promise<StandIn> {
  const seen: SeenRequest[] = []
  const app = express()
  app.use(express.raw({ type: () => true, limit: '50mb' }), (request, _, next) => {
    const body = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0)
    request.body = parsed(body)
    seen.push({
      method: request.method,
      path: request.path,
      query: new URL(request.originalUrl, 'http://stand-in.test').searchParams,
      headers: request.headers,
      body,
      json: request.body,
    })
    next()
  })
  route(app)

  const server: Server = createServer(app)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    server,
    seen,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
