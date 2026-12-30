const DAY_MS = 86_400_000
const DAYS_WITHOUT_YEAR = 300
const formatted = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' })
const minutes = formatted({ hour: '2-digit', minute: '2-digit' })
const seconds = formatted({ hour: '2-digit', minute: '2-digit', second: '2-digit' })
const day = formatted({ day: 'numeric', month: 'short' })
const dayAndYear = formatted({ day: 'numeric', month: 'short', year: 'numeric' })
const longDay = formatted({ day: 'numeric', month: 'long', year: 'numeric' })

function daysUntil(date: Date): number {
  return Math.floor(date.getTime() / DAY_MS) - Math.floor(Date.now() / DAY_MS)
}

export function dayOf(iso: string): string {
  return `${dayAndYear.format(new Date(iso))} UTC`
}

export function longDayOf(iso: string): string {
  return longDay.format(new Date(iso))
}

export function momentOf(iso: string): string {
  const date = new Date(iso)

  return daysUntil(date) === 0
    ? `${seconds.format(date)} UTC`
    : `${dayAndYear.format(date)}, ${minutes.format(date)} UTC`
}

export function usedOf(iso: string): string {
  const date = new Date(iso)
  const days = daysUntil(date)

  if (days === 0) {
    return `${minutes.format(date)} UTC`
  }

  return `${(days > -DAYS_WITHOUT_YEAR ? day : dayAndYear).format(date)} UTC`
}

export function daysLeft(iso: string): string {
  const days = daysUntil(new Date(iso))

  if (days <= 0) {
    return 'today'
  }

  return days === 1 ? 'tomorrow' : `in ${days} days`
}

export function counted(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

export function hostOf(address: string): string {
  return address.replace(/^https?:\/\//, '').replace(/\/+$/, '')
}
