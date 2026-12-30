import { once } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createTestApp, ORIGIN, type TestApp, type TestPerson } from '@router/server/testing/test-app'
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core'

export const DESKTOP = { width: 1280, height: 800 }
export const PHONE = { width: 360, height: 780 }

const MOST_WAIT_MS = 4000
export { ORIGIN }

const LOCAL_HOSTS = '.test,127.0.0.1,localhost'

type Size = { width: number; height: number }

export type Router = {
  app: TestApp
  sam: TestPerson
  problems: string[]
  open(path: string, viewport?: Size): Promise<Page>
  visit(address: string, viewport?: Size): Promise<Page>
  close(): Promise<void>
}

function browserPath(): string {
  const cache = process.env['PLAYWRIGHT_BROWSERS_PATH'] ?? join(homedir(), '.cache/ms-playwright')
  const found = existsSync(cache)
    ? readdirSync(cache)
        .filter((name) => name.startsWith('chromium_headless_shell-'))
        .toSorted()
        .map((name) => join(cache, name, 'chrome-headless-shell-linux64/chrome-headless-shell'))
        .findLast((path) => existsSync(path))
    : undefined
  const path = process.env['BROWSER_PATH'] ?? found

  if (!path) {
    throw new Error('Set BROWSER_PATH to a Chromium, or run "pnpm exec playwright-core install chromium".')
  }

  return path
}

export async function openRouter(env: Record<string, string> = {}): Promise<Router> {
  const app = await createTestApp({ WEB_DIR: fileURLToPath(new URL('../dist', import.meta.url)), ...env })
  const { sam } = app
  app.server.listen(0, '127.0.0.1')
  await once(app.server, 'listening')

  const { port } = app.server.address() as AddressInfo
  const browser: Browser = await chromium.launch({
    executablePath: browserPath(),
    env: { ...process.env, no_proxy: LOCAL_HOSTS, NO_PROXY: LOCAL_HOSTS },
    args: [
      `--host-resolver-rules=MAP *.test 127.0.0.1:${port}`,
      `--unsafely-treat-insecure-origin-as-secure=${ORIGIN}`,
    ],
  })
  const contexts: BrowserContext[] = []
  const problems: string[] = []

  const visit = async (address: string, viewport: Size, cookie?: string): Promise<Page> => {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce', colorScheme: 'dark' })
    contexts.push(context)
    context.setDefaultTimeout(MOST_WAIT_MS)
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN })

    if (cookie) {
      const [name = '', value = ''] = cookie.split('=')
      await context.addCookies([{ name, value, url: ORIGIN }])
    }

    const page = await context.newPage()
    await page.clock.setFixedTime(app.clock.now())
    page.on('pageerror', (error) => problems.push(error.message))
    page.on('console', (message) => {
      if (message.type() === 'error') {
        problems.push(message.text())
      }
    })
    await page.goto(address)
    await page.getByRole('main').or(page.getByRole('complementary')).first().waitFor()

    return page
  }

  return {
    app,
    sam,
    problems,
    open: (path, viewport = DESKTOP) => visit(`${ORIGIN}${path}`, viewport, sam.cookie),
    visit: (address, viewport = DESKTOP) => visit(address, viewport),
    async close() {
      await Promise.all(contexts.map((context) => context.close()))
      await browser.close()
      await app.close()
    },
  }
}

export async function sidewaysOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const isClippedOnPurpose = (element: Element): boolean => {
      const parent = element.parentElement

      return (
        parent !== null &&
        parent !== document.body &&
        (getComputedStyle(parent).overflowX !== 'visible' || isClippedOnPurpose(parent))
      )
    }
    const past = [...document.querySelectorAll('body *')]
      .filter((element) => element.getBoundingClientRect().right > innerWidth + 1)
      .filter((element) => !isClippedOnPurpose(element))
      .map((element) => element.getBoundingClientRect().right - innerWidth)
    const scrollers = [...document.querySelectorAll('html, main, dialog, dialog > *')].map(
      (element) => element.scrollWidth - element.clientWidth,
    )

    return Math.round(Math.max(0, ...past, ...scrollers))
  })
}

export async function shortenedLabels(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button, button span, label, h1, h2, .label')]
      .filter((element) => element.checkVisibility() && element.scrollWidth > element.clientWidth + 1)
      .filter((element) => getComputedStyle(element).overflowX !== 'visible')
      .map((element) => element.textContent.trim()),
  )
}
