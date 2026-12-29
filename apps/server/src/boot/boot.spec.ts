import request from 'supertest'
import { afterEach, it } from 'vitest'

import { createTestApp, type TestApp } from '../testing/test-app.js'

let test: TestApp

afterEach(() => test.close())

it('is ready once the migrations have run', async () => {
  test = await createTestApp()

  await request(test.server).get('/readyz').expect(200, { status: 'ok' })
})

it('stays alive but not ready while migrations are pending', async () => {
  test = await createTestApp({ SKIP_MIGRATIONS: 'true' })

  await request(test.server).get('/healthz').expect(200)
  await request(test.server).get('/readyz').expect(503)
})
