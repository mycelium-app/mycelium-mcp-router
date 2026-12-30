class Router {
  private address = $state.raw(new URL(location.href))

  readonly path = $derived(this.address.pathname)
  readonly query = $derived(this.address.searchParams)

  constructor() {
    addEventListener('popstate', () => (this.address = new URL(location.href)))
    document.addEventListener('click', (event) => this.follow(event))
  }

  go(path: string, { replace = false } = {}): void {
    if (replace) {
      history.replaceState(null, '', path)
    } else {
      history.pushState(null, '', path)
    }

    this.address = new URL(location.href)
  }

  private follow(event: MouseEvent): void {
    const link = event.target instanceof Element ? event.target.closest('a') : null
    const isPlain = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

    if (!link || !isPlain || event.defaultPrevented || link.target || link.origin !== location.origin) {
      return
    }

    event.preventDefault()
    this.go(link.pathname)
  }
}

export const router = new Router()
