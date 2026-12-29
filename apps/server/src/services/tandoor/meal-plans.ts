import { at, countAt, numberAt, textAt } from '../../common/values.js'
import type { Credentials } from '../service.js'
import { chooseByName, failure, idArgument, items, send } from './base.js'

export async function findMealType(credentials: Credentials, name: string): Promise<unknown> {
  const types = await send(credentials, 'GET', 'meal-type/')

  return chooseByName(items(types), name, 'meal type')
}

function mealPlanSummary(plan: unknown): Record<string, unknown> {
  return {
    id: at(plan, 'id'),
    title: at(plan, 'title'),
    recipe: at(plan, 'recipe', 'name'),
    recipe_id: at(plan, 'recipe', 'id'),
    meal_type: at(plan, 'meal_type', 'name'),
    from_date: at(plan, 'from_date'),
    servings: at(plan, 'servings'),
  }
}

export async function listMealPlans(credentials: Credentials, args: unknown): Promise<unknown> {
  const from = textAt(args, 'from_date')
  const to = textAt(args, 'to_date')

  if (from === undefined || to === undefined) {
    throw failure('other', 'Give from_date and to_date as year-month-day.')
  }

  const params = new URLSearchParams()

  params.append('from_date', from)
  params.append('to_date', to)

  const body = await send(credentials, 'GET', `meal-plan/?${params.toString()}`)

  return items(body).map(mealPlanSummary)
}

export async function planMeal(credentials: Credentials, args: unknown): Promise<unknown> {
  const date = textAt(args, 'date')
  const mealType = textAt(args, 'meal_type')

  if (date === undefined || mealType === undefined) {
    throw failure('other', 'Give date and meal_type.')
  }

  const recipeId = countAt(args, 'recipe')
  const title = textAt(args, 'title')

  if (recipeId === undefined && title === undefined) {
    throw failure('other', 'Give a recipe id or a title for the meal.')
  }

  const found = await findMealType(credentials, mealType)
  const body = {
    title: title ?? '',
    recipe: recipeId === undefined ? null : { id: recipeId, name: '' },
    servings: numberAt(args, 'servings') ?? 1,
    from_date: date,
    to_date: date,
    meal_type: found,
    note: '',
  }
  const created = await send(credentials, 'POST', 'meal-plan/', { json: body })

  return mealPlanSummary(created)
}

export async function updateMealPlan(credentials: Credentials, args: unknown): Promise<unknown> {
  const id = idArgument(args, 'plan', "Give the planned meal's id in plan.")
  const body: Record<string, unknown> = {}
  const date = textAt(args, 'date')

  if (date !== undefined) {
    body['from_date'] = date
    body['to_date'] = date
  }

  const mealType = textAt(args, 'meal_type')

  if (mealType !== undefined) {
    body['meal_type'] = await findMealType(credentials, mealType)
  }

  const recipe = countAt(args, 'recipe')

  if (recipe !== undefined) {
    body['recipe'] = { id: recipe, name: '' }
  }

  for (const field of ['title', 'servings', 'note']) {
    const value = at(args, field)

    if (value !== null) {
      body[field] = value
    }
  }

  if (Object.keys(body).length === 0) {
    throw failure('other', 'Give at least one of date, meal_type, recipe, title, servings or note to change.')
  }

  const updated = await send(credentials, 'PATCH', `meal-plan/${id}/`, { json: body })

  return mealPlanSummary(updated)
}

export async function deleteMealPlan(credentials: Credentials, args: unknown): Promise<unknown> {
  const id = idArgument(args, 'plan', "Give the planned meal's id in plan.")

  await send(credentials, 'DELETE', `meal-plan/${id}/`)

  return { plan: id, deleted: true }
}
