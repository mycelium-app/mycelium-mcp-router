import { at, booleanAt, numberAt, textAt } from '../../common/values.js'
import type { Credentials } from '../service.js'
import { idArgument, items, named, send, textArgument } from './base.js'

function shoppingSummary(entry: unknown): Record<string, unknown> {
  return {
    id: at(entry, 'id'),
    food: at(entry, 'food', 'name'),
    amount: at(entry, 'amount'),
    unit: at(entry, 'unit', 'name'),
    checked: at(entry, 'checked'),
  }
}

export async function getShoppingList(credentials: Credentials, args: unknown): Promise<unknown> {
  const body = await send(credentials, 'GET', 'shopping-list-entry/')
  const includeChecked = booleanAt(args, 'include_checked') ?? false

  return items(body)
    .filter((entry) => includeChecked || at(entry, 'checked') !== true)
    .map(shoppingSummary)
}

export async function addToShoppingList(credentials: Credentials, args: unknown): Promise<unknown> {
  const food = textArgument(args, 'food', 'Give the food to add in food.')
  const unit = textAt(args, 'unit')
  const body = {
    food: named(food),
    unit: unit === undefined ? null : named(unit),
    amount: numberAt(args, 'amount') ?? 1,
  }
  const created = await send(credentials, 'POST', 'shopping-list-entry/', { json: body })

  return shoppingSummary(created)
}

export async function setChecked(
  credentials: Credentials,
  args: unknown,
  checked: boolean,
): Promise<unknown> {
  const id = idArgument(args, 'entry', "Give the entry's id in entry.")
  const updated = await send(credentials, 'PATCH', `shopping-list-entry/${id}/`, { json: { checked } })

  return shoppingSummary(updated)
}

export async function removeShoppingItem(credentials: Credentials, args: unknown): Promise<unknown> {
  const id = idArgument(args, 'entry', "Give the entry's id in entry.")

  await send(credentials, 'DELETE', `shopping-list-entry/${id}/`)

  return { entry: id, deleted: true }
}
