import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'

import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'
import { type RawData, WebSocket, WebSocketServer } from 'ws'

import { BootService } from '../boot/boot.service.js'
import { Problem, unavailable } from '../common/problem.js'
import { textAt } from '../common/values.js'
import { ACCOUNTS_PURPOSE, CALL_HEADER, LIVE_MENTIONS_PATH, MOST_UNANSWERED } from '../constants.js'
import { bearerOf } from '../runtime/credentials.js'
import { RuntimeService } from '../runtime/runtime.service.js'
import { parsed } from '../services/http.js'
import { MentionsService } from './mentions.service.js'

export const LIVE = { pingMs: 30_000, lostMs: 75_000, closeMs: 1000 }

const MOST_ANSWER_BYTES = 4096
const STOPPING = 1001
const NOT_DESCRIBED = 1008
const FAILED = 1011

const REASONS: Record<number, string> = {
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  503: 'Service Unavailable',
}

type Connection = { socket: WebSocket; sent: Set<string>; waiting: Set<string>; heardAt: number }

function refuse(socket: Duplex, problem: Problem): void {
  const status = problem.getStatus()
  const body = JSON.stringify({ code: problem.code, message: problem.detail })

  socket.end(
    [
      `HTTP/1.1 ${status} ${REASONS[status] ?? 'Refused'}`,
      'Content-Type: application/json',
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Connection: close',
      '',
      body,
    ].join('\r\n'),
    () => socket.destroy(),
  )
}

@Injectable()
export class MentionsGateway implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Mentions')
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MOST_ANSWER_BYTES })
  private readonly connections: Connection[] = []
  private ping: NodeJS.Timeout | undefined
  private isStopping = false

  constructor(
    @Inject(HttpAdapterHost) private readonly host: HttpAdapterHost,
    @Inject(BootService) private readonly boot: BootService,
    @Inject(RuntimeService) private readonly runtime: RuntimeService,
    @Inject(MentionsService) private readonly mentions: MentionsService,
  ) {}

  onApplicationBootstrap(): void {
    const server = this.host.httpAdapter.getHttpServer() as Server

    server.on('upgrade', (request, socket, head) => {
      socket.on('error', () => socket.destroy())
      this.open(request, socket, head).catch((error: unknown) => {
        refuse(
          socket,
          error instanceof Problem
            ? error
            : unavailable('not_ready', 'The router is not ready. Try again shortly.'),
        )
      })
    })
    this.ping = setInterval(() => this.checkConnections(), LIVE.pingMs)
  }

  beforeApplicationShutdown(): void {
    this.isStopping = true
    clearInterval(this.ping)

    for (const { socket } of this.connections) {
      socket.close(STOPPING)
      setTimeout(() => socket.terminate(), LIVE.closeMs).unref()
    }
  }

  deliver(): void {
    this.sendWaiting().catch(() => this.logger.warn('The waiting mentions could not be read'))
  }

  private async open(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (request.url?.split('?')[0] !== LIVE_MENTIONS_PATH) {
      throw new Problem(404, 'not_found', 'This address does not exist.')
    }

    if (this.isStopping || !this.boot.status.ready) {
      throw unavailable('not_ready', 'The router is not ready. Try again shortly.')
    }

    this.runtime.authenticate(bearerOf(request.headers.authorization))
    await this.runtime.verify({
      purpose: ACCOUNTS_PURPOSE,
      tool: `GET ${request.url}`,
      args: {},
      signature: request.headers[CALL_HEADER]?.toString(),
    })

    if (this.isStopping) {
      throw unavailable('not_ready', 'The router is stopping. Try again shortly.')
    }

    if (!socket.destroyed) {
      this.sockets.handleUpgrade(request, socket, head, (opened) => this.add(opened))
    }
  }

  private add(socket: WebSocket): void {
    const connection: Connection = { socket, sent: new Set(), waiting: new Set(), heardAt: Date.now() }
    const heard = () => {
      connection.heardAt = Date.now()
    }

    this.connections.push(connection)
    socket.on('ping', heard)
    socket.on('pong', heard)
    socket.on('error', () => undefined)
    socket.on('message', (data) => {
      heard()
      this.receive(socket, data).catch(() => socket.close(FAILED))
    })
    socket.on('close', () => {
      this.connections.splice(this.connections.indexOf(connection), 1)
      this.deliver()
    })
    this.deliver()
  }

  private checkConnections(): void {
    for (const { socket, heardAt } of this.connections) {
      if (Date.now() - heardAt >= LIVE.lostMs) {
        socket.terminate()
      } else {
        socket.ping()
      }
    }

    this.deliver()
  }

  private async receive(socket: WebSocket, data: RawData): Promise<void> {
    const accepted = textAt(parsed(data.toString()), 'accepted')

    if (accepted === undefined) {
      socket.close(NOT_DESCRIBED)

      return
    }

    for (const { waiting } of this.connections) {
      waiting.delete(accepted)
    }

    await this.mentions.accept(accepted)
    this.deliver()
  }

  private newest(): Connection | undefined {
    return this.connections.findLast(({ socket }) => socket.readyState === WebSocket.OPEN)
  }

  private async sendWaiting(): Promise<void> {
    if (this.isStopping || !this.newest()) {
      return
    }

    const mentions = await this.mentions.listWaiting(2 * MOST_UNANSWERED)
    const connection = this.newest()

    if (!connection) {
      return
    }

    for (const { id, message } of mentions) {
      if (connection.waiting.size >= MOST_UNANSWERED) {
        return
      }

      if (!connection.sent.has(id)) {
        connection.sent.add(id)
        connection.waiting.add(id)
        connection.socket.send(message)
      }
    }
  }
}
