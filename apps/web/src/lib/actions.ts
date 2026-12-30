import { api, messageOf } from './api'
import { home } from './home.svelte'
import { notices } from './notices.svelte'
import { router } from './router.svelte'
import type { Account, ConnectedApp } from './wire'

export async function copyText(text: string, said: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    notices.say(said)
  } catch {
    notices.fail(`It was not copied. Copy it from here: ${text}`)
  }
}

export async function signInTo(id: string): Promise<void> {
  try {
    const { address } = await api.post<{ address: string }>(`/api/accounts/${id}/sign-in`)
    location.assign(address)
  } catch (error) {
    notices.fail(`The sign-in did not start. ${messageOf(error)}`, () => void signInTo(id))
  }
}

export async function signOut(): Promise<void> {
  try {
    await api.post('/api/auth/sign-out')
    location.assign('/')
  } catch (error) {
    notices.fail(`You were not signed out. ${messageOf(error)}`, () => void signOut())
  }
}

export function turn({ id, name }: Account, enabled: boolean): void {
  void home.accountChanges.run({
    ids: [id],
    patch: enabled ? { enabled, status: 'connected' } : { enabled, status: 'off', action: null },
    send: () => api.patch(`/api/accounts/${id}`, { enabled }),
    keep: home.refresh,
    failure: `${name} was not turned ${enabled ? 'on' : 'off'}.`,
  })
}

export function remove({ id, name }: Account): void {
  router.go('/', { replace: true })
  void home.accountChanges.run({
    ids: [id],
    hide: true,
    send: () => api.delete(`/api/accounts/${id}`),
    keep: home.refresh,
    failure: `${name} was not removed.`,
  })
}

export function disconnect({ id, name }: ConnectedApp): void {
  void home.appChanges.run({
    ids: [id],
    hide: true,
    send: () => api.delete(`/api/apps/${id}`),
    keep: home.refresh,
    failure: `${name} was not disconnected.`,
  })
}
