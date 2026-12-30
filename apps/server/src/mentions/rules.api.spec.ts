import { expect, it } from 'vitest'

import {
  addRule,
  connectDiscord,
  connectedRuntime,
  connectLive,
  DISCORD,
  startDiscord,
  startRouter,
} from '../testing/mentions.js'

const garden = { id: DISCORD.server, name: 'Garden club' }

async function start() {
  const fake = await startDiscord()
  const test = await startRouter()
  const account = await connectDiscord(test, fake)
  const appId = await connectedRuntime(test)
  const path = `/api/accounts/${account}/rules`
  const entry = { server: garden, channels: null, people: null, appId, groupId: 'group-work' }

  return { fake, test, account, appId, path, entry }
}

it('saves a rule, changes it and deletes it', async () => {
  const { test, appId, path, entry } = await start()
  const channels = [{ id: DISCORD.channel, name: 'planting' }]
  const people = [{ id: DISCORD.sam, name: 'Sam', username: 'sam' }]
  const { body: created } = await test.sam.post(path, { ...entry, channels, people }).expect(201)

  expect(created).toEqual({
    id: expect.any(String),
    server: garden,
    channels,
    people,
    app: { id: appId, name: 'Runtime on atlas, orion' },
    group: { id: 'group-work', name: 'Work' },
    problem: null,
  })

  const { body: changed } = await test.sam
    .put(`${path}/${created.id}`, { ...entry, server: null, people, groupId: 'group-seeds' })
    .expect(200)

  expect(changed).toEqual({
    ...created,
    server: null,
    channels: null,
    group: { id: 'group-seeds', name: 'Seeds' },
  })
  await test.sam.delete(`${path}/${created.id}`).expect(204)
  expect((await test.sam.get(path).expect(200)).body).toEqual([])
  await test.sam.delete(`${path}/${created.id}`).expect(404)
})

it('lets the first matching rule decide, in the order the person chose', async () => {
  const { fake, test, account, appId, path } = await start()
  const first = await addRule(test, account, { appId, groupId: 'group-work' })
  const second = await addRule(test, account, { appId, groupId: 'group-seeds' })
  const live = await connectLive(test)

  fake.say()
  expect((await live.received(1))[0]?.group).toBe('group-work')
  await test.sam.put(`${path}/order`, { ids: [second, first] }).expect(204)
  fake.say({ id: '1190000000000000302' })
  expect((await live.received(2))[1]?.group).toBe('group-seeds')
})

it('puts a new rule last, also after others were deleted', async () => {
  const { test, account, appId, path } = await start()
  const ids = [
    await addRule(test, account, { appId }),
    await addRule(test, account, { appId }),
    await addRule(test, account, { appId }),
  ]

  await test.sam.delete(`${path}/${ids[0]}`).expect(204)
  await test.sam.delete(`${path}/${ids[1]}`).expect(204)

  const last = await addRule(test, account, { appId })
  const { body } = await test.sam.get(path).expect(200)

  expect(body.map(({ id }: { id: string }) => id)).toEqual([ids[2], last])
})

it('refuses a group that the app does not have', async () => {
  const { test, path, entry } = await start()
  const { status, body } = await test.sam.post(path, { ...entry, groupId: 'group-old' })

  expect([status, body.code]).toEqual([400, 'group_missing'])
})

it('keeps the rules of one person from another', async () => {
  const { test, account, appId, path, entry } = await start()
  const rule = await addRule(test, account, { appId })
  const alex = await test.person('Alex')

  await alex.get(path).expect(404)
  await alex.post(path, entry).expect(404)
  await alex.put(`${path}/${rule}`, entry).expect(404)
  await alex.put(`${path}/order`, { ids: [rule] }).expect(404)
  await alex.delete(`${path}/${rule}`).expect(404)
})

it('refuses an app of somebody else', async () => {
  const { fake, test, entry } = await start()
  const alex = await test.person('Alex')
  const { body: account } = await alex
    .post('/api/accounts', {
      kind: 'discord',
      name: 'Other bot',
      address: fake.api.url,
      account: 'Alex',
      secret: 'invented-discord-token',
      settings: {},
    })
    .expect(201)
  const { status, body } = await alex.post(`/api/accounts/${account.id}/rules`, entry)

  expect([status, body.code]).toEqual([400, 'app_missing'])
})
