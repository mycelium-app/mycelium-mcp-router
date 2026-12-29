import { at, booleanAt, countAt, numberAt, textAt } from '../../common/values.js'
import type { Credentials } from '../service.js'
import { chooseByName, failure, items, limitOf, MAX_LIMIT, named, send, textArgument } from './base.js'
import { findFoodId } from './foods.js'

export async function findInventoryLocation(credentials: Credentials, name: string): Promise<unknown> {
  const locations = await send(credentials, 'GET', `inventory-location/?page_size=${MAX_LIMIT}`)

  return chooseByName(items(locations), name, 'inventory location')
}

function inventorySummary(entry: unknown): Record<string, unknown> {
  return {
    id: at(entry, 'id'),
    inventory_location: at(entry, 'inventory_location', 'name'),
    sub_location: at(entry, 'sub_location'),
    code: at(entry, 'code'),
    food: at(entry, 'food', 'name'),
    unit: at(entry, 'unit', 'name'),
    amount: at(entry, 'amount'),
    expires: at(entry, 'expires'),
    note: at(entry, 'note'),
  }
}

function inventoryLogSummary(log: unknown): Record<string, unknown> {
  return {
    id: at(log, 'id'),
    entry: at(log, 'entry', 'id'),
    food: at(log, 'entry', 'food', 'name'),
    booking_type: at(log, 'booking_type'),
    old_amount: at(log, 'old_amount'),
    new_amount: at(log, 'new_amount'),
    old_inventory_location: at(log, 'old_inventory_location', 'name'),
    new_inventory_location: at(log, 'new_inventory_location', 'name'),
    note: at(log, 'note'),
    created_at: at(log, 'created_at'),
  }
}

export async function listInventory(credentials: Credentials, args: unknown, log: boolean): Promise<unknown> {
  const params = new URLSearchParams()

  params.append('page_size', String(limitOf(args)))

  const food = textAt(args, 'food')

  if (food !== undefined) {
    params.append('food_id', String(await findFoodId(credentials, food)))
  }

  const location = textAt(args, 'location')

  if (location !== undefined && !log) {
    const found = await findInventoryLocation(credentials, location)

    params.append('inventory_location_id', String(at(found, 'id')))
  }

  const entry = countAt(args, 'entry')

  if (entry !== undefined && log) {
    params.append('entry_id', String(entry))
  }

  const resource = log ? 'inventory-log' : 'inventory-entry'
  const body = await send(credentials, 'GET', `${resource}/?${params.toString()}`)

  return items(body).map(log ? inventoryLogSummary : inventorySummary)
}

export async function listInventoryLocations(credentials: Credentials): Promise<unknown> {
  const body = await send(credentials, 'GET', `inventory-location/?page_size=${MAX_LIMIT}`)

  return items(body).map((location) => ({
    id: at(location, 'id'),
    name: at(location, 'name'),
    is_freezer: at(location, 'is_freezer'),
  }))
}

export async function bookInventory(credentials: Credentials, args: unknown): Promise<unknown> {
  const action = textAt(args, 'action')

  if (action === 'add') {
    const food = textAt(args, 'food')
    const amount = numberAt(args, 'amount')
    const unit = textAt(args, 'unit')
    const location = textAt(args, 'location')

    if (food === undefined || amount === undefined || unit === undefined || location === undefined) {
      throw failure('other', 'To add, give food, amount, unit and location.')
    }

    const body: Record<string, unknown> = {
      food: named(food),
      unit: named(unit),
      amount,
      inventory_location: await findInventoryLocation(credentials, location),
    }

    for (const field of ['sub_location', 'expires', 'code', 'note']) {
      const value = textAt(args, field)

      if (value !== undefined) {
        body[field] = value
      }
    }

    const created = await send(credentials, 'POST', 'inventory-entry/', { json: body })

    return inventorySummary(created)
  }

  if (action === 'remove') {
    const id = countAt(args, 'entry')
    const amount = numberAt(args, 'amount')

    if (id === undefined || amount === undefined) {
      throw failure('other', "To remove, give the entry's id in entry and how much in amount.")
    }

    const path = `inventory-entry/${id}/`
    const entry = await send(credentials, 'GET', path)
    const left = (numberAt(entry, 'amount') ?? 0) - amount

    if (left <= 0) {
      await send(credentials, 'DELETE', path)

      return { entry: id, deleted: true }
    }

    const updated = await send(credentials, 'PATCH', path, { json: { amount: left } })

    return inventorySummary(updated)
  }

  if (action === 'move') {
    const id = countAt(args, 'entry')
    const location = textAt(args, 'location')

    if (id === undefined || location === undefined) {
      throw failure('other', "To move, give the entry's id in entry and the new location's name in location.")
    }

    const body: Record<string, unknown> = {
      inventory_location: await findInventoryLocation(credentials, location),
    }
    const subLocation = textAt(args, 'sub_location')

    if (subLocation !== undefined) {
      body['sub_location'] = subLocation
    }

    const updated = await send(credentials, 'PATCH', `inventory-entry/${id}/`, { json: body })

    return inventorySummary(updated)
  }

  throw failure('other', 'Give action as add, remove or move.')
}

export async function createInventoryLocation(credentials: Credentials, args: unknown): Promise<unknown> {
  const name = textArgument(args, 'name', "Give the location's name in name.")
  const households = await send(credentials, 'GET', 'household/')
  const household = items(households)[0]
  const householdId = household === undefined ? undefined : countAt(household, 'id')

  if (householdId === undefined) {
    throw failure('other', 'Tandoor has no household to add the location to. Create one in Tandoor first.')
  }

  const body = { name, is_freezer: booleanAt(args, 'is_freezer') ?? false, household_id: householdId }
  const created = await send(credentials, 'POST', 'inventory-location/', { json: body })

  return { id: at(created, 'id'), name: at(created, 'name'), is_freezer: at(created, 'is_freezer') }
}
