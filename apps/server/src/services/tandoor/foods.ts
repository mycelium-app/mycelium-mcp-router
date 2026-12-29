import { at, booleanAt, countAt, listAt, numberAt, textAt } from '../../common/values.js'
import type { Credentials } from '../service.js'
import {
  chooseByName,
  failure,
  idArgument,
  items,
  limitOf,
  MAX_LIMIT,
  named,
  send,
  textArgument,
  withName,
} from './base.js'

export function foodSummary(food: unknown): Record<string, unknown> {
  const properties = listAt(food, 'properties').map((property) => ({
    name: at(property, 'property_type', 'name'),
    amount: at(property, 'property_amount'),
  }))

  return {
    id: at(food, 'id'),
    name: at(food, 'name'),
    properties,
    per_amount: at(food, 'properties_food_amount'),
    per_unit: at(food, 'properties_food_unit', 'name'),
  }
}

export async function findFoodId(credentials: Credentials, name: string): Promise<number> {
  const params = new URLSearchParams()

  params.append('query', name)
  params.append('page_size', String(MAX_LIMIT))

  const foods = await send(credentials, 'GET', `food/?${params.toString()}`)
  const id = countAt(withName(items(foods), name), 'id')

  if (id === undefined) {
    throw failure(
      'other',
      `Tandoor has no food called ${name}. Find it with find_food, or add it with create_food.`,
    )
  }

  return id
}

export async function findByName(
  credentials: Credentials,
  resource: string,
  args: unknown,
): Promise<unknown> {
  const words = textArgument(args, 'query', 'Give words in the name in query.')
  const params = new URLSearchParams()

  params.append('query', words)
  params.append('page_size', String(limitOf(args)))

  const body = await send(credentials, 'GET', `${resource}/?${params.toString()}`)

  return items(body).map((entry) =>
    resource === 'food'
      ? foodSummary(entry)
      : { id: at(entry, 'id'), name: at(entry, 'name'), description: at(entry, 'description') },
  )
}

export async function createFood(credentials: Credentials, args: unknown): Promise<unknown> {
  const name = textArgument(args, 'name', "Give the food's name in name.")
  const body: Record<string, unknown> = { name }

  for (const field of ['plural_name', 'description']) {
    const value = textAt(args, field)

    if (value !== undefined) {
      body[field] = value
    }
  }

  const onHand = booleanAt(args, 'on_hand')

  if (onHand !== undefined) {
    body['food_onhand'] = onHand
  }

  const created = await send(credentials, 'POST', 'food/', { json: body })

  return foodSummary(created)
}

export async function updateFood(credentials: Credentials, args: unknown): Promise<unknown> {
  const id = idArgument(args, 'food', "Give the food's id in food.")
  const given = at(args, 'properties')
  const onHand = booleanAt(args, 'on_hand')

  if (!Array.isArray(given) && onHand === undefined) {
    throw failure(
      'other',
      "Give the food's nutrition in properties, whether it is on hand in on_hand, or both.",
    )
  }

  const body: Record<string, unknown> = {}

  if (onHand !== undefined) {
    body['food_onhand'] = onHand
  }

  if (Array.isArray(given)) {
    const foundTypes = await send(credentials, 'GET', 'property-type/?page_size=100')
    const types = items(foundTypes)
    const properties: unknown[] = []

    for (const property of given) {
      const name = textAt(property, 'name')
      const amount = numberAt(property, 'amount')

      if (name === undefined || amount === undefined) {
        throw failure('other', 'Give each property a name and an amount.')
      }

      const found = chooseByName(types, name, 'property type')

      properties.push({
        property_amount: amount,
        property_type: { id: at(found, 'id'), name: at(found, 'name') },
      })
    }

    body['properties'] = properties

    const perAmount = numberAt(args, 'per_amount')

    if (perAmount !== undefined) {
      body['properties_food_amount'] = perAmount
    }

    const perUnit = textAt(args, 'per_unit')

    if (perUnit !== undefined) {
      body['properties_food_unit'] = named(perUnit)
    }
  }

  const updated = await send(credentials, 'PATCH', `food/${id}/`, { json: body })

  return foodSummary(updated)
}
