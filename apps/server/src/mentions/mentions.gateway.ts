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

import { bearerOf } from '../auth/credentials.js'
import { type AppSession, runtimeState } from '../apps/apps.schemas.js'
import { AppsService } from '../apps/apps.service.js'
import { BootService } from '../boot/boot.service.js'
import { forbidden, Problem, unavailable } from '../common/problem.js'
import { textAt } from '../common/values.js'
import { LIVE_RUNTIME_PATH, MOST_RUNTIME_MESSAGE_BYTES, MOST_UNANSWERED } from '../constants.js'
import { parsed } from '../services/http.js'
import { MentionsService } from './mentions.service.js'

export const LIVE = { pingMs: 30_000, lostMs: 75_000, closeMs: 1000 }

const STOPPING = 1001
const NOT_DESCRIBED = 1008
const FAILED = 1011
const SIGN_IN_ENDED = 4401

const REASONS: Record<number, string> = {
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  503: 'Service Unavailable',
}

type Connection = {
  session: AppSession
  socket: WebSocket
  sent: Set<string>
  waiting: Set<string>
  heardAt: number
  isDescribed: boolean
  received: Promise<void>
}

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
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MOST_RUNTIME_MESSAGE_BYTES })
  private readonly connections: Connection[] = []
  private ping: NodeJS.Timeout | undefined
  private isStopping = false

  constructor(
    @Inject(HttpAdapterHost) private readonly host: HttpAdapterHost,
    @Inject(BootService) private readonly boot: BootService,
    @Inject(AppsService) private readonly apps: AppsService,
    @Inject(MentionsService) private readonly mentions: MentionsService,
  ) {
    apps.ended.subscribe((appId) => this.end(appId))
  }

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
    if (request.url?.split('?')[0] !== LIVE_RUNTIME_PATH) {
      throw new Problem(404, 'not_found', 'This address does not exist.')
    }

    if (this.isStopping || !this.boot.status.ready) {
      throw unavailable('not_ready', 'The router is not ready. Try again shortly.')
    }

    const session = await this.apps.authenticate(bearerOf(request.headers.authorization) ?? '')

    if (session.network === null) {
      throw forbidden('mentions_unsupported', 'Only Mycelium Runtime can receive mentions.')
    }

    if (this.isStopping) {
      throw unavailable('not_ready', 'The router is stopping. Try again shortly.')
    }

    if (!socket.destroyed) {
      this.sockets.handleUpgrade(request, socket, head, (opened) => this.add(opened, session))
    }
  }

  private end(appId: string): void {
    for (const { session, socket } of this.connections) {
      if (session.appId === appId) {
        socket.close(SIGN_IN_ENDED)
        setTimeout(() => socket.terminate(), LIVE.closeMs).unref()
      }
    }

    this.mentions
      .keepOnly(appId, [])
      .catch(() => this.logger.warn('The mentions of a disconnected app were not deleted'))
  }

  private add(socket: WebSocket, session: AppSession): void {
    const connection: Connection = {
      session,
      socket,
      sent: new Set(),
      waiting: new Set(),
      heardAt: Date.now(),
      isDescribed: false,
      received: Promise.resolve(),
    }
    const heard = () => {
      connection.heardAt = Date.now()
    }

    this.connections.push(connection)
    socket.on('ping', heard)
    socket.on('pong', heard)
    socket.on('error', () => undefined)
    socket.on('message', (data) => {
      heard()
      connection.received = connection.received
        .then(() => this.receive(connection, data))
        .catch(() => socket.close(FAILED))
    })
    socket.on('close', () => {
      this.connections.splice(this.connections.indexOf(connection), 1)
      this.deliver()
    })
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

  private async receive(connection: Connection, data: RawData): Promise<void> {
    const { session, socket } = connection

    if (socket.readyState !== WebSocket.OPEN) {
      return
    }

    const message = parsed(data.toString())
    const accepted = textAt(message, 'accepted')
    const state = runtimeState.safeParse(message)

    if (accepted !== undefined) {
      for (const each of this.connections) {
        if (each.session.ownerId === session.ownerId) {
          each.waiting.delete(accepted)
        }
      }

      await this.mentions.accept(session.ownerId, accepted)
    } else if (state.success && state.data.runtime.network === session.network) {
      const { runtime } = state.data

      await this.apps.describe(session.appId, runtime)
      await this.mentions.keepOnly(session.appId, runtime.mentions ? runtime.groups.map(({ id }) => id) : [])
      connection.isDescribed = true
    } else {
      socket.close(NOT_DESCRIBED)

      return
    }

    this.deliver()
  }

  private newest(appId: string): Connection | undefined {
    return this.connections.findLast(
      ({ session, socket, isDescribed }) =>
        session.appId === appId && isDescribed && socket.readyState === WebSocket.OPEN,
    )
  }

  private async sendWaiting(): Promise<void> {
    const appIds = new Set(this.connections.map(({ session }) => session.appId))

    await Promise.all([...appIds].map((appId) => this.sendWaitingTo(appId)))
  }

  private async sendWaitingTo(appId: string): Promise<void> {
    if (this.isStopping || !this.newest(appId)) {
      return
    }

    const mentions = await this.mentions.listWaiting(appId, 2 * MOST_UNANSWERED)
    const connection = this.newest(appId)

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
