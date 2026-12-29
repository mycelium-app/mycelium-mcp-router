import 'reflect-metadata'

import { createServer } from 'node:http'
import process from 'node:process'

import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'

import { AppModule } from './app.module.js'
import { setUp } from './app.setup.js'
import { type Config, ConfigError, loadConfig } from './config/config.js'

function readConfig(): Config | ConfigError {
  try {
    return loadConfig(process.env)
  } catch (error) {
    if (error instanceof ConfigError) {
      return error
    }

    throw error
  }
}

const config = readConfig()

if (config instanceof ConfigError) {
  console.error(`==== MCP ROUTER IS NOT READY ====\n${config.message}\n================================`)

  createServer((request, response) => {
    const alive = request.url === '/healthz'
    const message = 'The server configuration is not valid. See the server log.'

    response.writeHead(alive ? 200 : 503, { 'content-type': 'application/json' })
    response.end(JSON.stringify(alive ? { status: 'ok' } : { code: 'not_ready', message }))
  }).listen(Number(process.env['PORT']) || 3000)
} else {
  const app = await NestFactory.create<NestExpressApplication>(AppModule)

  setUp(app)
  app.enableShutdownHooks()
  await app.listen(config.port)
}
