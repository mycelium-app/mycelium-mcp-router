import { Blob } from 'node:buffer'

import { FormData } from 'undici'

import { at, booleanAt, countAt, listAt, numberAt, textAt } from '../../common/values.js'
import type { Credentials } from '../service.js'
import { failure, idArgument, items, limitOf, named, send, textArgument } from './base.js'

function stepBody(step: unknown, position: number): Record<string, unknown> {
  const ingredients = listAt(step, 'ingredients')
    .map((ingredient, index) => {
      const food = textAt(ingredient, 'food')

      if (food === undefined) {
        return null
      }

      const unit = textAt(ingredient, 'unit')?.trim()
      const amount = numberAt(ingredient, 'amount') ?? 0
      const note = textAt(ingredient, 'note') ?? ''
      const order = countAt(ingredient, 'order') ?? index

      return {
        food: named(food),
        unit: unit === undefined || unit === '' ? null : named(unit),
        amount,
        note,
        order,
      }
    })
    .filter((ingredient) => ingredient !== null)

  return {
    name: textAt(step, 'name') ?? '',
    show_as_header: booleanAt(step, 'show_as_header') ?? false,
    instruction: textAt(step, 'instruction') ?? '',
    time: countAt(step, 'time') ?? 0,
    order: countAt(step, 'order') ?? position,
    ingredients,
  }
}

function recipeBody(name: string, args: unknown): Record<string, unknown> {
  const givenSteps = at(args, 'steps')
  const body: Record<string, unknown> = {
    name,
    steps: Array.isArray(givenSteps)
      ? givenSteps.map((step, position) => stepBody(step, position))
      : [stepBody({ instruction: at(args, 'instructions'), ingredients: at(args, 'ingredients') }, 0)],
  }

  const keywords = at(args, 'keywords')

  if (Array.isArray(keywords)) {
    body['keywords'] = keywords.filter((keyword) => typeof keyword === 'string').map(named)
  }

  for (const field of [
    'description',
    'servings',
    'servings_text',
    'working_time',
    'waiting_time',
    'internal',
    'show_ingredient_overview',
    'source_url',
  ]) {
    const value = at(args, field)

    if (value !== null) {
      body[field] = value
    }
  }

  return body
}

function recipeSummary(recipe: unknown): Record<string, unknown> {
  return {
    id: at(recipe, 'id'),
    name: at(recipe, 'name'),
    description: at(recipe, 'description'),
    servings: at(recipe, 'servings'),
    keywords: listAt(recipe, 'keywords').map((keyword) => at(keyword, 'name')),
  }
}

function recipeDetail(recipe: unknown): Record<string, unknown> {
  const steps = listAt(recipe, 'steps').map((step) => ({
    name: at(step, 'name'),
    show_as_header: at(step, 'show_as_header'),
    instruction: at(step, 'instruction'),
    time: at(step, 'time'),
    order: at(step, 'order'),
    ingredients: listAt(step, 'ingredients').map((ingredient) => ({
      food: at(ingredient, 'food', 'name'),
      amount: at(ingredient, 'amount'),
      unit: at(ingredient, 'unit', 'name'),
      note: at(ingredient, 'note'),
      order: at(ingredient, 'order'),
    })),
  }))
  const detail: Record<string, unknown> = { ...recipeSummary(recipe) }

  for (const field of [
    'servings_text',
    'working_time',
    'waiting_time',
    'internal',
    'show_ingredient_overview',
    'source_url',
    'image',
  ]) {
    detail[field] = at(recipe, field)
  }

  detail['steps'] = steps

  return detail
}

function imageType(bytes: Buffer): { extension: string; mime: string } | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { extension: 'jpg', mime: 'image/jpeg' }
  }

  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { extension: 'png', mime: 'image/png' }
  }

  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { extension: 'gif', mime: 'image/gif' }
  }

  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return { extension: 'webp', mime: 'image/webp' }
  }

  return null
}

function decodeBase64(encoded: string): Buffer | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    return null
  }

  return Buffer.from(encoded, 'base64')
}

export async function searchRecipes(credentials: Credentials, args: unknown): Promise<unknown> {
  const params = new URLSearchParams()

  params.append('page_size', String(limitOf(args)))

  const words = textAt(args, 'query')?.trim()

  if (words !== undefined && words !== '') {
    params.append('query', words)
  }

  for (const field of ['keywords', 'foods']) {
    for (const id of listAt(args, field)) {
      if (typeof id === 'number' && Number.isSafeInteger(id) && id >= 0) {
        params.append(field, String(id))
      }
    }
  }

  for (const field of ['rating_gte', 'page']) {
    const value = countAt(args, field)

    if (value !== undefined) {
      params.append(field, String(value))
    }
  }

  for (const field of ['makenow', 'random', 'new']) {
    const flag = booleanAt(args, field)

    if (flag !== undefined) {
      params.append(field, String(flag))
    }
  }

  const order = textAt(args, 'sort_order')

  if (order !== undefined) {
    params.append('sort_order', order)
  }

  const body = await send(credentials, 'GET', `recipe/?${params.toString()}`)

  return { total: at(body, 'count'), recipes: items(body).map(recipeSummary) }
}

export async function getRecipe(credentials: Credentials, args: unknown): Promise<unknown> {
  const id = idArgument(args, 'recipe', "Give the recipe's id in recipe.")
  const recipe = await send(credentials, 'GET', `recipe/${id}/`)

  return recipeDetail(recipe)
}

export async function importRecipeFromUrl(credentials: Credentials, args: unknown): Promise<unknown> {
  const url = textArgument(args, 'url', "Give the recipe page's address in url.")
  const body = await send(credentials, 'POST', 'recipe-from-source/', { json: { url } })

  if (at(body, 'error') === true) {
    throw failure('other', `Tandoor could not read a recipe from that page: ${textAt(body, 'msg') ?? ''}`)
  }

  return { recipe: at(body, 'recipe'), images: at(body, 'images'), duplicates: at(body, 'duplicates') }
}

export async function createRecipe(credentials: Credentials, args: unknown): Promise<unknown> {
  const name = textArgument(args, 'name', 'Give the recipe a name.')
  const body = recipeBody(name, args)

  const defaults: Record<string, unknown> = { description: '', servings: 1, keywords: [], internal: true }

  for (const [field, value] of Object.entries(defaults)) {
    if (body[field] === undefined || body[field] === null) {
      body[field] = value
    }
  }

  const created = await send(credentials, 'POST', 'recipe/', { json: body })

  return recipeSummary(created)
}

export async function updateRecipe(credentials: Credentials, args: unknown): Promise<unknown> {
  const id = idArgument(args, 'recipe', "Give the recipe's id in recipe.")
  const name = textArgument(args, 'name', 'Give the recipe a name.')

  if (!Array.isArray(at(args, 'steps'))) {
    throw failure('other', 'Give every step of the recipe in steps. Read them with get_recipe first.')
  }

  const updated = await send(credentials, 'PUT', `recipe/${id}/`, { json: recipeBody(name, args) })

  return recipeDetail(updated)
}

export async function setRecipeImage(credentials: Credentials, args: unknown): Promise<unknown> {
  const id = idArgument(args, 'recipe', "Give the recipe's id in recipe.")
  const image = textAt(args, 'image')
  const imageUrl = textAt(args, 'image_url')
  const form = new FormData()

  if (image !== undefined) {
    const bytes = decodeBase64(image.trim())

    if (bytes === null) {
      throw failure('other', 'Give image as base64.')
    }

    const type = imageType(bytes)

    if (type === null) {
      throw failure('other', 'The image must be a JPEG, PNG, WebP or GIF file.')
    }

    form.append('image', new Blob([bytes], { type: type.mime }), `image.${type.extension}`)
  } else if (imageUrl !== undefined) {
    form.append('image_url', imageUrl.trim())
  } else {
    throw failure('other', 'Give the image in image, or its address in image_url.')
  }

  const updated = await send(credentials, 'PUT', `recipe/${id}/image/`, { form })

  return { recipe: id, image: at(updated, 'image') }
}

export async function deleteRecipe(credentials: Credentials, args: unknown): Promise<unknown> {
  const id = idArgument(args, 'recipe', "Give the recipe's id in recipe.")

  await send(credentials, 'DELETE', `recipe/${id}/`)

  return { recipe: id, deleted: true }
}
