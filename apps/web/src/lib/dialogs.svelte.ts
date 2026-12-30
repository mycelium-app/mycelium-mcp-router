import type { Found } from './wire'

type OpenDialog =
  | { kind: 'choose-service' }
  | { kind: 'connect'; service: string }
  | { kind: 'found'; name: string; items: Found['items'] }
  | { kind: 'edit'; id: string; isReplacing?: boolean }
  | { kind: 'remove'; id: string }
  | { kind: 'disconnect'; id: string }
  | { kind: 'rule'; accountId: string; id?: string }

class Dialogs {
  current = $state.raw<OpenDialog>()

  open(dialog: OpenDialog): void {
    this.current = dialog
  }

  close = (): void => {
    this.current = undefined
  }
}

export const dialogs = new Dialogs()
