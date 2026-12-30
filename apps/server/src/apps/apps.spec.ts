import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { AppsService } from './apps.service.js'
import { connectAgent, type TestAgent } from '../testing/agent.js'
import { garden, login as gardenLogin } from '../testing/garden.js'
import { createTestApp, type TestApp } from '../testing/test-app.js'

let test: TestApp
let agent: TestAgent

beforeAll(async () => {
  test = await createTestApp({}, { services: [garden] })
})
beforeEach(async () => {
  await test.clear()
  agent = await connectAgent(test)
})
afterEach(() => agent.close())
afterAll(() => test.close())

const apps = () => test.app.get(AppsService)
const listTools = (token: string) =>
  request(test.server)
    .post('/mcp')
    .set('Authorization', `Bearer ${token}`)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })

describe('the apps connected to the router', () => {
  it('lists the Runtime with its machines, and when it last called', async () => {
    const { body } = await test.sam.get('/api/apps').expect(200)

    expect(body).toMatchObject([
      {
        name: 'Runtime on atlas',
        network: 'harbour',
        machines: ['atlas'],
        groups: null,
        takesMentions: false,
        mentionRules: 0,
      },
    ])
    expect(body[0].lastUsedAt).toBe(test.clock.now().toISOString())
  })

  it('keeps the ID of an app that signs in again on the same network', async () => {
    const first = await test.sam.get('/api/apps').expect(200)

    await apps().signIn(test.sam.ownerId, {
      name: 'Mycelium Runtime',
      network: 'harbour',
      machines: ['atlas', 'orion'],
    })

    const second = await test.sam.get('/api/apps').expect(200)

    expect(second.body).toHaveLength(1)
    expect(second.body[0]).toMatchObject({
      id: first.body[0].id,
      name: 'Runtime on atlas, orion',
    })
  })

  it('names three machines of a Runtime and counts the others', async () => {
    await apps().signIn(test.sam.ownerId, {
      name: 'Mycelium Runtime',
      network: 'harbour',
      machines: ['atlas', 'orion', 'willow', 'oak', 'birch'],
    })

    const { body } = await test.sam.get('/api/apps').expect(200)

    expect(body[0].name).toBe('Runtime on atlas, orion, willow and 2 more')
  })

  it('ends a connection the moment its app is disconnected', async () => {
    const [app] = (await test.sam.get('/api/apps').expect(200)).body

    await listTools(agent.token).expect(200)
    await test.sam.delete(`/api/apps/${app.id}`).expect(204)

    await listTools(agent.token).expect(401, {
      code: 'connection_refused',
      message: 'This connection has ended. Connect the router again in the app.',
    })
    expect((await test.sam.get('/api/apps').expect(200)).body).toEqual([])
  })

  it('keeps the row of an app that has a network, so its mention rules survive', async () => {
    const [app] = (await test.sam.get('/api/apps').expect(200)).body

    await test.sam.delete(`/api/apps/${app.id}`).expect(204)

    const row = await test.db.selectFrom('apps').selectAll().where('id', '=', app.id).executeTakeFirst()

    expect(row?.disconnectedAt).toBeInstanceOf(Date)
    expect(await test.db.selectFrom('appTokens').selectAll().execute()).toEqual([])
  })

  it('never shows an app of another person, nor ends it', async () => {
    const robin = await test.person('Robin')
    const [app] = (await test.sam.get('/api/apps').expect(200)).body

    expect((await robin.get('/api/apps').expect(200)).body).toEqual([])
    await robin.delete(`/api/apps/${app.id}`).expect(404)
  })
})

describe('an account of another person', () => {
  const connect = async (
    person: { post(path: string, body?: object): request.Test },
    name = 'Home garden',
  ) => {
    const { body } = await person.post('/api/accounts', { ...gardenLogin, name }).expect(201)

    return body.id as string
  }

  it('cannot be listed, read, changed, deleted, or signed in', async () => {
    const robin = await test.person('Robin')
    const id = await connect(test.sam)
    const path = `/api/accounts/${id}`

    expect((await robin.get('/api/accounts').expect(200)).body).toEqual([])
    await robin.get(path).expect(404)
    await robin.patch(path, { name: 'Robin garden' }).expect(404)
    await robin.delete(path).expect(404)
    await robin.post(`${path}/sign-in`).expect(404)
    await robin.delete(`${path}/sign-in`).expect(404)
    await robin.get(`${path}/servers`).expect(404)
  })

  it('is never the second account of a tool that names another one', async () => {
    const robin = await test.person('Robin')
    const robinAgent = await connectAgent(test, robin)
    const samsGarden = await connect(test.sam)

    await connect(robin, 'Home garden')
    await connect(robin, 'Second garden')

    const refused = await robinAgent.call('home_garden__weed', { other_garden: samsGarden })

    expect(refused).toMatchObject({
      isError: true,
      text: 'Weeding another garden is not possible yet.',
    })
    await robinAgent.close()
  })

  it('may use the same account name', async () => {
    const robin = await test.person('Robin')

    await connect(test.sam)
    await connect(robin)

    expect((await robin.get('/api/accounts').expect(200)).body).toMatchObject([
      { name: 'Home garden', toolPrefix: 'home_garden' },
    ])
  })
})
