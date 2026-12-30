import { createHash } from 'node:crypto'

import {
  addRule,
  closeAfterTest,
  connectDiscord,
  connectedRuntime,
  connectLive,
  DISCORD,
  type FakeDiscord,
  RUNTIME,
  startDiscord,
} from '@router/server/testing/mentions'
import type { Page } from 'playwright-core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DESKTOP, openRouter, ORIGIN, PHONE, type Router, shortenedLabels, sidewaysOverflow } from './harness'

const VERIFIER = 'an-invented-verifier-of-at-least-43-characters-long'
const REDIRECT = 'http://127.0.0.1:4790/callback'

let router: Router
let fake: FakeDiscord
let account: string
let appId: string

beforeEach(async () => {
  router = closeAfterTest(await openRouter())
  fake = await startDiscord()
  fake.answers.set(`/guilds/${DISCORD.server}/channels`, [
    { id: DISCORD.channel, name: 'planting', type: 0, position: 1 },
    { id: '1190000000000000102', name: 'ideas', type: 0, position: 2 },
  ])
  fake.answers.set(`/guilds/${DISCORD.server}/members/search`, [
    { user: { id: DISCORD.sam, username: 'sam', global_name: 'Sam' } },
    { user: { id: DISCORD.alex, username: 'alex_reed', global_name: 'Alex' } },
  ])
  account = await connectDiscord(router.app, fake)
  appId = await connectedRuntime(router.app)
})
afterEach(() => expect(router.problems).toEqual([]))

async function fits(page: Page): Promise<void> {
  expect(await sidewaysOverflow(page)).toBe(0)
  expect(await shortenedLabels(page)).toEqual([])
}

const groupsOf = (page: Page) =>
  page
    .getByRole('list')
    .last()
    .getByRole('listitem')
    .evaluateAll((rows) => rows.map((row) => /Work|Seeds/.exec(row.textContent)?.[0]))

describe.each([
  ['wide', DESKTOP],
  ['narrow', PHONE],
])('on a %s screen', (_, size) => {
  it('adds a mention rule', async () => {
    const page = await router.open(`/accounts/${account}`, size)

    await page.getByText('No rules yet').waitFor()
    await page.getByRole('button', { name: 'Add a rule' }).click()

    const dialog = page.getByRole('dialog')

    await dialog.getByRole('button', { name: 'Add rule' }).click()
    await dialog.getByText('Choose where the mentions come from.').waitFor()
    await dialog.getByRole('button', { name: /^Where/ }).click()
    await page.getByRole('option', { name: 'Garden club' }).click()
    await dialog.getByRole('button', { name: /^Channels/ }).click()
    await page.getByRole('option', { name: '#planting' }).click()
    await page.keyboard.press('Escape')
    await dialog.getByRole('button', { name: /^People/ }).click()
    await page.getByText('Type a name').waitFor()
    await page.getByRole('textbox', { name: 'Search people' }).fill('al')
    await page.getByRole('option', { name: 'Alex' }).click()
    await page.keyboard.press('Escape')
    await dialog.getByRole('button', { name: /^Starts a chat in/ }).click()
    await page.getByRole('option').last().click()
    await fits(page)
    await dialog.getByRole('button', { name: 'Add rule' }).click()
    await dialog.waitFor({ state: 'detached' })

    const row = page.getByRole('listitem', { name: 'Rule 1' })

    for (const text of ['Garden club', '#planting', 'Alex', 'Seeds', 'Runtime on atlas, orion']) {
      await row.getByText(text).first().waitFor()
    }

    await fits(page)
  })

  it('names the app, its machines and how many rules stop, and disconnects it', async () => {
    await addRule(router.app, account, { appId })

    const live = await connectLive(router.app)
    const page = await router.open('/', size)

    await page.getByText('Runtime on atlas, orion', { exact: true }).waitFor()
    await fits(page)
    await page.getByRole('button', { name: 'More for Runtime on atlas, orion' }).click()
    await page.getByRole('menuitem', { name: 'Disconnect' }).click()
    await page.getByText('1 mention rule stops').waitFor()
    await page.getByRole('button', { name: 'Disconnect' }).click()
    await page.getByText('Add this address as an MCP server in Mycelium Runtime').waitFor()
    expect(await live.closed).toBe(4401)
  })
})

it('changes the order by dragging, with the arrow keys and from the menu', async () => {
  await addRule(router.app, account, { appId, groupId: 'group-work' })
  await addRule(router.app, account, { appId, groupId: 'group-seeds' })

  const page = await router.open(`/accounts/${account}`)
  const saved = async () => {
    const { body } = await router.sam.get(`/api/accounts/${account}/rules`).expect(200)

    return body.map(({ group }: { group: { name: string } }) => group.name)
  }
  const becomes = async (order: string[]) => {
    await expect.poll(() => groupsOf(page)).toEqual(order)
    await expect.poll(saved).toEqual(order)
  }

  await becomes(['Work', 'Seeds'])
  await page.getByRole('button', { name: 'Move rule 2' }).press('ArrowUp')
  await becomes(['Seeds', 'Work'])
  await page.getByRole('button', { name: 'More for rule 1' }).click()
  await page.getByRole('menuitem', { name: 'Move down' }).click()
  await becomes(['Work', 'Seeds'])

  const grip = await page.getByRole('button', { name: 'Move rule 2' }).boundingBox()
  const first = await page.getByRole('listitem', { name: 'Rule 1' }).boundingBox()

  await page.mouse.move((grip?.x ?? 0) + 10, (grip?.y ?? 0) + 10)
  await page.mouse.down()
  await page.mouse.move((grip?.x ?? 0) + 10, (first?.y ?? 0) + 2, { steps: 4 })
  await page.mouse.up()
  await becomes(['Seeds', 'Work'])
})

it('says at a rule why it starts nothing', async () => {
  await addRule(router.app, account, { appId, groupId: 'group-seeds' })

  const live = await connectLive(router.app)

  live.describe({ groups: RUNTIME.groups.slice(0, 1) })

  const page = await router.open(`/accounts/${account}`)
  const shows = async (text: string) =>
    expect
      .poll(async () => {
        await page.reload()
        await page.getByRole('listitem', { name: 'Rule 1' }).waitFor()

        return page.getByText(text).count()
      })
      .toBe(1)

  await shows('Starts nothing: this group was deleted')
  live.describe({ mentions: false })
  await shows('Starts nothing: mentions are off in this Runtime')
})

it('starts each rule from its own values', async () => {
  await addRule(router.app, account, {
    appId,
    people: [{ id: DISCORD.alex, name: 'Alex', username: 'alex_reed' }],
  })
  await addRule(router.app, account, { appId, server: null, groupId: 'group-seeds' })

  const page = await router.open(`/accounts/${account}`)
  const edit = async (number: number) => {
    await page.getByRole('button', { name: `More for rule ${number}` }).click()
    await page.getByRole('menuitem', { name: 'Edit' }).click()
  }

  await edit(1)
  await page.getByRole('button', { name: 'Anyone' }).click()
  await page.getByText('Everyone in these channels can start chats').waitFor()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await edit(2)

  const dialog = page.getByRole('dialog')

  await dialog.getByRole('button', { name: 'Where: Direct messages' }).waitFor()
  await dialog.getByRole('button', { name: 'Starts a chat in: Seeds' }).waitFor()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await edit(1)
  await dialog.getByRole('button', { name: 'Where: Garden club' }).waitFor()
  await dialog.getByRole('button', { name: 'Remove Alex' }).waitFor()
})

it.each([
  ['Allow', /&state=s-1&code=.+/],
  ['Cancel', /error=access_denied/],
])('answers the app after %s', async (button, answer) => {
  const { body } = await router.sam
    .post('/oauth/register', { client_name: 'Mycelium Runtime', redirect_uris: [REDIRECT] })
    .expect(201)
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: body.client_id,
    redirect_uri: REDIRECT,
    code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
    code_challenge_method: 'S256',
    state: 's-1',
    network: 'another-network',
    machines: '["willow"]',
  })
  const page = await router.open(`/oauth/authorize?${query}`, PHONE)
  let returned = ''

  await page.route(`${REDIRECT}*`, (route) => {
    returned = new URL(route.request().url()).search

    return route.fulfill({ body: 'Done' })
  })
  await page.getByRole('heading', { name: 'Allow Mycelium Runtime?' }).waitFor()
  await page.getByText('willow').waitFor()
  await fits(page)
  await page.getByRole('button', { name: button }).click()
  await expect.poll(() => returned).toMatch(answer)
})

it('comes back to the request of the app after signing in', async () => {
  const page = await router.visit(`${ORIGIN}/oauth/authorize?client_id=unknown`)

  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('heading', { name: 'This app cannot connect' }).waitFor()
  expect(new URL(page.url()).pathname).toBe('/oauth/authorize')
  router.problems.splice(0)
})
