import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { type WebSocket, WebSocketServer } from 'ws'

import { at, numberAt } from '../common/values.js'

export type FakeSocketServer = {
  url: string
  received: unknown[]
  opened: () => number
  connected: () => number
  send(event: unknown): void
  closeWith(code: number): void
  close(): Promise<void>
}

export async function startFakeSocketServer(
  onOpen: (socket: WebSocket) => void,
  onMessage: (socket: WebSocket, message: unknown) => void,
): Promise<FakeSocketServer> {
  const received: unknown[] = []
  const server: Server = createServer()
  const sockets = new WebSocketServer({ server })
  let opened = 0

  sockets.on('connection', (socket) => {
    opened += 1
    onOpen(socket)
    socket.on('message', (data) => {
      const message: unknown = JSON.parse(data.toString())

      received.push(message)
      onMessage(socket, message)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return {
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    opened: () => opened,
    connected: () => sockets.clients.size,
    send: (event) => sockets.clients.forEach((socket) => socket.send(JSON.stringify(event))),
    closeWith: (code) => sockets.clients.forEach((socket) => socket.close(code)),
    async close() {
      sockets.clients.forEach((socket) => socket.terminate())
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export type FakeGateway = FakeSocketServer & {
  behaviour: { heartbeatMs: number; answersHeartbeats: boolean; resumes: boolean; botName: string }
}

export async function startFakeGateway(botId: string): Promise<FakeGateway> {
  const behaviour = { heartbeatMs: 45_000, answersHeartbeats: true, resumes: true, botName: 'Mycelium bot' }
  const server = await startFakeSocketServer(
    (socket) => socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: behaviour.heartbeatMs } })),
    (socket, message) => {
      const send = (event: unknown) => socket.send(JSON.stringify(event))
      const kind = at(message, 'op')

      if (kind === 1 && behaviour.answersHeartbeats) {
        send({ op: 11 })
      } else if (kind === 2) {
        send({
          op: 0,
          t: 'READY',
          s: 1,
          d: {
            session_id: `gateway-session-${server.opened()}`,
            resume_gateway_url: server.url,
            user: { id: botId, username: 'mycelium-bot', global_name: behaviour.botName },
          },
        })
      } else if (kind === 6) {
        const sequence = numberAt(message, 'd', 'seq') ?? null

        send(behaviour.resumes ? { op: 0, t: 'RESUMED', s: sequence, d: {} } : { op: 9, d: false })
      }
    },
  )

  return Object.assign(server, { behaviour })
}
