import type { NestExpressApplication } from '@nestjs/platform-express'
import { json } from 'express'

import { CONFIG, type Config } from './config/config.js'
import { MCP_PATH, MOST_JSON_BYTES, MOST_MCP_BYTES } from './constants.js'
import { webFiles } from './web/web-files.js'

export function setUp(app: NestExpressApplication): void {
  const config = app.get<Config>(CONFIG)

  app.disable('x-powered-by')
  app.use(webFiles(config.webDir))
  app.use(MCP_PATH, json({ limit: MOST_MCP_BYTES }))
  app.useBodyParser('urlencoded', { extended: false })
  app.useBodyParser('json', { limit: MOST_JSON_BYTES })
}
