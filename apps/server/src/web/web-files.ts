import { existsSync } from 'node:fs'
import { join } from 'node:path'

import express, { Router } from 'express'

const SERVER_PATHS = /^\/(api|mcp|healthz|readyz|\.well-known|oauth\/(register|revoke|token))(\/|$)/
const APP_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

export function webFiles(directory: string): Router {
  const router = Router()
  const index = join(directory, 'index.html')

  router.use('/assets', express.static(join(directory, 'assets'), { immutable: true, maxAge: '1y' }))
  router.get('/{*path}', (request, response, next) => {
    if (SERVER_PATHS.test(request.path) || !existsSync(index)) {
      next()

      return
    }

    response.set({
      'Content-Security-Policy': APP_POLICY,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    })
    express.static(directory, { index: false, cacheControl: false })(request, response, () =>
      response.set('Cache-Control', 'no-cache').sendFile(index, { root: '/' }),
    )
  })

  return router
}
