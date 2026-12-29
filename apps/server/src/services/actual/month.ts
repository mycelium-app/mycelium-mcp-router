import { trimmedAt } from '../../common/values.js'
import { ServiceError } from '../service.js'

import { type Budget, cellNumber, cellText, roundAway } from './budget.js'

export const MINOR_UNITS = 100

export function currency(minor: number): number {
  return minor / MINOR_UNITS
}

export function minorUnits(amount: number): number {
  return Math.trunc(roundAway(amount * MINOR_UNITS))
}

export function idOf(args: unknown, key: string): string | undefined {
  const value = trimmedAt(args, key)

  if (value === undefined) {
    return undefined
  }

  if (value.length > 64 || ![...value].every((char) => /[a-zA-Z0-9\-_]/.test(char))) {
    return undefined
  }

  return value
}

export function monthOf(args: unknown): [string, number] | null {
  const month = trimmedAt(args, 'month')

  if (month === undefined) {
    return null
  }

  const split = month.split('-')

  if (split.length !== 2) {
    return null
  }

  const [year = '', number = ''] = split
  const digits = year + number

  if (year.length !== 4 || number.length !== 2 || ![...digits].every((char) => char >= '0' && char <= '9')) {
    return null
  }

  const monthNumber = Number(number)

  if (monthNumber < 1 || monthNumber > 12) {
    return null
  }

  return [month, Number(year) * 100 + monthNumber]
}

export function dayOf(day: string): number | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(day)

  if (!match) {
    return null
  }

  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))

  if (
    date.getUTCFullYear() !== Number(match[1]) ||
    date.getUTCMonth() !== Number(match[2]) - 1 ||
    date.getUTCDate() !== Number(match[3])
  ) {
    return null
  }

  return Number(`${match[1]}${(match[2] ?? '').padStart(2, '0')}${(match[3] ?? '').padStart(2, '0')}`)
}

export function dayText(day: number): string {
  return `${String(Math.trunc(day / 10_000)).padStart(4, '0')}-${String(Math.trunc((day / 100) % 100)).padStart(2, '0')}-${String(day % 100).padStart(2, '0')}`
}

function nextMonth(month: number): number {
  return month % 100 === 12 ? (Math.trunc(month / 100) + 1) * 100 + 1 : month + 1
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function isTrackingBudget(budget: Budget): boolean {
  if (!budget.has('preferences', 'value')) {
    return false
  }

  const rows = budget.rows("select value from preferences where id = 'budgetType'", [])
  const kind = cellText(rows[0] ?? {}, 'value')

  return kind === 'tracking' || kind === 'report'
}

type CategoryMonth = { budgeted: number; spent: number; balance: number; carryover: boolean }

export function getBudgetMonth(budget: Budget, args: unknown): unknown {
  const parsed = monthOf(args)

  if (!parsed) {
    throw new ServiceError('Give the month in month, as YYYY-MM.')
  }

  const [, target] = parsed
  const isTracking = isTrackingBudget(budget)
  const table = isTracking ? 'reflect_budgets' : 'zero_budgets'
  const categories = budget.rows(
    'select c.id, c.name, c.is_income, g.name as group_name from categories c left join category_groups g on g.id = c.cat_group where c.tombstone = 0 order by g.is_income, g.sort_order, c.sort_order, c.id',
    [],
  )
  const spentRows = budget.rows(
    `select coalesce(cm.transferId, t.category) as category, t.date / 100 as month, sum(t.amount) as amount
     from transactions t join accounts a on a.id = t.acct left join category_mapping cm on cm.id = t.category
     where t.tombstone = 0 and t.isParent = 0 and a.offbudget = 0 and a.tombstone = 0 and t.date / 100 <= cast(?1 as integer)
     group by 1, 2`,
    [String(target)],
  )
  const budgetRows = budget.rows(
    `select month, category, amount, carryover from ${table} where month <= cast(?1 as integer)`,
    [String(target)],
  )
  const bufferedRows = budget.has('zero_budget_months', 'buffered')
    ? budget.rows('select id, buffered from zero_budget_months', [])
    : []

  const spent = new Map<string, number>()

  for (const row of spentRows) {
    const category = cellText(row, 'category')

    if (category !== null) {
      spent.set(`${category}|${cellNumber(row, 'month')}`, cellNumber(row, 'amount'))
    }
  }

  const planned = new Map<string, [number, boolean]>()

  for (const row of budgetRows) {
    const category = cellText(row, 'category')

    if (category !== null) {
      planned.set(`${category}|${cellNumber(row, 'month')}`, [
        cellNumber(row, 'amount'),
        cellNumber(row, 'carryover') !== 0,
      ])
    }
  }

  const buffered = new Map<string, number>()

  for (const row of bufferedRows) {
    const id = cellText(row, 'id')

    if (id !== null) {
      buffered.set(id, cellNumber(row, 'buffered'))
    }
  }

  const months = [...spent.keys(), ...planned.keys()].map((key) => Number(key.split('|')[1] ?? '0'))
  const first = months.filter((value) => value > 0).reduce((lowest, value) => Math.min(lowest, value), target)
  let previous = new Map<string, CategoryMonth>()
  let toBudget = 0
  let previousBuffered = 0
  let current = first

  for (;;) {
    const month = new Map<string, CategoryMonth>()
    let income = 0
    let overspent = 0
    let budgetedTotal = 0
    let automaticBuffer = 0

    for (const category of categories) {
      const id = cellText(category, 'id') ?? ''
      const used = spent.get(`${id}|${current}`) ?? 0
      const [budgeted, carryover] = planned.get(`${id}|${current}`) ?? [0, false]

      if (cellNumber(category, 'is_income') !== 0) {
        income += used

        if (carryover) {
          automaticBuffer += used
        }

        continue
      }

      const last = previous.get(id)
      let carried = 0

      if (last?.carryover) {
        carried = last.balance
      } else if (last && !isTracking) {
        carried = Math.max(last.balance, 0)
      }

      if (last && !last.carryover) {
        overspent += Math.min(last.balance, 0)
      }

      budgetedTotal += budgeted
      month.set(id, { budgeted, spent: used, balance: budgeted + used + carried, carryover })
    }

    const manualBuffer =
      buffered.get(`${String(Math.trunc(current / 100)).padStart(4, '0')}-${pad2(current % 100)}`) ?? 0
    const buffer = manualBuffer !== 0 ? manualBuffer : automaticBuffer

    toBudget = income + toBudget + previousBuffered + overspent - budgetedTotal - buffer
    previousBuffered = buffer

    if (current >= target) {
      const spentTotal = [...month.values()].reduce((total, entry) => total + entry.spent, 0)
      const listed: Record<string, unknown>[] = []

      for (const category of categories) {
        if (cellNumber(category, 'is_income') !== 0) {
          continue
        }

        const id = cellText(category, 'id')
        const entry = id === null ? undefined : month.get(id)

        if (id === null || !entry) {
          continue
        }

        listed.push({
          id,
          name: cellText(category, 'name'),
          group: cellText(category, 'group_name'),
          budgeted: currency(entry.budgeted),
          spent: currency(entry.spent),
          balance: currency(entry.balance),
        })
      }

      return {
        month,
        to_budget: isTracking ? null : currency(toBudget),
        income: currency(income),
        spent: currency(spentTotal),
        categories: listed,
      }
    }

    previous = month
    current = nextMonth(current)
  }
}
