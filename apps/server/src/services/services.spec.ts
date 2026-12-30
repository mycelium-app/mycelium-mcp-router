import { readFileSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestApp, type TestApp } from '../testing/test-app.js'
import type { Field } from './form.js'
import { services } from './services.js'

const BESIDE_SETTINGS = ['name', 'address', 'account', 'secret', 'tokenExpiresAt']
const MOST_ICON_CHARACTERS = 4096
const documented = JSON.parse(
  readFileSync(new URL('../../../../docs/services.json', import.meta.url), 'utf8'),
)

let test: TestApp

beforeAll(async () => {
  test = await createTestApp()
})
afterAll(() => test.close())

function entered({ key, kind, default: first }: Field): [string, unknown] {
  const text = first ?? (key === 'from' ? 'sam@example.com' : 'atlas.example.com')

  return [key, kind === 'port' ? Number(text) : text]
}

it('answers with the documented description of every service', async () => {
  const { body } = await test.sam.get('/api/accounts/services').expect(200)

  expect(body).toEqual(documented)
})

describe.each(services)(
  '$title',
  ({ icon, rows, readSettings, secretSettings, secretPrompt, accountPrompt }) => {
    const fields = rows.flat()

    it('has an icon made only of path data', () => {
      expect(icon.length).toBeGreaterThan(0)
      expect(icon.join('').length).toBeLessThanOrEqual(MOST_ICON_CHARACTERS)

      for (const path of icon) {
        expect(path).toMatch(/^[Mm][MmLlHhVvCcSsQqTtAaZz0-9 ,.-]+$/)
      }
    })

    it('accepts its settings as the form fills them, and loses none', () => {
      const settings = Object.fromEntries(
        fields.filter(({ key }) => !BESIDE_SETTINGS.includes(key)).map(entered),
      )

      expect(readSettings(settings)).toEqual(settings)
    })

    it('asks for every login it needs in a field that hides it', () => {
      const hidden = fields.filter(({ kind }) => kind === 'secret').map(({ key }) => key)

      expect(hidden).toEqual(expect.arrayContaining(['secret', ...secretSettings]))
      expect(secretPrompt).not.toBe('')
      expect(fields.some(({ key }) => key === 'account')).toBe(accountPrompt !== undefined)
    })
  },
)
