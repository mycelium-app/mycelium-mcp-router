import type { Server } from 'node:http'

import type { LoggerService, LogLevel } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { AppModule } from '../app.module.js'
import { setUp } from '../app.setup.js'
import { BootService } from '../boot/boot.service.js'
import { CLOCK, type Clock } from '../common/clock.js'
import { CONFIG, loadConfig } from '../config/config.js'
import { CALL_HEADER } from '../constants.js'
import { DB, type Db } from '../db/database.js'
import type { Service } from '../services/service.js'
import { SERVICES, services } from '../services/services.js'
import { NETWORK, PUBLIC_KEY, signAccountsCall, TOKEN } from './signing.js'
import { createTestDatabase } from './test-database.js'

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

export type TestRuntime = {
  get(path: string): request.Test
  post(path: string, body?: object): request.Test
  patch(path: string, body?: object): request.Test
  delete(path: string): request.Test
}

export type TestApp = {
  app: NestExpressApplication
  server: Server
  db: Db
  clock: FixedClock
  runtime: TestRuntime
  clear(): Promise<void>
  close(): Promise<void>
}

export async function createTestApp(
  env: Record<string, string> = {},
  options: {
    services?: Service[]
    logger?: LoggerService | LogLevel[]
    database?: { url: string; drop(): Promise<void> }
  } = {},
): Promise<TestApp> {
  const database = options.database ?? (await createTestDatabase())
  const clock = new FixedClock()
  const config = loadConfig({
    DATABASE_URL: database.url,
    ORIGIN,
    SEALING_KEY: Buffer.alloc(32, 7).toString('base64'),
    RUNTIME_NETWORK: NETWORK,
    RUNTIME_PUBLIC_KEYS: JSON.stringify([PUBLIC_KEY]),
    RUNTIME_TOKEN: TOKEN,
    ...env,
  })
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CONFIG)
    .useValue(config)
    .overrideProvider(CLOCK)
    .useValue(clock)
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
  const send = (method: 'get' | 'post' | 'patch' | 'delete') => (path: string, body?: object) => {
    const tool = `${method.toUpperCase()} ${path}`
    const test = request(server)
      [method](path)
      .set('Authorization', `Bearer ${TOKEN}`)
      .set(CALL_HEADER, signAccountsCall({ tool, args: body ?? {}, now: clock.now() }))

    return body ? test.send(body) : test
  }

  return {
    app,
    server,
    db,
    clock,
    runtime: { get: send('get'), post: send('post'), patch: send('patch'), delete: send('delete') },
    async clear() {
      await db.deleteFrom('accounts').execute()
    },
    async close() {
      await app.close()

      if (!options.database) {
        await database.drop()
      }
    },
  }
}
