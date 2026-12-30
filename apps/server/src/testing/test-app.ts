import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import type { LoggerService, LogLevel } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { WebSocket } from 'ws'

import { AppModule } from '../app.module.js'
import { setUp } from '../app.setup.js'
import type { Person } from '../auth/actor.js'
import { AuthService } from '../auth/auth.service.js'
import { PeopleRepository } from '../auth/people.repository.js'
import { BootService } from '../boot/boot.service.js'
import { CLOCK, type Clock, systemClock } from '../common/clock.js'
import { CONFIG, loadConfig } from '../config/config.js'
import { SESSION_COOKIE } from '../constants.js'
import { DB, type Db } from '../db/database.js'
import type { Service } from '../services/service.js'
import { SERVICES, services } from '../services/services.js'
import { createTestDatabase } from './test-database.js'
import { CLIENT_SECRET, TestIssuer } from './test-issuer.js'

export const ORIGIN = 'http://router.test'

export class FixedClock implements Clock {
  private current = new Date('2027-01-04T12:00:00Z')

  now(): Date {
    return this.current
  }

  advance(seconds: number): void {
    this.current = new Date(this.current.getTime() + seconds * 1000)
  }
}

export type TestPerson = Person & {
  cookie: string
  get(path: string): request.Test
  post(path: string, body?: object): request.Test
  put(path: string, body?: object): request.Test
  patch(path: string, body?: object): request.Test
  delete(path: string): request.Test
  socket(path: string): Promise<WebSocket>
}

export type TestApp = {
  app: NestExpressApplication
  server: Server
  db: Db
  clock: FixedClock
  issuer: TestIssuer
  sam: TestPerson
  openSocket(path: string, headers: Record<string, string>): Promise<WebSocket>
  person(name: string): Promise<TestPerson>
  clear(): Promise<void>
  close(): Promise<void>
}

export async function createTestApp(
  env: Record<string, string> = {},
  options: {
    services?: Service[]
    logger?: LoggerService | LogLevel[]
    database?: { url: string; drop(): Promise<void> }
    hasRealClock?: boolean
  } = {},
): Promise<TestApp> {
  const database = options.database ?? (await createTestDatabase())
  const issuer = await TestIssuer.start()
  const clock = new FixedClock()
  const config = loadConfig({
    DATABASE_URL: database.url,
    ORIGIN,
    SEALING_KEY: Buffer.alloc(32, 7).toString('base64'),
    SESSION_SECRET: 'an-invented-secret-for-tests-only-0000',
    OIDC_ISSUER: issuer.url,
    OIDC_CLIENT_ID: 'router',
    OIDC_CLIENT_SECRET: CLIENT_SECRET,
    ...env,
  })
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CONFIG)
    .useValue(config)
    .overrideProvider(CLOCK)
    .useValue(options.hasRealClock ? systemClock : clock)
    .overrideProvider(SERVICES)
    .useValue(options.services ?? services)
    .compile()
  const app = module.createNestApplication<NestExpressApplication>({
    logger: options.logger ?? ['error', 'fatal'],
  })
  setUp(app)
  await app.init()
  await app.get(BootService).settled()

  const server = app.getHttpServer() as Server
  const db = app.get<Db>(DB)
  const openSocket = async (path: string, headers: Record<string, string>) => {
    if (!server.listening) {
      server.listen(0)
      await once(server, 'listening')
    }

    const { port } = server.address() as AddressInfo

    return new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers })
  }
  const person = async (name: string): Promise<TestPerson> => {
    const { ready } = app.get(BootService).status
    const ownerId = ready
      ? await app.get(PeopleRepository).save({ issuer: issuer.url, subject: name, name })
      : randomUUID()
    const session = ready ? await app.get(AuthService).createSession(ownerId) : ''
    const cookie = `${SESSION_COOKIE}=${session}`
    const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete') => (path: string, body?: object) => {
      const test = request(server)[method](path).set('Cookie', cookie).set('Origin', config.origin)

      return body ? test.send(body) : test
    }

    return {
      ownerId,
      name,
      cookie,
      get: send('get'),
      post: send('post'),
      put: send('put'),
      patch: send('patch'),
      delete: send('delete'),
      socket: (path) => openSocket(path, { cookie, origin: ORIGIN }),
    }
  }

  return {
    app,
    server,
    db,
    clock,
    issuer,
    sam: await person('Sam'),
    openSocket,
    person,
    async clear() {
      await db.deleteFrom('accounts').execute()
      await db.deleteFrom('apps').execute()
    },
    async close() {
      await app.close()
      await issuer.close()

      if (!options.database) {
        await database.drop()
      }
    },
  }
}
