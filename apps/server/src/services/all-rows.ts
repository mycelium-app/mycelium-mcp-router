export const MOST_PAGES = 200

export type Page = { rows: unknown[]; next: string | null }

export async function allRows(
  first: Page,
  asked: string,
  fetchPage: (route: string) => Promise<Page>,
  limit: (reason: string) => Error,
): Promise<{ rows: unknown[]; pages: number }> {
  let rows = first.rows
  let next = first.next
  let pages = 1

  while (next !== null) {
    if (pages === MOST_PAGES) {
      throw limit(`Stopped after ${MOST_PAGES} pages (${rows.length} rows). Narrow the dates and ask again.`)
    }

    const address = next

    next = null

    const mark = address.indexOf('?')
    const path = mark < 0 ? address : address.slice(0, mark)
    const own = mark < 0 ? '' : address.slice(mark + 1)
    const present = new Set(new URLSearchParams(own).keys())
    const extra = new URLSearchParams(
      [...new URLSearchParams(asked)].filter(([key]) => !present.has(key)) as [string, string][],
    ).toString()
    const query = own === '' ? extra : extra === '' ? own : `${own}&${extra}`
    const page = await fetchPage(query === '' ? path : `${path}?${query}`)

    rows = [...rows, ...page.rows]
    next = page.next
    pages += 1
  }

  return { rows, pages }
}
