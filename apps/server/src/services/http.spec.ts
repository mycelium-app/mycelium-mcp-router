import { afterEach, expect, it } from 'vitest'

import { startStandIn, type StandIn } from '../testing/stand-in.js'
import { isRefusedAddress, send, Unreachable } from './http.js'

let standIn: StandIn | undefined

afterEach(() => standIn?.close())

it.each(['169.254.169.254', '0.0.0.0', 'fe80::1', 'fd00:ec2::254', '::ffff:169.254.169.254'])(
  'refuses the link-local or metadata address %s',
  async (address) => {
    const host = address.includes(':') ? `[${address}]` : address

    expect(isRefusedAddress(address)).toBe(true)
    await expect(send({ url: `http://${host}/` })).rejects.toThrow(Unreachable)
  },
)

it.each(['192.0.2.10', '127.0.0.1', '10.1.2.3', '2001:db8::1'])('allows %s', (address) => {
  expect(isRefusedAddress(address)).toBe(false)
})

it('does not follow a redirect, so a login never reaches another server', async () => {
  standIn = await startStandIn((app) => {
    app.get('/', (_, response) => response.redirect('/elsewhere'))
  })

  const reply = await send({ url: `${standIn.url}/`, headers: { authorization: 'Bearer invented' } })

  expect(reply.status).toBe(302)
  expect(standIn.seen.map((request) => request.path)).toEqual(['/'])
})
