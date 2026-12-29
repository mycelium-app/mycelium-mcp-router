import type { NestExpressApplication } from '@nestjs/platform-express'
import { json } from 'express'

import { MCP_PATH, MOST_JSON_BYTES, MOST_MCP_BYTES } from './constants.js'

export function setUp(app: NestExpressApplication): void {
  app.disable('x-powered-by')
  app.use(MCP_PATH, json({ limit: MOST_MCP_BYTES }))
  app.useBodyParser('json', { limit: MOST_JSON_BYTES })
}
