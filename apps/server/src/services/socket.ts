import { WebSocket } from 'undici'

import { agent } from './http.js'

const OPEN_TIMEOUT_MS = 30_000
const CLOSE_TO_RETURN = 4000

export class Socket {
  private readonly socket: WebSocket
  private readonly messages: string[] = []
  private wake: () => void = () => undefined
  private isOpen = false
  private hasEnded = false
  private hasHeard = true
  closeCode: number | null = null

  private constructor(
    address: string,
    private readonly signal: AbortSignal,
  ) {
    this.socket = new WebSocket(address, { dispatcher: agent })
    this.socket.addEventListener('open', () => {
      this.isOpen = true
      this.wake()
    })
    this.socket.addEventListener('message', ({ data }) => {
      this.hasHeard = true

      if (typeof data === 'string') {
        this.messages.push(data)
        this.wake()
      }
    })
    this.socket.addEventListener('close', ({ code }) => {
      this.closeCode = code
      this.end()
    })
    this.socket.addEventListener('error', () => this.end())
    this.signal.addEventListener('abort', this.fail, { once: true })
  }

  static async open(address: string, signal: AbortSignal): Promise<Socket> {
    signal.throwIfAborted()

    const opening = new Socket(address, signal)
    const timer = setTimeout(opening.fail, OPEN_TIMEOUT_MS)

    while (!opening.isOpen && !opening.hasEnded) {
      await opening.change()
    }

    clearTimeout(timer)

    if (opening.hasEnded) {
      opening.fail()
      throw new Error('The connection did not open.')
    }

    return opening
  }

  async next(): Promise<string | null> {
    while (this.messages.length === 0 && !this.hasEnded) {
      await this.change()
    }

    return this.messages.shift() ?? null
  }

  send(message: unknown): void {
    this.socket.send(JSON.stringify(message))
  }

  heardSinceLastAsked(): boolean {
    const heard = this.hasHeard

    this.hasHeard = false

    return heard
  }

  readonly fail = (): void => {
    this.messages.length = 0
    this.signal.removeEventListener('abort', this.fail)
    this.end()
    this.socket.close(CLOSE_TO_RETURN)
  }

  private end(): void {
    this.hasEnded = true
    this.wake()
  }

  private change(): Promise<void> {
    return new Promise((resolve) => {
      this.wake = resolve
    })
  }
}
