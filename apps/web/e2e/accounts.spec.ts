import { startStandIn } from '@router/server/testing/stand-in'
import { connectAgent } from '@router/server/testing/agent'
import type { Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { DESKTOP, openRouter, ORIGIN, PHONE, type Router, shortenedLabels, sidewaysOverflow } from './harness'

const TOKEN = 'invented-paperless-token'

let router: Router
let accepted = TOKEN
let papers: Awaited<ReturnType<typeof startStandIn>>

beforeAll(async () => {
  router = await openRouter()
  papers = await startStandIn((app) => {
    app.get('/api/documents/', (request, response) => {
      const isKnown = request.headers.authorization === `Token ${accepted}`

      response.status(isKnown ? 200 : 401).json({ count: 0, results: [] })
    })
  })
})
beforeEach(async () => {
  accepted = TOKEN
  await router.app.clear()
})
afterEach(() =>
  expect(router.problems.splice(0).filter((text) => !/status of 40[01]/.test(text))).toEqual([]),
)
afterAll(async () => {
  await router.close()
  await papers.close()
})

async function addPapers(name: string, change: object = {}): Promise<string> {
  const { body } = await router.sam
    .post('/api/accounts', {
      kind: 'paperless',
      name,
      address: papers.url,
      secret: TOKEN,
      settings: {},
      ...change,
    })
    .expect(201)

  return body.id
}

async function fits(page: Page): Promise<void> {
  expect(await sidewaysOverflow(page)).toBe(0)
  expect(await shortenedLabels(page)).toEqual([])
}

it('signs a person in and out', async () => {
  const page = await router.visit(ORIGIN)

  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('heading', { name: 'Accounts' }).waitFor()
  await page.getByRole('banner').getByRole('button').click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await page.getByRole('heading', { name: 'Sign in to MCP router' }).waitFor()
})

it('gives the address for Mycelium Runtime while no app is connected', async () => {
  const page = await router.open('/')

  await page.getByText('No accounts yet').waitFor()
  await page.getByText('Add this address as an MCP server in Mycelium Runtime').waitFor()
  await page.getByText(`${ORIGIN}/mcp`).waitFor()
  await page.getByRole('button', { name: 'Copy address' }).waitFor()
})

describe.each([
  ['wide', DESKTOP],
  ['narrow', PHONE],
])('on a %s screen', (_, size) => {
  it('adds an account after a refused login', async () => {
    const page = await router.open('/', size)

    await page.getByRole('button', { name: 'Add an account' }).click()
    await page.getByRole('button', { name: 'Paperless' }).click()

    const dialog = page.getByRole('dialog')

    await dialog.getByLabel('Name').fill('House papers')
    await dialog.getByLabel('Server address').fill(papers.url)
    await dialog.getByLabel('API token').fill('wrong-token')
    await dialog.getByRole('button', { name: 'Check and add' }).click()
    await dialog.getByRole('alert').waitFor()
    await fits(page)
    await dialog.getByLabel('API token').fill(TOKEN)
    await dialog.getByRole('button', { name: 'Check and add' }).click()
    await dialog.waitFor({ state: 'detached' })
    await page.getByText('House papers').first().waitFor()
    await fits(page)
    expect(await page.content()).not.toContain(TOKEN)
  })

  it('shows every form without cut-off labels', async () => {
    const page = await router.open('/', size)
    const { body } = await router.sam.get('/api/accounts/services').expect(200)

    expect(body.services).toHaveLength(10)

    for (const { title } of body.services) {
      await page.getByRole('button', { name: 'Add an account' }).click()
      await page.getByRole('dialog').getByRole('button', { name: title, exact: true }).click()
      await page.getByRole('heading', { name: `Connect ${title}` }).waitFor()
      await fits(page)
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'detached' })
    }
  })

  it('asks for a new token once the service refuses the one it has', async () => {
    const id = await addPapers('House papers')
    const agent = await connectAgent(router.app)

    accepted = 'invented-paperless-token-2'
    await agent.call('house_papers__search_documents', { query: 'boiler' })
    await agent.close()

    const page = await router.open('/', size)

    await page.getByText('Login refused').waitFor()
    await fits(page)
    await page.getByRole('link', { name: /House papers/ }).click()
    await page.getByRole('alert').waitFor()
    await fits(page)
    await page.getByRole('button', { name: 'Replace token' }).click()
    await page.getByRole('dialog').getByLabel('API token').fill(accepted)
    await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click()
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await page.getByText('Connected', { exact: true }).waitFor()
    expect(new URL(page.url()).pathname).toBe(`/accounts/${id}`)
  })

  it('warns about a token that expires soon', async () => {
    const id = await addPapers('House papers', { tokenExpiresAt: '2027-01-07T00:00:00.000Z' })
    const page = await router.open('/', size)

    await page.getByText('Token expires 7 Jan 2027 UTC').waitFor()
    await page.getByRole('link', { name: /House papers/ }).click()
    await page.getByRole('button', { name: 'Replace token' }).waitFor()
    expect(new URL(page.url()).pathname).toBe(`/accounts/${id}`)
    await fits(page)
  })
})

it('starts each edit from the account it is for', async () => {
  const first = await addPapers('House papers')

  await addPapers('Studio papers')

  const page = await router.open(`/accounts/${first}`)
  const edit = async (name: string) => {
    await page.getByRole('button', { name: `More for ${name}` }).click()
    await page.getByRole('menuitem', { name: 'Edit' }).click()
  }

  await edit('House papers')
  await page.getByLabel('Name').fill('Something else')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('link', { name: 'Accounts' }).click()
  await page.getByRole('link', { name: /Studio papers/ }).click()
  await edit('Studio papers')
  expect(await page.getByLabel('Name').inputValue()).toBe('Studio papers')
  expect(await page.getByLabel('Server address').inputValue()).toContain(papers.url)
})

it('turns an account off and removes it', async () => {
  const id = await addPapers('House papers')
  const page = await router.open(`/accounts/${id}`)

  await page.getByRole('button', { name: 'More for House papers' }).click()
  await page.getByRole('menuitem', { name: 'Turn off' }).click()
  await expect
    .poll(async () => (await router.sam.get(`/api/accounts/${id}`).expect(200)).body.enabled)
    .toBe(false)
  await page.getByRole('button', { name: 'More for House papers' }).click()
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await page.getByText('No accounts yet').waitFor()
  await expect.poll(async () => (await router.sam.get('/api/accounts').expect(200)).body).toEqual([])
})

it('brings an account back when the router refuses to remove it', async () => {
  const id = await addPapers('House papers')
  const page = await router.open(`/accounts/${id}`)

  await page.route(`**/api/accounts/${id}`, (route) =>
    route.request().method() === 'DELETE' ? route.fulfill({ status: 401, json: {} }) : route.fallback(),
  )
  await page.getByRole('button', { name: 'More for House papers' }).click()
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await page.getByRole('button', { name: 'Try again' }).waitFor()
})
