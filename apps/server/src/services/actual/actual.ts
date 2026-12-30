import { randomUUID } from 'node:crypto'

import { booleanAt, numberAt, trimmedAt } from '../../common/values.js'
import { addressField, field, nameField, secretField } from '../form.js'
import type { CallContext, Service, Settings, ToolDefinition } from '../service.js'
import { ServiceError } from '../service.js'

import {
  type Budget,
  type Change,
  cellNumber,
  cellText,
  forgetBudget,
  numberCell,
  textCell,
  verifyBudget,
  withBudget,
} from './budget.js'
import {
  dayOf,
  dayText,
  getBudgetMonth,
  idOf,
  isTrackingBudget,
  minorUnits,
  monthOf,
  currency,
} from './month.js'

const ADD_TRANSACTION = 'add_transaction'
const UPDATE_TRANSACTION = 'update_transaction'
const SET_BUDGET_AMOUNT = 'set_budget_amount'

export function normaliseSettings(settings: Settings): Settings {
  const syncId = trimmedAt(settings, 'budget_sync_id')

  if (syncId === undefined) {
    throw new ServiceError(
      "Enter your budget's sync id, from Settings, Show advanced settings in Actual Budget.",
      'budget_sync_id',
    )
  }

  const normalised: Settings = { budget_sync_id: syncId }
  const password = trimmedAt(settings, 'encryption_password')

  if (password !== undefined) {
    normalised.encryption_password = password
  }

  return normalised
}

function text(args: unknown, key: string): string | undefined {
  return trimmedAt(args, key)
}

function exists(budget: Budget, table: string, id: string, what: string): void {
  if (!budget.rowExists(table, id)) {
    throw new ServiceError(`There is no ${what} with id ${id}.`)
  }
}

function listAccounts(budget: Budget): unknown {
  const rows = budget.rows(
    'select a.id, a.name, a.offbudget, a.closed, coalesce((select sum(t.amount) from transactions t where t.acct = a.id and t.tombstone = 0 and t.isParent = 0), 0) as balance from accounts a where a.tombstone = 0 order by a.name',
    [],
  )

  return rows.map((row) => ({
    id: cellText(row, 'id'),
    name: cellText(row, 'name'),
    balance: currency(cellNumber(row, 'balance')),
    closed: cellNumber(row, 'closed') !== 0,
    off_budget: cellNumber(row, 'offbudget') !== 0,
  }))
}

function listCategories(budget: Budget): unknown {
  const groups = budget.rows(
    'select id, name, is_income, hidden from category_groups where tombstone = 0 order by is_income, sort_order, id',
    [],
  )
  const categories = budget.rows(
    'select id, name, is_income, hidden, cat_group from categories where tombstone = 0 order by sort_order, id',
    [],
  )

  return groups.map((group) => {
    const id = cellText(group, 'id')

    return {
      id,
      name: cellText(group, 'name'),
      income: cellNumber(group, 'is_income') !== 0,
      hidden: cellNumber(group, 'hidden') !== 0,
      categories: categories
        .filter((category) => cellText(category, 'cat_group') === id)
        .map((category) => ({
          id: cellText(category, 'id'),
          name: cellText(category, 'name'),
          income: cellNumber(category, 'is_income') !== 0,
          hidden: cellNumber(category, 'hidden') !== 0,
        })),
    }
  })
}

function listPayees(budget: Budget): unknown {
  const rows = budget.rows(
    'select id, name, transfer_acct from payees where tombstone = 0 order by lower(name)',
    [],
  )

  return rows.map((row) => ({
    id: cellText(row, 'id'),
    name: cellText(row, 'name'),
    transfer_account: cellText(row, 'transfer_acct'),
  }))
}

function getTransactions(budget: Budget, args: unknown): unknown {
  const since = text(args, 'since')
  const sinceDay = since === undefined ? null : dayOf(since)

  if (since === undefined || sinceDay === null) {
    throw new ServiceError('Give the first day in since, as YYYY-MM-DD.')
  }

  const untilText = text(args, 'until')
  let untilDay: number

  if (untilText === undefined) {
    untilDay = dayOf(new Date().toISOString().slice(0, 10)) ?? sinceDay
  } else {
    const day = dayOf(untilText)

    if (day === null) {
      throw new ServiceError('Give the last day in until, as YYYY-MM-DD.')
    }

    untilDay = day
  }

  if (text(args, 'account') !== undefined && idOf(args, 'account') === undefined) {
    throw new ServiceError("Give the account's id in account, as listed by list_accounts.")
  }

  const account = idOf(args, 'account') ?? ''
  const rows = budget.rows(
    `select t.id, t.acct, t.date, t.amount, coalesce(pm.targetId, t.description) as payee, coalesce(cm.transferId, t.category) as category, t.notes, t.cleared
     from transactions t join accounts a on a.id = t.acct
     left join payee_mapping pm on pm.id = t.description
     left join category_mapping cm on cm.id = t.category
     where t.tombstone = 0 and t.isParent = 0 and t.date >= cast(?1 as integer) and t.date <= cast(?2 as integer)
     and ((?3 = '' and a.closed = 0 and a.tombstone = 0) or t.acct = ?3)
     order by t.date desc, t.sort_order desc`,
    [String(sinceDay), String(untilDay), account],
  )

  return rows.map((row) => ({
    id: cellText(row, 'id'),
    account: cellText(row, 'acct'),
    date: dayText(cellNumber(row, 'date')),
    amount: currency(cellNumber(row, 'amount')),
    payee: cellText(row, 'payee'),
    category: cellText(row, 'category'),
    notes: cellText(row, 'notes'),
    cleared: cellNumber(row, 'cleared') !== 0,
  }))
}

function payeeNamed(budget: Budget, name: string, changes: Change[]): string {
  const found = budget.rows(
    'select id from payees where tombstone = 0 and transfer_acct is null and lower(name) = lower(?1) order by id limit 1',
    [name],
  )
  const existing = found.length > 0 ? cellText(found[0] ?? {}, 'id') : null

  if (existing !== null) {
    return existing
  }

  const id = randomUUID()

  changes.push({ dataset: 'payees', row: id, column: 'name', value: textCell(name) })
  changes.push({ dataset: 'payee_mapping', row: id, column: 'targetId', value: textCell(id) })

  return id
}

async function addTransaction(budget: Budget, args: unknown): Promise<unknown> {
  const account = idOf(args, 'account')
  const date = text(args, 'date')
  const amount = numberAt(args, 'amount')

  if (account === undefined || date === undefined || dayOf(date) === null || amount === undefined) {
    throw new ServiceError("Give the account's id from list_accounts, the date as YYYY-MM-DD and the amount.")
  }

  exists(budget, 'accounts', account, 'account')

  const id = randomUUID()
  const changes: Change[] = []
  const columns: [string, ReturnType<typeof textCell>][] = [
    ['acct', textCell(account)],
    ['date', numberCell(dayOf(date) ?? 0)],
    ['amount', numberCell(minorUnits(amount))],
    ['cleared', numberCell(0)],
    ['sort_order', numberCell(Date.now())],
  ]

  const category = text(args, 'category')

  if (category !== undefined) {
    exists(budget, 'categories', category, 'category')
    columns.push(['category', textCell(category)])
  }

  const payee = text(args, 'payee')

  if (payee !== undefined) {
    columns.push(['description', textCell(payeeNamed(budget, payee, changes))])
  }

  const notes = text(args, 'notes')

  if (notes !== undefined) {
    columns.push(['notes', textCell(notes)])
  }

  for (const [column, value] of columns) {
    changes.push({ dataset: 'transactions', row: id, column, value })
  }

  await budget.write(changes)

  return { done: true, id }
}

async function updateTransaction(budget: Budget, args: unknown): Promise<unknown> {
  const id = idOf(args, 'id')

  if (id === undefined) {
    throw new ServiceError("Give the transaction's id from get_transactions in id.")
  }

  const columns: [string, ReturnType<typeof textCell>][] = []
  const date = text(args, 'date')

  if (date !== undefined) {
    const day = dayOf(date)

    if (day === null) {
      throw new ServiceError('Give the date as YYYY-MM-DD.')
    }

    columns.push(['date', numberCell(day)])
  }

  const amount = numberAt(args, 'amount')

  if (amount !== undefined) {
    columns.push(['amount', numberCell(minorUnits(amount))])
  }

  const payee = text(args, 'payee')

  if (payee !== undefined) {
    exists(budget, 'payees', payee, 'payee')
    columns.push(['description', textCell(payee)])
  }

  const category = text(args, 'category')

  if (category !== undefined) {
    exists(budget, 'categories', category, 'category')
    columns.push(['category', textCell(category)])
  }

  const notes = text(args, 'notes')

  if (notes !== undefined) {
    columns.push(['notes', textCell(notes)])
  }

  const cleared = booleanAt(args, 'cleared')

  if (cleared !== undefined) {
    columns.push(['cleared', numberCell(cleared ? 1 : 0)])
  }

  if (columns.length === 0) {
    throw new ServiceError('Give at least one of date, amount, payee, category, notes or cleared to change.')
  }

  exists(budget, 'transactions', id, 'transaction')
  await budget.write(columns.map(([column, value]) => ({ dataset: 'transactions', row: id, column, value })))

  return { done: true }
}

async function setBudgetAmount(budget: Budget, args: unknown): Promise<unknown> {
  const month = monthOf(args)
  const category = idOf(args, 'category')
  const amount = numberAt(args, 'amount')

  if (month === null || category === undefined || amount === undefined) {
    throw new ServiceError(
      "Give the month as YYYY-MM, the category's id from list_categories and the amount.",
    )
  }

  exists(budget, 'categories', category, 'category')

  const isTracking = isTrackingBudget(budget)
  const table = isTracking ? 'reflect_budgets' : 'zero_budgets'
  const row = `${month[0]}-${category}`
  const present = budget.rows(`select 1 from ${table} where id = ?1`, [row]).length > 0
  const changes: Change[] = []

  if (!present) {
    changes.push({ dataset: table, row, column: 'month', value: numberCell(month[1]) })
    changes.push({ dataset: table, row, column: 'category', value: textCell(category) })
  }

  changes.push({ dataset: table, row, column: 'amount', value: numberCell(minorUnits(amount)) })
  await budget.write(changes)

  return { done: true }
}

const accountProperty = { type: 'string', description: "The account's id, from list_accounts." }
const categoryProperty = { type: 'string', description: 'A category id, from list_categories.' }
const dateProperty = { type: 'string', description: 'The day, as YYYY-MM-DD.' }
const amountProperty = {
  type: 'number',
  description: "In the budget's currency, negative for money out, for example -12.50.",
}
const monthProperty = { type: 'string', description: 'The month, as YYYY-MM.' }

export const tools: ToolDefinition[] = [
  {
    name: 'list_accounts',
    description:
      "List the budget's accounts with their ids, balances and whether they are closed or off budget. Amounts are in the budget's currency.",
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'list_categories',
    description: "List the budget's category groups, each with its categories and their ids.",
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'list_payees',
    description:
      "List the budget's payees with their ids. A payee with a transfer account stands for transfers to that account.",
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'get_transactions',
    description:
      'List transactions between two dates, newest first. Give an account, or leave it out for every open account. Amounts are negative for money out.',
    inputSchema: {
      type: 'object',
      properties: {
        account: accountProperty,
        since: { type: 'string', description: 'The first day, as YYYY-MM-DD.' },
        until: { type: 'string', description: 'The last day, as YYYY-MM-DD. Defaults to today.' },
      },
      required: ['since'],
    },
    effect: 'read',
  },
  {
    name: 'get_budget_month',
    description:
      "Get a month's totals, to budget, income and spent, and what each category had budgeted, spent and left.",
    inputSchema: { type: 'object', properties: { month: monthProperty }, required: ['month'] },
    effect: 'read',
  },
  {
    name: ADD_TRANSACTION,
    description: 'Add a transaction to an account.',
    inputSchema: {
      type: 'object',
      properties: {
        account: accountProperty,
        date: dateProperty,
        amount: amountProperty,
        payee: { type: 'string', description: 'Who was paid or paid you.' },
        category: categoryProperty,
        notes: { type: 'string' },
      },
      required: ['account', 'date', 'amount'],
    },
    effect: 'write',
  },
  {
    name: UPDATE_TRANSACTION,
    description:
      "Change a transaction's date, amount, payee, category, notes or cleared state, giving only what changes. Categorise a transaction by giving its category.",
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: "The transaction's id, from get_transactions." },
        date: dateProperty,
        amount: amountProperty,
        payee: { type: 'string', description: 'A payee id, from list_payees.' },
        category: categoryProperty,
        notes: { type: 'string' },
        cleared: { type: 'boolean' },
      },
      required: ['id'],
    },
    effect: 'write',
  },
  {
    name: SET_BUDGET_AMOUNT,
    description: 'Set how much a category has budgeted in a month.',
    inputSchema: {
      type: 'object',
      properties: {
        month: monthProperty,
        category: categoryProperty,
        amount: { type: 'number', description: "In the budget's currency, for example 300." },
      },
      required: ['month', 'category', 'amount'],
    },
    effect: 'write',
  },
]

async function callTool(context: CallContext, tool: string, args: unknown): Promise<unknown> {
  if (!tools.some((known) => known.name === tool)) {
    throw new ServiceError(`Actual Budget has no tool called ${tool}.`)
  }

  return withBudget(context.accountId, context.credentials, async (budget) => {
    switch (tool) {
      case 'list_accounts':
        return listAccounts(budget)
      case 'list_categories':
        return listCategories(budget)
      case 'list_payees':
        return listPayees(budget)
      case 'get_transactions':
        return getTransactions(budget, args)
      case 'get_budget_month':
        return getBudgetMonth(budget, args)
      case ADD_TRANSACTION:
        return addTransaction(budget, args)
      case UPDATE_TRANSACTION:
        return updateTransaction(budget, args)
      default:
        return setBudgetAmount(budget, args)
    }
  })
}

export const actual: Service = {
  kind: 'actual',
  title: 'Actual',
  icon: [
    'M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1',
    'M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4',
  ],
  rows: [
    [nameField()],
    [addressField()],
    [secretField('Server password', 'Enter the server password')],
    [
      field({
        key: 'budget_sync_id',
        label: 'Budget sync ID',
        missing: 'Enter the sync ID. Actual shows it in the advanced settings',
      }),
    ],
    [
      field({
        key: 'encryption_password',
        label: 'Encryption password (if the budget has one)',
        kind: 'secret',
      }),
    ],
  ],
  needsAddress: true,
  secretPrompt: 'Enter the password you sign in to your Actual server with.',
  secretSettings: ['encryption_password'],
  tools,
  readSettings: (settings) => normaliseSettings(settings),
  verify: async (credentials) => {
    await verifyBudget(credentials)

    return {}
  },
  call: (context, tool, args) => callTool(context, tool, args).then((json) => ({ json })),
  forget: (accountId) => forgetBudget(accountId),
}
