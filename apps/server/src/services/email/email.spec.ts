import { randomUUID } from 'node:crypto'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectAgent, type TestAgent } from '../../testing/agent.js'
import {
  PASSWORD,
  USERNAME,
  firstMessage,
  startFakeMail,
  type FakeMailServer,
} from '../../testing/fake-mail.js'
import { createTestApp, type TestApp } from '../../testing/test-app.js'
import { email } from './email.js'
import { LIMITS } from './settings.js'

const IMAP_LOGIN_REFUSED =
  'The IMAP server did not accept this username and password. Check them, and use an app password if your provider needs one, then try again.'

type Summary = { id: string; from: string; subject: string; date: string }

let test: TestApp
let fake: FakeMailServer
let agent: TestAgent

function mailSettings(server: FakeMailServer, overrides: Record<string, unknown> = {}) {
  return {
    imap_host: '127.0.0.1',
    imap_port: server.imapPort,
    imap_tls: 'tls',
    smtp_host: '127.0.0.1',
    smtp_port: server.smtpPort,
    smtp_tls: 'tls',
    ...overrides,
  }
}

function addAccount(
  name: string,
  server: FakeMailServer,
  overrides: Record<string, unknown> = {},
  secret = PASSWORD,
) {
  return test.runtime.post('/api/accounts', {
    kind: 'email',
    name,
    address: '',
    account: USERNAME,
    secret,
    settings: mailSettings(server, overrides),
  })
}

async function addArchive(): Promise<{ id: string; server: FakeMailServer }> {
  const server = await startFakeMail()
  const created = await addAccount('Archive', server).expect(201)

  return { id: created.body.id as string, server }
}

beforeAll(async () => {
  test = await createTestApp({}, { services: [email] })
})

beforeEach(async () => {
  await test.clear()
  fake = await startFakeMail()
  agent = await connectAgent(test)
  await addAccount('Mail', fake).expect(201)
})

const callMs = LIMITS.callMs

afterEach(async () => {
  LIMITS.callMs = callMs
  await agent.close()
  await fake.close()
})

afterAll(() => test.close())

describe('email', () => {
  it('offers its eight tools under the account name', async () => {
    const { tools } = await agent.client.listTools()
    const names = tools.map((tool) => tool.name)

    expect(names).toEqual([
      'mail__list_accounts',
      'mail__list_folders',
      'mail__list_messages',
      'mail__read_message',
      'mail__search_messages',
      'mail__delete_message',
      'mail__move_message',
      'mail__send_message',
    ])

    for (const name of ['mail__send_message', 'mail__delete_message', 'mail__move_message']) {
      expect(tools.find((tool) => tool.name === name)?.description).not.toContain(
        "needs the person's approval",
      )
    }
  })

  it('verifies against IMAP and SMTP, refuses bad settings and logins on their fields, and never returns the password', async () => {
    const listed = await test.runtime.get('/api/accounts').expect(200)

    expect(listed.text).not.toContain(PASSWORD)
    expect(listed.body.find((row: { kind: string }) => row.kind === 'email').settings.imap_port).toBe(
      fake.imapPort,
    )

    const wrong = await addAccount('Other', fake, {}, 'invented-wrong-password').expect(400)

    expect(wrong.body).toMatchObject({
      code: 'service_refused',
      errors: [{ field: 'secret', message: IMAP_LOGIN_REFUSED }],
    })
    expect(wrong.text).not.toContain('invented-wrong-password')

    const noServer = await test.runtime
      .post('/api/accounts', {
        kind: 'email',
        name: 'Other',
        address: '',
        account: USERNAME,
        secret: PASSWORD,
        settings: { smtp_host: 'smtp.example.com' },
      })
      .expect(400)

    expect(noServer.body).toMatchObject({
      code: 'settings_invalid',
      errors: [{ field: 'imap_host', message: 'Enter the IMAP server, for example imap.example.com.' }],
    })

    const badPort = await addAccount('Other', fake, {
      imap_host: 'a',
      smtp_host: 'b',
      imap_port: 70000,
    }).expect(400)

    expect(badPort.body).toMatchObject({
      code: 'settings_invalid',
      errors: [{ field: 'imap_port', message: 'Enter imap port as a number from 1 to 65535.' }],
    })

    const imapNone = await addAccount('Other', fake, { imap_tls: 'none' }).expect(400)

    expect(imapNone.body).toMatchObject({
      code: 'settings_invalid',
      errors: [
        {
          field: 'imap_tls',
          message: 'Choose TLS or STARTTLS for IMAP. Mycelium does not send your password unencrypted.',
        },
      ],
    })

    const smtpNone = await addAccount('Other', fake, { smtp_tls: 'none' }).expect(400)

    expect(smtpNone.body.errors[0]).toMatchObject({
      field: 'smtp_tls',
      message: 'Choose TLS or STARTTLS for SMTP. Mycelium does not send your password unencrypted.',
    })

    const unreachableImap = await addAccount('Other', fake, { imap_port: 1 }).expect(400)

    expect(unreachableImap.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'imap_host',
          message:
            'Mycelium could not connect to the IMAP server 127.0.0.1. Check the server, port and security setting, then try again.',
        },
      ],
    })

    const unreachableSmtp = await addAccount('Other', fake, { smtp_port: 1 }).expect(400)

    expect(unreachableSmtp.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'smtp_host',
          message:
            'The SMTP server 127.0.0.1 did not accept this username and password, or could not be reached. Check the server, port, security setting and password, then try again.',
        },
      ],
    })
    expect(unreachableSmtp.text).not.toContain(PASSWORD)
  })

  it('lists, reads and searches mail with PEEK and never fetches attachments', async () => {
    const folders = await agent.call('mail__list_folders', {})

    expect(folders.json).toEqual(['INBOX', 'Sent'])

    const messages = (await agent.call('mail__list_messages', { folder: 'INBOX', limit: 10 }))
      .json as Summary[]

    expect(messages[0]).toMatchObject({ id: '7', from: 'Alex Reed <alex@example.com>', subject: 'Invoice' })
    expect(messages[1]).toMatchObject({ id: '5', subject: 'Lunch plans', date: '2025-10-20T13:00:00+01:00' })
    expect(messages[0]?.date).toBe('2025-10-21T09:30:00Z')

    const read = (await agent.call('mail__read_message', { id: '5' })).json as Record<string, unknown>

    expect(read).toMatchObject({
      id: '5',
      folder: 'INBOX',
      from: 'Robin <robin@example.com>',
      to: ['Sam <sam@example.com>'],
      cc: ['Alex Reed <alex@example.com>'],
      subject: 'Lunch plans',
      date: '2025-10-20T13:00:00+01:00',
      message_id: 'm5@example.com',
      attachments: [{ name: 'menu.pdf', size: 16 }],
      text_next: null,
    })
    expect((read.body as string).trim()).toBe('Noon at the usual place?')

    const html = (await agent.call('mail__read_message', { id: '7' })).json as Record<string, unknown>

    expect((html.body as string).trim()).toBe('Please pay.')

    const found = (
      await agent.call('mail__search_messages', { from: 'robin', subject: 'lunch', since: '2025-10-01' })
    ).json as unknown[]

    expect(found).toHaveLength(2)

    const missing = await agent.call('mail__list_messages', { folder: 'Nowhere' })
    const unfiltered = await agent.call('mail__search_messages', {})

    expect(missing.isError).toBe(true)
    expect(missing.text).toContain('There is no folder called Nowhere. Use list_folders to see the folders.')
    expect(unfiltered.isError).toBe(true)
    expect(unfiltered.text).toBe('Give at least one of from, subject, text or since to search for.')

    expect(fake.mail.attachmentBytes).toBe(0)

    const commands = fake.mail.imapCommands

    expect(
      commands.some(
        (command) =>
          command.includes('UID SEARCH') &&
          command.includes('FROM robin') &&
          command.includes('SUBJECT lunch') &&
          command.includes('SINCE 01-Oct-2025'),
      ),
    ).toBe(true)
    expect(commands.some((command) => command.includes('1:2 (UID'))).toBe(true)
    expect(commands.filter((command) => command.includes('EXAMINE')).length).toBeGreaterThanOrEqual(3)
    expect(commands.every((command) => !command.includes('BODY[') && !command.includes('STORE'))).toBe(true)
  })

  it('rejects bad search arguments', async () => {
    const badSince = await agent.call('mail__search_messages', { since: 'not-a-date' })
    const lineBreak = await agent.call('mail__search_messages', { subject: 'two\nlines' })

    expect(badSince.isError).toBe(true)
    expect(badSince.text).toBe('Enter since as a date like 2025-01-31.')
    expect(lineBreak.isError).toBe(true)
    expect(lineBreak.text).toBe('Search words cannot contain line breaks.')
  })

  it('sends mail over SMTP and threads a reply to the original', async () => {
    const sent = (
      await agent.call('mail__send_message', {
        to: ['robin@example.com'],
        cc: ['alex@example.com'],
        subject: 'Hello',
        body: 'Hi Robin.',
      })
    ).json as Record<string, unknown>
    const replied = await agent.call('mail__send_message', { reply_to_id: '5', body: 'Noon works.' })

    expect(replied.isError).toBe(false)
    expect(sent.sent).toBe(true)
    expect(typeof sent.message_id).toBe('string')

    expect(fake.mail.sent).toHaveLength(2)
    expect(fake.mail.sent[0]).toContain('To: robin@example.com')
    expect(fake.mail.sent[0]).toContain('Cc: alex@example.com')
    expect(fake.mail.sent[0]).toContain('Subject: Hello')
    expect(fake.mail.sent[0]).toContain('Hi Robin.')
    expect(fake.mail.sent[0]).toContain('From: sam@example.com')
    expect(fake.mail.sent[1]).toContain('Subject: Re: Lunch plans')
    expect(fake.mail.sent[1]).toContain('In-Reply-To: <m5@example.com>')
    expect(fake.mail.sent[1]).toContain('<m1@example.com> <m5@example.com>')
    expect(fake.mail.sent[1]).toContain('robin@example.com')
    expect(fake.mail.attachmentBytes).toBe(0)

    const neither = await agent.call('mail__send_message', { body: 'Hi' })
    const unsubjected = await agent.call('mail__send_message', { to: ['robin@example.com'], body: 'Hi' })
    const noBody = await agent.call('mail__send_message', { to: ['robin@example.com'] })
    const badAddress = await agent.call('mail__send_message', {
      to: ['not-an-address'],
      subject: 'Hi',
      body: 'Hi',
    })

    expect(neither.text).toBe(
      'Give at least one recipient in to, or the id of the message to reply to in reply_to_id.',
    )
    expect(unsubjected.text).toBe('Give the subject of the message.')
    expect(noBody.text).toBe('Give the message in body.')
    expect(badAddress.text).toBe('not-an-address is not an email address. Use the form sam@example.com.')
    expect(fake.mail.sent).toHaveLength(2)
  })

  it('deletes only the asked uid and leaves other deleted messages alone', async () => {
    const deleted = await agent.call('mail__delete_message', { id: '5' })

    expect(deleted.isError).toBe(false)
    expect(deleted.json).toEqual({ deleted: true, id: '5', folder: 'INBOX' })
    expect(fake.mail.removed).toEqual([5])
    expect(fake.mail.marked).toEqual([7])
    expect(fake.mail.attachmentBytes).toBe(0)
  })

  it('refuses mutations without UIDPLUS or MOVE before changing anything', async () => {
    fake.mail.capabilities = 'IMAP4rev1'

    const refusedDelete = await agent.call('mail__delete_message', { id: '5' })
    const refusedMove = await agent.call('mail__move_message', { id: '5', destination_folder: 'Sent' })

    expect(refusedDelete.isError).toBe(true)
    expect(refusedDelete.text).toContain('UIDPLUS')
    expect(refusedMove.isError).toBe(true)
    expect(refusedMove.text).toContain('MOVE')
    expect(fake.mail.removed).toEqual([])
    expect(fake.mail.marked).toEqual([7])
  })

  it('moves within an account with UID MOVE without fetching the message', async () => {
    const moved = await agent.call('mail__move_message', { id: '5', destination_folder: 'Sent' })

    expect(moved.isError).toBe(false)
    expect(moved.json).toMatchObject({
      moved: true,
      source_id: '5',
      source_folder: 'INBOX',
      destination_folder: 'Sent',
    })
    expect(fake.mail.moved).toEqual([[5, 'Sent']])
    expect(fake.mail.marked).toEqual([7])
    expect(fake.mail.attachmentBytes).toBe(0)
  })

  it('refuses a move to the same folder and a missing message', async () => {
    const same = await agent.call('mail__move_message', { id: '5', destination_folder: 'INBOX' })
    const missing = await agent.call('mail__move_message', { id: '99', destination_folder: 'Sent' })
    const missingRead = await agent.call('mail__read_message', { id: '99' })

    expect(same.text).toBe('Choose a different destination folder, or another email account.')
    expect(missing.text).toBe('There is no message with id 99 in INBOX.')
    expect(missingRead.text).toBe('There is no message with id 99 in INBOX.')
    expect(fake.mail.moved).toEqual([])
    expect(fake.mail.removed).toEqual([])
  })

  it('refuses malformed mutation locations without defaulting anywhere', async () => {
    const cases = [
      { id: '5', destination_folder: 'Sent', destination_account: 7 },
      { id: '5', destination_folder: 'Sent', destination_account: '' },
      { id: '5', folder: 7, destination_folder: 'Sent' },
    ]

    for (const args of cases) {
      const moved = await agent.call('mail__move_message', args)

      expect(moved.isError).toBe(true)
    }

    expect(fake.mail.removed).toEqual([])
    expect(fake.mail.moved).toEqual([])
  })

  it('moves between accounts only after the copy, keeping MIME, flags and date, and refuses it without the signed call', async () => {
    const archive = await addArchive()

    const refused = await agent.call('mail__move_message', {
      id: '5',
      destination_account: archive.id,
      destination_folder: 'Sent',
    })

    expect(refused.isError).toBe(true)
    expect(refused.text).toBe(
      'Moving to another account is not possible yet. Leave destination_account out to move within this account.',
    )
    expect(fake.mail.removed).toEqual([])

    const accounts = await agent.call('mail__list_accounts', {})

    expect(accounts.json).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: archive.id, name: 'Archive', account: USERNAME }),
      ]),
    )
    expect(JSON.stringify(accounts.json)).not.toContain(PASSWORD)

    const moved = await agent.call(
      'mail__move_message',
      { id: '5', destination_account: archive.id, destination_folder: 'Sent' },
      { accounts: [archive.id] },
    )

    expect(moved.isError).toBe(false)
    expect(moved.json).toMatchObject({
      moved: true,
      source_id: '5',
      source_folder: 'INBOX',
      destination_account: archive.id,
      destination_folder: 'Sent',
    })
    expect(JSON.stringify(moved.json)).not.toContain('aGVsbG8gd29ybGQh')

    expect(archive.server.mail.appended).toHaveLength(1)
    const entry = archive.server.mail.appended[0] as [string, Buffer]
    const [appendArgs, appendBytes] = entry

    expect(appendBytes.toString()).toBe(firstMessage())
    expect(appendArgs).toContain('\\Seen')
    expect(appendArgs).toContain('\\Flagged')
    expect(appendArgs).toContain('custom')
    expect(appendArgs).not.toContain('\\Recent')
    expect(appendArgs).not.toContain('\\Deleted')
    expect(appendArgs).toContain('20-Oct-2025 12:00:00 +0000')
    expect(fake.mail.removed).toEqual([5])
    expect(fake.mail.marked).toEqual([7])

    await archive.server.close()
  })

  it('refuses a destination that is not an enabled email account', async () => {
    const unknown = randomUUID()
    const moved = await agent.call(
      'mail__move_message',
      { id: '5', destination_account: unknown, destination_folder: 'Sent' },
      { accounts: [unknown] },
    )

    expect(moved.isError).toBe(true)
    expect(moved.text).toBe('Choose a destination from your enabled Email integrations using list_accounts.')
    expect(fake.mail.removed).toEqual([])
    expect(fake.mail.moved).toEqual([])
  })

  it('leaves the source alone when the destination append fails', async () => {
    const archive = await addArchive()
    archive.server.mail.rejectAppend = true

    const moved = await agent.call(
      'mail__move_message',
      { id: '5', destination_account: archive.id, destination_folder: 'Sent' },
      { accounts: [archive.id] },
    )

    expect(moved.isError).toBe(true)
    expect(moved.text).toContain('source was not changed')
    expect(archive.server.mail.appended).toEqual([])
    expect(fake.mail.removed).toEqual([])
    expect(fake.mail.marked).toEqual([7])

    await archive.server.close()
  })

  it('reports the retained copy and restores the source flags when the source delete fails', async () => {
    const archive = await addArchive()
    fake.mail.rejectDelete = true

    const moved = await agent.call(
      'mail__move_message',
      { id: '5', destination_account: archive.id, destination_folder: 'Sent' },
      { accounts: [archive.id] },
    )

    expect(moved.isError).toBe(true)
    expect(moved.text).toContain(
      'A complete copy is retained in the destination account, but the move did not finish.',
    )
    expect(archive.server.mail.appended).toHaveLength(1)
    expect(fake.mail.removed).toEqual([])
    expect(fake.mail.marked).toEqual([7])

    await archive.server.close()
  })

  it('refuses an oversized cross-account move before downloading anything', async () => {
    const archive = await addArchive()
    fake.mail.reportedSize = 20 * 1024 * 1024 + 1

    const moved = await agent.call(
      'mail__move_message',
      { id: '5', destination_account: archive.id, destination_folder: 'Sent' },
      { accounts: [archive.id] },
    )

    expect(moved.isError).toBe(true)
    expect(moved.text).toContain('20 MB')
    expect(fake.mail.attachmentBytes).toBe(0)
    expect(fake.mail.removed).toEqual([])
    expect(archive.server.mail.appended).toEqual([])

    await archive.server.close()
  })

  it('refuses a size mismatch without copying or deleting', async () => {
    const archive = await addArchive()
    fake.mail.reportedSize = 1

    const moved = await agent.call(
      'mail__move_message',
      { id: '5', destination_account: archive.id, destination_folder: 'Sent' },
      { accounts: [archive.id] },
    )

    expect(moved.isError).toBe(true)
    expect(moved.text).toContain('incomplete or oversized')
    expect(fake.mail.removed).toEqual([])
    expect(archive.server.mail.appended).toEqual([])

    await archive.server.close()
  })

  it('aborts an over-budget transfer without copying or deleting', async () => {
    const archive = await addArchive()
    fake.mail.transferOverrun = true

    const moved = await agent.call(
      'mail__move_message',
      { id: '5', destination_account: archive.id, destination_folder: 'Sent' },
      { accounts: [archive.id] },
    )

    expect(moved.isError).toBe(true)
    expect(moved.text).toContain('source was not changed')
    expect(fake.mail.removed).toEqual([])
    expect(archive.server.mail.appended).toEqual([])

    await archive.server.close()
  })

  it('refuses an untrusted certificate and never sends the password to that server', async () => {
    const loginsBefore = fake.mail.imapCommands.filter((command) => command.includes('LOGIN')).length

    process.env.MAIL_EXTRA_CA = '/nonexistent-mail-ca.pem'

    try {
      const refused = await addAccount('Untrusted', fake).expect(400)

      expect(refused.body).toMatchObject({
        code: 'service_refused',
        errors: [
          {
            field: 'imap_tls',
            message:
              "Mycelium could not set up a secure connection to 127.0.0.1. Check the security setting and that the server's certificate is valid, then try again.",
          },
        ],
      })
      expect(refused.text).not.toContain(PASSWORD)
      expect(fake.mail.imapCommands.filter((command) => command.includes('LOGIN'))).toHaveLength(loginsBefore)
    } finally {
      process.env.MAIL_EXTRA_CA = new URL('../../testing/fake_mail_cert.pem', import.meta.url).pathname
    }
  })

  it('holds no password in any answer or stored row', async () => {
    await agent.call('mail__list_folders', {})
    await agent.call('mail__list_messages', { folder: 'INBOX', limit: 5 })
    const sent = await agent.call('mail__send_message', {
      to: ['robin@example.com'],
      subject: 'Hello',
      body: 'Hi Robin.',
    })

    expect(sent.isError).toBe(false)

    const listed = await test.runtime.get('/api/accounts').expect(200)

    expect(listed.text).not.toContain(PASSWORD)

    const rows = await test.db.selectFrom('accounts').selectAll().execute()

    expect(JSON.stringify(rows)).not.toContain(PASSWORD)
  })

  it('names the recipients the SMTP server refused', async () => {
    fake.mail.rejectRecipient = 'alex@example.com'

    const sent = await agent.call('mail__send_message', {
      to: ['robin@example.com', 'alex@example.com'],
      subject: 'Hello',
      body: 'Hi.',
    })

    const answer = sent.json as Record<string, unknown>

    expect(sent.isError).toBe(false)
    expect(answer).toMatchObject({ sent: true, refused: ['alex@example.com'] })
    expect(typeof answer.message_id).toBe('string')
    expect(fake.mail.sent).toHaveLength(1)
  })

  it('answers an error when the server drops the connection after login and keeps working', async () => {
    fake.mail.dropAfterLogin = true

    const broken = await agent.call('mail__list_folders', {})

    expect(broken.isError).toBe(true)

    fake.mail.dropAfterLogin = false

    const working = await agent.call('mail__list_folders', {})

    expect(working.isError).toBe(false)
    expect(working.json).toEqual(['INBOX', 'Sent'])
  })

  it('stops a cross-account move at the timeout and never deletes the source, even when the APPEND answers later', async () => {
    const archive = await addArchive()
    archive.server.mail.hangAppend = true
    LIMITS.callMs = 300

    try {
      const moved = await agent.call(
        'mail__move_message',
        { id: '5', destination_account: archive.id, destination_folder: 'Sent' },
        { accounts: [archive.id] },
      )

      expect(moved.isError).toBe(true)
      expect(moved.text).toBe(
        'The mail operation timed out. Source removal was not confirmed. Check the source and destination folders before trying again.',
      )
      expect(fake.mail.removed).toEqual([])

      archive.server.releaseAppend()
      await archive.server.appendGate()

      expect(archive.server.mail.appended).toHaveLength(1)
      expect(fake.mail.removed).toEqual([])
    } finally {
      await archive.server.close()
    }
  })

  it('copies nothing when the destination finishes its login after the timeout', async () => {
    const archive = await addArchive()
    archive.server.mail.hangLogin = true
    LIMITS.callMs = 300

    try {
      const moved = await agent.call(
        'mail__move_message',
        { id: '5', destination_account: archive.id, destination_folder: 'Sent' },
        { accounts: [archive.id] },
      )

      expect(moved.text).toContain('The mail operation timed out.')

      archive.server.mail.releaseLogin?.()
      LIMITS.callMs = callMs
      await agent.call('mail__list_folders', {})

      expect(archive.server.mail.appended).toEqual([])
      expect(fake.mail.removed).toEqual([])
    } finally {
      await archive.server.close()
    }
  })

  it('ends a send that is under way at the timeout', async () => {
    fake.mail.hangData = true
    LIMITS.callMs = 300

    const sent = await agent.call('mail__send_message', {
      to: ['robin@example.com'],
      subject: 'Hello',
      body: 'Hi Robin.',
    })

    expect(sent.text).toBe('The mail server took too long to answer. Try again in a moment.')
    await vi.waitFor(() => expect(fake.mail.abandonedSends).toBe(1))
    expect(fake.mail.sent).toEqual([])
  })

  it.each([
    'alex@example.com, Robin <robin@example.com>',
    'alex@example.com,robin@example.com',
    'robin@example.com\r\nBcc: alex@example.com',
  ])('refuses %j as one recipient', async (recipient) => {
    const sent = await agent.call('mail__send_message', { to: [recipient], subject: 'Hello', body: 'Hi.' })

    expect(sent.text).toContain('is not an email address.')
    expect(fake.mail.sent).toEqual([])
  })

  it('keeps the name of a recipient', async () => {
    const to = ['"Reed, Alex" <alex@example.com>', 'Robin <robin@example.com>']
    const sent = await agent.call('mail__send_message', { to, subject: 'Hello', body: 'Hi.' })

    expect(sent.isError).toBe(false)
    expect(fake.mail.sent[0]).toContain('"Reed, Alex" <alex@example.com>')
    expect(fake.mail.sent[0]).toContain('Robin <robin@example.com>')
  })

  it.each(['1e0', '0x5', '5.0', '-5', '5:7'])('refuses %j as the id of a message to delete', async (id) => {
    const deleted = await agent.call('mail__delete_message', { id })

    expect(deleted.text).toContain("Give the message's id in id")
    expect(fake.mail.removed).toEqual([])
  })
})
