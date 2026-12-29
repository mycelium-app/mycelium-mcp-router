import { ServiceError } from './service.js'

export function ownRoute(address: string, prefix: string, path: string): string | null {
  const own = address.replace(/\/+$/, '')
  const entered = path.trim()
  const below = (entered.startsWith(own) ? entered.slice(own.length) : entered).replace(/^\/+/, '')
  const route = below.startsWith(prefix) ? below.slice(prefix.length) : below
  const [resource = '', ...query] = route.split('?')
  const isPlain =
    resource
      .replace(/\/+$/, '')
      .split('/')
      .every((part) => part !== '' && part !== '..' && part !== '.') &&
    !/[\\:%@#]/.test(resource) &&
    !query.join('?').includes('#')

  return isPlain ? route : null
}

export function ownNextRoute(address: string, prefix: string, next: string, title: string): string {
  const url = URL.parse(next)
  const mark = url?.pathname.indexOf(`/${prefix}`) ?? -1
  const route =
    url && mark >= 0
      ? ownRoute(address, prefix, url.pathname.slice(mark + prefix.length + 1) + url.search)
      : null

  if (route === null) {
    throw new ServiceError(
      `${title} gave a next page that is not one of its own addresses, so Mycelium did not follow it.`,
    )
  }

  return route
}
