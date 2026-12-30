import { NOTICE_MS } from './constants'

type Action = { label: string; run: () => void }
type Notice = { id: number; text: string; isError: boolean; action: Action | undefined }

class Notices {
  current = $state.raw<Notice>()
  private count = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  say(text: string, action?: Action): void {
    this.show(text, false, action)
  }

  fail(text: string, tryAgain?: () => void): void {
    this.show(text, true, tryAgain && { label: 'Try again', run: tryAgain })
  }

  dismiss(): void {
    clearTimeout(this.timer)
    this.current = undefined
  }

  private show(text: string, isError: boolean, action: Action | undefined): void {
    clearTimeout(this.timer)
    this.count += 1
    this.current = { id: this.count, text, isError, action }

    if (!isError) {
      this.timer = setTimeout(() => this.dismiss(), NOTICE_MS)
    }
  }
}

export const notices = new Notices()
