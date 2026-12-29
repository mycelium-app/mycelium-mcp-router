import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import type { Socket } from 'node:net'
import { type Server, createServer } from 'node:tls'

export const USERNAME = 'sam@example.com'
export const PASSWORD = 'app-password-0123'

const FIRST_UID = 5
const SECOND_UID = 7

export type FakeMail = {
  imapCommands: string[]
  sent: string[]
  attachmentBytes: number
  capabilities: string | null
  appended: [string, Buffer][]
  removed: number[]
  moved: [number, string][]
  marked: number[]
  rejectAppend: boolean
  hangAppend: boolean
  appendGate: Promise<void> | null
  releaseAppend: (() => void) | null
  dropAfterLogin: boolean
  hangLogin: boolean
  releaseLogin: (() => void) | null
  hangData: boolean
  abandonedSends: number
  rejectRecipient: string | null
  rejectDelete: boolean
  hangDelete: boolean
  reportedSize: number | null
  transferOverrun: boolean
}

export type FakeMailServer = {
  imapPort: number
  smtpPort: number
  mail: FakeMail
  releaseAppend(): void
  appendGate(): Promise<void>
  close(): Promise<void>
}

export function firstMessage(): string {
  return [
    'From: Robin <robin@example.com>',
    'To: Sam <sam@example.com>',
    'Cc: Alex Reed <alex@example.com>',
    'Subject: Lunch plans',
    'Date: Mon, 20 Oct 2025 13:00:00 +0100',
    'Message-ID: <m5@example.com>',
    'References: <m1@example.com>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b"',
    '',
    '--b',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Noon at the usual place?',
    '--b',
    'Content-Type: application/pdf; name="menu.pdf"',
    'Content-Disposition: attachment; filename="menu.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    'aGVsbG8gd29ybGQh',
    '--b--',
    '',
  ].join('\r\n')
}

function secondMessage(): string {
  return [
    'From: Alex Reed <alex@example.com>',
    'Subject: Invoice',
    'Date: Tue, 21 Oct 2025 09:30:00 +0000',
    'Message-ID: <m7@example.com>',
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    'PHA+UGxlYXNlIHBheS48L3A+',
    '',
  ].join('\r\n')
}

function message(uid: number): string {
  return uid === FIRST_UID ? firstMessage() : secondMessage()
}

function headersOf(raw: string): string {
  return raw.slice(0, raw.indexOf('\r\n\r\n') + 4)
}

function fetched(sequence: number, uid: number, query: string): string {
  const raw = message(uid)
  let fields = `UID ${uid} INTERNALDATE "20-Oct-2025 12:00:00 +0000"`

  if (query.includes('BODYSTRUCTURE')) {
    const structure =
      uid === FIRST_UID
        ? '(("TEXT" "PLAIN" ("CHARSET" "UTF-8") NIL NIL "7BIT" 23 1 ("INLINE") NIL NIL)("APPLICATION" "PDF" ("NAME" "menu.pdf") NIL NIL "BASE64" 16 NIL ("ATTACHMENT" ("FILENAME" "menu.pdf"))) "MIXED")'
        : '("TEXT" "HTML" ("CHARSET" "UTF-8") NIL NIL "BASE64" 24 1)'

    fields += ` BODYSTRUCTURE ${structure}`
  }

  if (query.includes('RFC822.SIZE')) {
    fields += ` RFC822.SIZE ${raw.length}`
  }

  if (query.includes('FLAGS')) {
    fields += ' FLAGS (\\Seen \\Flagged \\Recent custom)'
  }

  const literals: [string, string][] = []

  if (query.includes('BODY.PEEK[]')) {
    literals.push([query.includes('<0.') ? 'BODY[]<0>' : 'BODY[]', raw])
  }

  if (query.includes('HEADER')) {
    literals.push(['BODY[HEADER]', headersOf(raw)])
  }

  if (query.includes('BODY.PEEK[1.MIME]')) {
    const mime =
      uid === FIRST_UID
        ? 'Content-Type: text/plain; charset=utf-8\r\n\r\n'
        : 'Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n'

    literals.push(['BODY[1.MIME]', mime])
  }

  if (query.includes('BODY.PEEK[1]')) {
    const text = uid === FIRST_UID ? 'Noon at the usual place?' : 'PHA+UGxlYXNlIHBheS48L3A+'

    literals.push(['BODY[1]<0>', text])
  }

  for (const [label, data] of literals) {
    fields += ` ${label} {${Buffer.byteLength(data)}}\r\n${data}`
  }

  return `* ${sequence} FETCH (${fields})\r\n`
}

class Reader {
  private buffer = Buffer.alloc(0)
  private closed = false
  private waiting: (() => void)[] = []

  constructor(socket: Socket) {
    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      this.wake()
    })
    socket.on('close', () => {
      this.closed = true
      this.wake()
    })
    socket.on('error', () => {
      this.closed = true
      this.wake()
    })
  }

  private wake(): void {
    const waiting = this.waiting.splice(0)

    for (const wake of waiting) {
      wake()
    }
  }

  private async filled(): Promise<void> {
    if (this.buffer.length > 0 || this.closed) {
      return
    }

    await new Promise<void>((resolve) => this.waiting.push(resolve))
  }

  async line(): Promise<string | null> {
    for (;;) {
      const index = this.buffer.indexOf(0x0a)

      if (index >= 0) {
        const line = this.buffer.subarray(0, index).toString()
        this.buffer = this.buffer.subarray(index + 1)

        return line.endsWith('\r') ? line.slice(0, -1) : line
      }

      await this.filled()

      if (this.buffer.length === 0 && this.closed) {
        return null
      }
    }
  }

  async exact(length: number): Promise<Buffer> {
    for (;;) {
      if (this.buffer.length >= length) {
        const out = this.buffer.subarray(0, length)
        this.buffer = this.buffer.subarray(length)

        return out
      }

      await this.filled()

      if (this.buffer.length < length && this.closed) {
        const out = this.buffer
        this.buffer = Buffer.alloc(0)

        return out
      }
    }
  }
}

async function imapConnection(socket: Socket, mail: FakeMail): Promise<void> {
  const reader = new Reader(socket)
  socket.write('* OK fake ready\r\n')

  for (;;) {
    const line = await reader.line()

    if (line === null) {
      return
    }

    mail.imapCommands.push(line)

    const first = line.indexOf(' ')
    const second = line.indexOf(' ', first + 1)
    const tag = first < 0 ? line : line.slice(0, first)
    const command = first < 0 ? '' : line.slice(first + 1, second < 0 ? line.length : second).toUpperCase()
    const rest = second < 0 ? '' : line.slice(second + 1)
    let response: string

    if (command === 'LOGIN' && mail.hangLogin) {
      await new Promise<void>((resolve) => {
        mail.releaseLogin = resolve
      })
    }

    if (command === 'LOGIN' && rest === `"${USERNAME}" "${PASSWORD}"`) {
      response = `${tag} OK LOGIN completed\r\n`

      if (mail.dropAfterLogin) {
        socket.write(response)
        socket.destroy()

        return
      }
    } else if (command === 'LOGIN') {
      response = `${tag} NO [AUTHENTICATIONFAILED] Authentication failed\r\n`
    } else if (command === 'CAPABILITY') {
      response = `* CAPABILITY ${mail.capabilities ?? 'IMAP4rev1 MOVE UIDPLUS'}\r\n${tag} OK done\r\n`
    } else if (command === 'LIST') {
      response =
        rest === '"" ""'
          ? `* LIST (\\Noselect) "/" ""\r\n${tag} OK done\r\n`
          : `* LIST (\\HasNoChildren) "/" "INBOX"\r\n* LIST (\\HasNoChildren) "/" "Sent"\r\n${tag} OK done\r\n`
    } else if (command === 'LSUB') {
      response = `* LSUB (\\HasNoChildren) "/" "INBOX"\r\n* LSUB (\\HasNoChildren) "/" "Sent"\r\n${tag} OK done\r\n`
    } else if (command === 'EXAMINE' || command === 'SELECT') {
      const target = rest.startsWith('"') && rest.endsWith('"') ? rest.slice(1, -1) : rest

      response =
        target === 'INBOX' || target === 'Sent'
          ? `* 2 EXISTS\r\n* 0 RECENT\r\n* OK [UIDVALIDITY 1] ok\r\n${tag} OK [READ-ONLY] done\r\n`
          : `${tag} NO no such folder\r\n`
    } else if (command === 'FETCH') {
      response = `${fetched(1, FIRST_UID, 'HEADER')}${fetched(2, SECOND_UID, 'HEADER')}${tag} OK done\r\n`
    } else if (command === 'APPEND') {
      if (mail.rejectAppend) {
        response = `${tag} NO destination full\r\n`
      } else {
        const marker = rest.lastIndexOf('{')
        const length = Number(rest.slice(marker + 1, rest.length - 1))
        socket.write('+ ready\r\n')
        const bytes = await reader.exact(length)
        await reader.exact(2)
        mail.appended.push([rest, bytes])

        if (mail.hangAppend) {
          mail.appendGate = new Promise<void>((resolve) => {
            mail.releaseAppend = resolve
          })
          await mail.appendGate
        }

        response = `${tag} OK [APPENDUID 1 20] appended\r\n`
      }
    } else if (command === 'UID' && rest.startsWith('STORE')) {
      const uid = Number(rest.split(' ')[1])

      if (rest.includes('+FLAGS')) {
        mail.marked.push(uid)
      } else {
        mail.marked = mail.marked.filter((value) => value !== uid)
      }

      response = `${tag} OK stored\r\n`
    } else if (command === 'UID' && rest.startsWith('EXPUNGE')) {
      if (mail.hangDelete) {
        await new Promise(() => {})
      }

      if (mail.rejectDelete) {
        response = `${tag} NO deletion refused\r\n`
      } else {
        const uid = Number(rest.split(' ')[1])
        mail.removed.push(uid)
        mail.marked = mail.marked.filter((value) => value !== uid)
        response = `* 1 EXPUNGE\r\n${tag} OK removed\r\n`
      }
    } else if (command === 'UID' && rest.startsWith('MOVE')) {
      const parts = rest.split(' ')
      const uid = Number(parts[1])
      const destination = parts.slice(2).join(' ')
      mail.moved.push([uid, destination])
      mail.removed.push(uid)
      response = `* 1 EXPUNGE\r\n${tag} OK moved\r\n`
    } else if (command === 'EXPUNGE') {
      mail.removed.push(...mail.marked.splice(0))
      response = `* 1 EXPUNGE\r\n${tag} OK removed\r\n`
    } else if (command === 'UID' && rest.startsWith('FETCH')) {
      if ((rest.includes('BODY.PEEK[]') || rest.includes('BODY.PEEK[2]')) && rest.split(' ')[1] === '5') {
        mail.attachmentBytes += 12
      }

      const set = rest.split(' ')[1] ?? ''
      let body = set
        .split(',')
        .map((entry) => Number(entry))
        .filter((uid) => (uid === FIRST_UID || uid === SECOND_UID) && !mail.removed.includes(uid))
        .map((uid) => fetched(uid === FIRST_UID ? 1 : 2, uid, rest))
        .join('')

      if (mail.transferOverrun && rest.includes('BODY.PEEK[]')) {
        const length = 20 * 1024 * 1024 + 65537
        body = `* 1 FETCH (UID 5 BODY[]<0> {${length}}\r\n${'x'.repeat(length)})\r\n`
      }

      if (mail.reportedSize !== null) {
        body = body.replace(`RFC822.SIZE ${message(FIRST_UID).length}`, `RFC822.SIZE ${mail.reportedSize}`)
      }

      response = `${body}${tag} OK done\r\n`
    } else if (command === 'UID' && rest.startsWith('SEARCH')) {
      const found = [FIRST_UID, SECOND_UID].filter((uid) => !mail.removed.includes(uid))
      response = `* SEARCH ${found.join(' ')}\r\n${tag} OK done\r\n`
    } else if (command === 'LOGOUT') {
      socket.write(`* BYE bye\r\n${tag} OK done\r\n`)

      return
    } else {
      response = `${tag} BAD unknown\r\n`
    }

    socket.write(response)
  }
}

async function smtpConnection(socket: Socket, mail: FakeMail): Promise<void> {
  const reader = new Reader(socket)
  const credentials = Buffer.from(`\0${USERNAME}\0${PASSWORD}`).toString('base64')
  socket.write('220 fake ready\r\n')

  for (;;) {
    const line = await reader.line()

    if (line === null) {
      return
    }

    const upper = line.toUpperCase()
    let response: string

    if (upper.startsWith('EHLO')) {
      response = '250-fake\r\n250 AUTH PLAIN\r\n'
    } else if (upper.startsWith('AUTH PLAIN')) {
      response = line.split(' ')[2] === credentials ? '235 ok\r\n' : '535 bad credentials\r\n'
    } else if (
      upper.startsWith('RCPT TO') &&
      mail.rejectRecipient &&
      upper.includes(mail.rejectRecipient.toUpperCase())
    ) {
      response = '550 no such user\r\n'
    } else if (upper.startsWith('DATA')) {
      if (mail.hangData) {
        await new Promise<void>((resolve) => socket.once('close', () => resolve()))
        mail.abandonedSends += 1

        return
      }

      socket.write('354 go\r\n')
      let data = ''

      for (;;) {
        const dataLine = await reader.line()

        if (dataLine === null || dataLine === '.') {
          break
        }

        data += `${dataLine}\r\n`
      }

      mail.sent.push(data)
      response = '250 queued\r\n'
    } else if (upper.startsWith('QUIT')) {
      socket.write('221 bye\r\n')

      return
    } else {
      response = '250 ok\r\n'
    }

    socket.write(response)
  }
}

function certificate(): { cert: string; key: string } {
  const folder = new URL('.', import.meta.url).pathname

  return {
    cert: readFileSync(`${folder}fake_mail_cert.pem`, 'utf8'),
    key: readFileSync(`${folder}fake_mail_key.pem`, 'utf8'),
  }
}

async function listen(
  handler: (socket: Socket) => void,
): Promise<{ server: Server; port: number; sockets: Set<Socket> }> {
  const sockets = new Set<Socket>()
  const server = createServer(certificate(), (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    handler(socket)
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return { server, port: (server.address() as AddressInfo).port, sockets }
}

export async function startFakeMail(): Promise<FakeMailServer> {
  process.env.MAIL_EXTRA_CA = new URL('./fake_mail_cert.pem', import.meta.url).pathname

  const mail: FakeMail = {
    imapCommands: [],
    sent: [],
    attachmentBytes: 0,
    capabilities: null,
    appended: [],
    removed: [],
    moved: [],
    marked: [SECOND_UID],
    rejectAppend: false,
    hangAppend: false,
    appendGate: null,
    releaseAppend: null,
    dropAfterLogin: false,
    hangLogin: false,
    releaseLogin: null,
    hangData: false,
    abandonedSends: 0,
    rejectRecipient: null,
    rejectDelete: false,
    hangDelete: false,
    reportedSize: null,
    transferOverrun: false,
  }
  const imap = await listen((socket) => void imapConnection(socket, mail))
  const smtp = await listen((socket) => void smtpConnection(socket, mail))

  return {
    imapPort: imap.port,
    smtpPort: smtp.port,
    mail,
    releaseAppend() {
      mail.releaseAppend?.()
    },
    appendGate() {
      return mail.appendGate ?? Promise.resolve()
    },
    async close() {
      for (const socket of [...imap.sockets, ...smtp.sockets]) {
        socket.destroy()
      }

      await Promise.all([
        new Promise<void>((resolve) => imap.server.close(() => resolve())),
        new Promise<void>((resolve) => smtp.server.close(() => resolve())),
      ])
    },
  }
}
