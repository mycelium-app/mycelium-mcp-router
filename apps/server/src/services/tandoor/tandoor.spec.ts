import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectAgent, type TestAgent } from '../../testing/agent.js'
import { startStandIn, type SeenRequest, type StandIn } from '../../testing/stand-in.js'
import { createTestApp, type TestApp } from '../../testing/test-app.js'
import { tandoor } from './tandoor.js'

const TOKEN = 'tandoor-token-1234'

const FREEZER = { id: 2, name: 'Freezer', is_freezer: true, household: { id: 1, name: 'Home' } }
const OATS = {
  id: 7,
  name: 'Oats',
  properties: [{ property_amount: 389, property_type: { id: 5, name: 'Calories' } }],
  properties_food_amount: 100,
  properties_food_unit: { name: 'g' },
}

function pantryEntry(amount: number): Record<string, unknown> {
  return {
    id: 11,
    inventory_location: FREEZER,
    sub_location: 'Top drawer',
    code: 'A1',
    food: { id: 7, name: 'Oats' },
    unit: { id: 8, name: 'g' },
    amount,
    expires: '2027-01-31',
    note: null,
  }
}

let forbidden: string | undefined
let test: TestApp
let standIn: StandIn
let agent: TestAgent

beforeAll(async () => {
  test = await createTestApp({}, { services: [tandoor] })
})

beforeEach(async () => {
  await test.clear()
  forbidden = undefined
  standIn = await startStandIn((app) => {
    app.use((request, response, next) => {
      if (request.headers.authorization !== `Bearer ${TOKEN}`) {
        response.status(401).json({ detail: 'Authentication credentials were not provided.' })

        return
      }

      if (forbidden && request.path.startsWith(forbidden)) {
        response.status(403).json({ detail: 'Not allowed.' })

        return
      }

      next()
    })
    app.get('/api/space/', (_request, response) => {
      response.json([{ id: 1, name: 'Home kitchen' }])
    })
    app.get('/api/user/', (_request, response) => {
      response.json([{ id: 1, username: 'sam', display_name: 'Sam' }])
    })
    app.get('/api/recipe/', (_request, response) => {
      response.json({
        count: 42,
        results: [{ id: 3, name: 'Dal', description: '', servings: 4, keywords: [] }],
      })
    })
    app.post('/api/recipe/', (request, response) => {
      const body = request.body as { name: string }

      response.json({ id: 9, name: body.name, description: '', servings: 1, keywords: [] })
    })
    app.get('/api/meal-type/', (_request, response) => {
      response.json([{ id: 2, name: 'Dinner' }])
    })
    app.get('/api/shopping-list-entry/', (_request, response) => {
      response.json({
        results: [
          { id: 1, food: { name: 'Rice' }, amount: 1, unit: null, checked: false },
          { id: 2, food: { name: 'Salt' }, amount: 1, unit: null, checked: true },
        ],
      })
    })
    app.patch('/api/shopping-list-entry/:id/', (request, response) => {
      const body = request.body as { checked: boolean }

      response.json({
        id: Number(request.params.id),
        food: { name: 'Rice' },
        amount: 1,
        unit: null,
        checked: body.checked,
      })
    })
    app.get('/api/inventory-location/', (_request, response) => {
      response.json({
        results: [
          FREEZER,
          { id: 3, name: 'Cupboard', is_freezer: false, household: { id: 1, name: 'Home' } },
        ],
      })
    })
    app.get('/api/inventory-entry/', (_request, response) => {
      response.json({ results: [pantryEntry(500)] })
    })
    app.get('/api/inventory-entry/:id/', (_request, response) => {
      response.json(pantryEntry(500))
    })
    app.get('/api/inventory-log/', (_request, response) => {
      response.json({
        results: [
          {
            id: 21,
            entry: pantryEntry(400),
            booking_type: 'remove',
            old_amount: 500,
            new_amount: 400,
            old_inventory_location: FREEZER,
            new_inventory_location: FREEZER,
            note: null,
            created_at: '2026-11-28T18:00:00Z',
          },
        ],
      })
    })
    app.get('/api/household/', (_request, response) => {
      response.json({ results: [{ id: 1, name: 'Home' }] })
    })
    app.use((request, response) => {
      const body = request.body

      if (request.method === 'DELETE') {
        response.status(204).send()

        return
      }

      if (typeof body === 'object' && body !== null && (body as { name?: unknown }).name === 'Broken') {
        response.status(400).json({ steps: [{ ingredients: [{ unit: ['This field is required.'] }] }] })

        return
      }

      if (request.path === '/api/recipe-from-source/') {
        if ((body as { url?: string } | null)?.url === 'https://example.com/no-recipe') {
          response.json({ error: true, msg: 'No usable data could be found.' })
        } else {
          response.json({
            error: false,
            recipe: { name: 'Lentil soup', steps: [{ instruction: 'Simmer.', ingredients: [] }] },
            images: ['https://example.com/soup.jpg'],
            duplicates: [],
          })
        }

        return
      }

      if (request.path === '/api/property-type/') {
        response.json({
          results: [
            { id: 5, name: 'Calories' },
            { id: 6, name: 'Protein' },
          ],
        })

        return
      }

      if (request.path === '/api/food/') {
        response.json({ results: [OATS] })

        return
      }

      if (request.path === '/api/unit/') {
        response.json({ results: [{ id: 8, name: 'g', description: 'gram' }] })

        return
      }

      if (request.path === '/api/keyword/') {
        response.json({ results: [{ id: 1, name: 'Vegan', description: '' }] })

        return
      }

      if (request.path === '/api/recipe/9/image/' && request.method === 'PUT') {
        response.json({ image: 'https://example.com/media/recipes/9.png', image_url: null })

        return
      }

      if (request.path === '/api/meal-plan/4/') {
        const given = (body ?? {}) as Record<string, unknown>

        response.json({
          id: 4,
          title: '',
          recipe: null,
          meal_type: given['meal_type'],
          from_date: given['from_date'],
          servings: given['servings'],
        })

        return
      }

      const answer: Record<string, unknown> = { ...(typeof body === 'object' && body !== null ? body : {}) }
      const last = request.path.split('/').filter(Boolean).pop() ?? ''

      answer['id'] = Number(last) || 0
      response.json(answer)
    })
  })
  agent = await connectAgent(test)
  await test.sam
    .post('/api/accounts', {
      kind: 'tandoor',
      name: 'Tandoor',
      address: standIn.url,
      secret: TOKEN,
      settings: {},
    })
    .expect(201)
})

afterEach(async () => {
  await agent.close()
  await standIn.close()
})

afterAll(() => test.close())

async function call(tool: string, args: Record<string, unknown>) {
  return agent.call(`tandoor__${tool}`, args)
}

function sent(method: string, prefix: string) {
  return standIn.seen.filter((request) => request.method === method && request.path.startsWith(prefix))
}

function fullPath(request: SeenRequest) {
  const query = request.query.toString()

  return query ? `${request.path}?${query}` : request.path
}

describe('tandoor', () => {
  it.each([
    ['keeps the account connected when one request is not allowed', '/api/recipe/', 'connected'],
    ['asks for a new token when every request is refused', '/api/', 'login_refused'],
  ])('%s', async (_, path, status) => {
    forbidden = path

    expect((await call('search_recipes', { query: 'dal' })).text).toContain('did not accept the API token')
    expect((await test.sam.get('/api/accounts')).body).toMatchObject([{ status }])
  })

  it('verify names the space, the user and the recipe count, and refuses a bad token or an unreachable server', async () => {
    const created = await test.sam
      .post('/api/accounts', {
        kind: 'tandoor',
        name: 'Second',
        address: standIn.url,
        secret: TOKEN,
        settings: {},
      })
      .expect(201)

    expect(created.body.found).toEqual({
      facts: [
        { label: 'Space', value: 'Home kitchen' },
        { label: 'User', value: 'Sam' },
        { label: 'Recipes', value: '42' },
      ],
      items: [],
      host: '127.0.0.1',
      space: 'Home kitchen',
      user: 'Sam',
      recipes: 42,
    })

    const refused = await test.sam
      .post('/api/accounts', {
        kind: 'tandoor',
        name: 'Other',
        address: standIn.url,
        secret: 'wrong',
        settings: {},
      })
      .expect(400)

    expect(refused.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'secret',
          message:
            '127.0.0.1 did not accept the API token. Check the token has the scope read write and has not expired, or create a new one in Tandoor under Settings, then API.',
        },
      ],
    })
    expect(refused.text).not.toContain('wrong')

    const unreachable = await test.sam
      .post('/api/accounts', {
        kind: 'tandoor',
        name: 'Unreachable',
        address: 'http://127.0.0.1:9',
        secret: TOKEN,
        settings: {},
      })
      .expect(400)

    expect(unreachable.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'address',
          message: 'Could not reach 127.0.0.1. Check the address and that Tandoor is running.',
        },
      ],
    })
  })

  it('looks recipes and the shopping list up', async () => {
    const found = await call('search_recipes', { query: 'dal' })
    const list = await call('get_shopping_list', {})
    const searched = standIn.seen.find(
      (request) =>
        request.method === 'GET' && request.path === '/api/recipe/' && request.query.get('query') === 'dal',
    )

    expect(searched && fullPath(searched)).toBe('/api/recipe/?page_size=20&query=dal')
    expect(JSON.stringify(found.json)).toContain('Dal')
    expect(JSON.stringify(found.json)).toContain('42')
    expect(JSON.stringify(list.json)).toContain('Rice')
    expect(JSON.stringify(list.json)).not.toContain('Salt')
  })

  it('creates a recipe with its steps and fields as an internal recipe', async () => {
    const created = await call('create_recipe', {
      name: 'Lentil soup',
      working_time: 15,
      keywords: ['Soup', 'Vegan'],
      steps: [
        {
          name: 'Soften',
          instruction: 'Soften the onion.',
          time: 8,
          ingredients: [{ food: 'Onion', amount: 1, unit: 'piece' }],
        },
        { instruction: 'Add the lentils and simmer.' },
      ],
    })
    const posted = sent('POST', '/api/recipe/')[0]

    expect(created.isError).toBe(false)
    expect(posted?.json).toEqual({
      name: 'Lentil soup',
      description: '',
      servings: 1,
      working_time: 15,
      keywords: [{ name: 'Soup' }, { name: 'Vegan' }],
      internal: true,
      steps: [
        {
          name: 'Soften',
          show_as_header: false,
          instruction: 'Soften the onion.',
          time: 8,
          order: 0,
          ingredients: [{ food: { name: 'Onion' }, unit: { name: 'piece' }, amount: 1, note: '', order: 0 }],
        },
        {
          name: '',
          show_as_header: false,
          instruction: 'Add the lentils and simmer.',
          time: 0,
          order: 1,
          ingredients: [],
        },
      ],
    })
  })

  it('updates a whole recipe with its steps and ingredients', async () => {
    const updated = await call('update_recipe', {
      recipe: 9,
      name: 'Flapjacks',
      servings: 12,
      servings_text: 'squares',
      working_time: 10,
      waiting_time: 25,
      keywords: ['Baking'],
      internal: true,
      show_ingredient_overview: true,
      source_url: 'https://example.com/flapjacks',
      steps: [
        {
          name: 'Melt',
          show_as_header: true,
          instruction: 'Melt the butter and syrup.',
          time: 5,
          ingredients: [
            { food: 'Butter', amount: 125, unit: 'g' },
            { food: 'Golden syrup', amount: 3, unit: 'tbsp', note: 'warmed' },
          ],
        },
        {
          instruction: 'Stir in the oats and bake.',
          order: 4,
          ingredients: [{ food: 'Oats', amount: 250, unit: 'g', order: 2 }, { food: 'Salt' }],
        },
      ],
    })
    const puts = sent('PUT', '/api/recipe/9/')

    expect(updated.isError).toBe(false)
    expect(puts).toHaveLength(1)
    expect(puts[0]?.json).toEqual({
      name: 'Flapjacks',
      servings: 12,
      servings_text: 'squares',
      working_time: 10,
      waiting_time: 25,
      keywords: [{ name: 'Baking' }],
      internal: true,
      show_ingredient_overview: true,
      source_url: 'https://example.com/flapjacks',
      steps: [
        {
          name: 'Melt',
          show_as_header: true,
          instruction: 'Melt the butter and syrup.',
          time: 5,
          order: 0,
          ingredients: [
            { food: { name: 'Butter' }, unit: { name: 'g' }, amount: 125, note: '', order: 0 },
            { food: { name: 'Golden syrup' }, unit: { name: 'tbsp' }, amount: 3, note: 'warmed', order: 1 },
          ],
        },
        {
          name: '',
          show_as_header: false,
          instruction: 'Stir in the oats and bake.',
          time: 0,
          order: 4,
          ingredients: [
            { food: { name: 'Oats' }, unit: { name: 'g' }, amount: 250, note: '', order: 2 },
            { food: { name: 'Salt' }, unit: null, amount: 0, note: '', order: 1 },
          ],
        },
      ],
    })
  })

  it('refuses an update without steps before anything is sent, and names the field Tandoor refused', async () => {
    const refused = await call('update_recipe', { recipe: 9, name: 'Flapjacks' })

    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('Give every step of the recipe in steps.')
    expect(sent('PUT', '/api/recipe/')).toHaveLength(0)

    const broken = await call('update_recipe', { recipe: 9, name: 'Broken', steps: [] })

    expect(broken.isError).toBe(true)
    expect(broken.text).toContain('This field is required.')
  })

  it('uploads a recipe image as a multipart image field', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    const set = await call('set_recipe_image', { recipe: 9, image: png.toString('base64') })
    const puts = sent('PUT', '/api/recipe/9/image/')
    const body = puts[0]?.body.toString() ?? ''

    expect(set.isError).toBe(false)
    expect(JSON.stringify(set.json)).toContain('https://example.com/media/recipes/9.png')
    expect(puts[0]?.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/)
    expect(body).toContain('Content-Disposition: form-data; name="image"; filename="image.png"')
    expect(body).toContain('Content-Type: image/png')
    expect(puts[0]?.body.includes(png)).toBe(true)
  })

  it('lets Tandoor fetch an image from an address, and refuses a file that is not an image', async () => {
    const set = await call('set_recipe_image', { recipe: 9, image_url: 'https://example.org/flapjacks.jpg' })
    const puts = sent('PUT', '/api/recipe/9/image/')
    const body = puts[0]?.body.toString() ?? ''

    expect(set.isError).toBe(false)
    expect(body).toContain('name="image_url"')
    expect(body).toContain('https://example.org/flapjacks.jpg')
    expect(body).not.toContain('name="image"')

    const refused = await call('set_recipe_image', {
      recipe: 9,
      image: Buffer.from('%PDF-1.7').toString('base64'),
    })

    expect(refused.isError).toBe(true)
    expect(refused.text).toBe('The image must be a JPEG, PNG, WebP or GIF file.')
    expect(sent('PUT', '/api/recipe/9/image/')).toHaveLength(1)
  })

  it('sends a DELETE for each delete tool', async () => {
    const recipe = await call('delete_recipe', { recipe: 9 })
    const plan = await call('delete_meal_plan', { plan: 4 })
    const entry = await call('remove_shopping_item', { entry: 1 })

    expect(recipe.json).toEqual({ recipe: 9, deleted: true })
    expect(plan.json).toEqual({ plan: 4, deleted: true })
    expect(entry.json).toEqual({ entry: 1, deleted: true })
    expect(sent('DELETE', '/api/').map((request) => request.path)).toEqual([
      '/api/recipe/9/',
      '/api/meal-plan/4/',
      '/api/shopping-list-entry/1/',
    ])
  })

  it('passes every search filter to Tandoor', async () => {
    const found = await call('search_recipes', {
      query: 'dal',
      keywords: [1, 2],
      foods: [7],
      rating_gte: 4,
      makenow: true,
      random: false,
      new: true,
      sort_order: '-rating',
      page: 2,
      limit: 5,
    })

    expect(found.isError).toBe(false)
    const last = standIn.seen.find(
      (request) =>
        request.method === 'GET' && request.path === '/api/recipe/' && request.query.get('page_size') === '5',
    )
    expect(last && fullPath(last)).toBe(
      '/api/recipe/?page_size=5&query=dal&keywords=1&keywords=2&foods=7&rating_gte=4&page=2&makenow=true&random=false&new=true&sort_order=-rating',
    )
  })

  it('finds foods, units and keywords by name', async () => {
    const food = await call('find_food', { query: 'oats' })
    const unit = await call('find_unit', { query: 'g' })
    const keyword = await call('find_keyword', { query: 'vegan', limit: 3 })
    const paths = standIn.seen
      .filter((request) => request.method === 'GET' && request.path.startsWith('/api/'))
      .map((request) => fullPath(request))
      .filter(
        (path) =>
          !path.startsWith('/api/recipe/') &&
          !path.startsWith('/api/space/') &&
          !path.startsWith('/api/user/'),
      )

    expect(food.json).toEqual([
      {
        id: 7,
        name: 'Oats',
        properties: [{ name: 'Calories', amount: 389 }],
        per_amount: 100,
        per_unit: 'g',
      },
    ])
    expect(JSON.stringify(unit.json)).toContain('"id":8')
    expect(JSON.stringify(keyword.json)).toContain('"id":1')
    expect(paths).toEqual([
      '/api/food/?query=oats&page_size=20',
      '/api/unit/?query=g&page_size=20',
      '/api/keyword/?query=vegan&page_size=3',
    ])
  })

  it('patches a food nutrition with Tandoor property types, and names an unknown one', async () => {
    const updated = await call('update_food', {
      food: 7,
      properties: [
        { name: 'calories', amount: 389 },
        { name: 'Protein', amount: 13.2 },
      ],
      per_amount: 100,
      per_unit: 'g',
    })
    const patches = sent('PATCH', '/api/food/7/')

    expect(updated.isError).toBe(false)
    expect(patches[0]?.json).toEqual({
      properties: [
        { property_amount: 389, property_type: { id: 5, name: 'Calories' } },
        { property_amount: 13.2, property_type: { id: 6, name: 'Protein' } },
      ],
      properties_food_amount: 100,
      properties_food_unit: { name: 'g' },
    })

    const refused = await call('update_food', { food: 7, properties: [{ name: 'Fibre', amount: 10 }] })

    expect(refused.isError).toBe(true)
    expect(refused.text).toBe('Tandoor has no property type called Fibre. Use one of: Calories, Protein.')
    expect(sent('PATCH', '/api/food/')).toHaveLength(1)

    const onHand = await call('update_food', { food: 7, on_hand: true })

    expect(onHand.isError).toBe(false)
    expect(sent('PATCH', '/api/food/7/')[1]?.json).toEqual({ food_onhand: true })
  })

  it('creates a food without a recipe', async () => {
    const created = await call('create_food', {
      name: 'Chicken Kiev',
      description: 'Shop-bought, from the freezer aisle',
      on_hand: true,
    })

    expect(created.isError).toBe(false)
    expect(sent('POST', '/api/food/')[0]?.json).toEqual({
      name: 'Chicken Kiev',
      description: 'Shop-bought, from the freezer aisle',
      food_onhand: true,
    })
  })

  it('patches only what an update of a meal plan was given', async () => {
    const updated = await call('update_meal_plan', {
      plan: 4,
      date: '2026-11-12',
      meal_type: 'dinner',
      servings: 2,
    })

    expect(updated.isError).toBe(false)
    expect(sent('PATCH', '/api/meal-plan/4/')[0]?.json).toEqual({
      from_date: '2026-11-12',
      to_date: '2026-11-12',
      meal_type: { id: 2, name: 'Dinner' },
      servings: 2,
    })
  })

  it('checks an item off and puts it back on the list', async () => {
    const checked = await call('check_off_item', { entry: 1 })
    const unchecked = await call('uncheck_item', { entry: 1 })
    const patches = sent('PATCH', '/api/shopping-list-entry/1/')

    expect(checked.isError).toBe(false)
    expect(unchecked.isError).toBe(false)
    expect(patches.map((request) => request.json)).toEqual([{ checked: true }, { checked: false }])
  })

  it('imports a recipe from a url without saving it', async () => {
    const imported = await call('import_recipe_from_url', { url: 'https://example.com/lentil-soup' })
    const failed = await call('import_recipe_from_url', { url: 'https://example.com/no-recipe' })
    const posts = sent('POST', '/api/recipe-from-source/')

    expect(JSON.stringify(imported.json)).toContain('Lentil soup')
    expect(JSON.stringify(imported.json)).toContain('https://example.com/soup.jpg')
    expect(failed.isError).toBe(true)
    expect(failed.text).toBe('Tandoor could not read a recipe from that page: No usable data could be found.')
    expect(posts[0]?.json).toEqual({ url: 'https://example.com/lentil-soup' })
    expect(sent('POST', '/api/recipe/')).toHaveLength(0)
  })

  it('lists inventory by food and location names, and names an unknown location', async () => {
    const listed = await call('list_inventory', { food: 'oats', location: 'freezer' })

    const entryRequest = sent('GET', '/api/inventory-entry/')[0]
    expect(entryRequest && fullPath(entryRequest)).toBe(
      '/api/inventory-entry/?page_size=20&food_id=7&inventory_location_id=2',
    )
    expect(listed.json).toEqual([
      {
        id: 11,
        inventory_location: 'Freezer',
        sub_location: 'Top drawer',
        code: 'A1',
        food: 'Oats',
        unit: 'g',
        amount: 500,
        expires: '2027-01-31',
        note: null,
      },
    ])

    const refused = await call('list_inventory', { location: 'Garage' })

    expect(refused.isError).toBe(true)
    expect(refused.text).toBe(
      'Tandoor has no inventory location called Garage. Use one of: Freezer, Cupboard.',
    )
  })

  it('books food in, out and between locations', async () => {
    const booked = await call('book_inventory', {
      action: 'add',
      food: 'Chicken Kiev',
      amount: 2,
      unit: 'piece',
      location: 'Freezer',
      sub_location: 'Top drawer',
      expires: '2027-02-14',
    })

    expect(booked.isError).toBe(false)
    expect(sent('POST', '/api/inventory-entry/')[0]?.json).toEqual({
      food: { name: 'Chicken Kiev' },
      unit: { name: 'piece' },
      amount: 2,
      inventory_location: FREEZER,
      sub_location: 'Top drawer',
      expires: '2027-02-14',
    })

    const lowered = await call('book_inventory', { action: 'remove', entry: 11, amount: 100 })

    expect(lowered.isError).toBe(false)
    expect(sent('PATCH', '/api/inventory-entry/11/')[0]?.json).toEqual({ amount: 400 })

    const emptied = await call('book_inventory', { action: 'remove', entry: 11, amount: 500 })

    expect(emptied.json).toEqual({ entry: 11, deleted: true })
    expect(sent('DELETE', '/api/inventory-entry/11/')).toHaveLength(1)

    const moved = await call('book_inventory', {
      action: 'move',
      entry: 11,
      location: 'Cupboard',
      sub_location: 'Shelf 2',
    })

    expect(moved.isError).toBe(false)
    expect(sent('PATCH', '/api/inventory-entry/11/')[1]?.json).toEqual({
      inventory_location: { id: 3, name: 'Cupboard', is_freezer: false, household: { id: 1, name: 'Home' } },
      sub_location: 'Shelf 2',
    })
  })

  it('adds an inventory location to the household and lists them', async () => {
    const created = await call('create_inventory_location', { name: 'Garage freezer', is_freezer: true })
    const listed = await call('list_inventory_locations', {})

    expect(created.isError).toBe(false)
    expect(sent('POST', '/api/inventory-location/')[0]?.json).toEqual({
      name: 'Garage freezer',
      is_freezer: true,
      household_id: 1,
    })
    expect(listed.json).toEqual([
      { id: 2, name: 'Freezer', is_freezer: true },
      { id: 3, name: 'Cupboard', is_freezer: false },
    ])
  })

  it('lists the inventory log', async () => {
    const log = await call('list_inventory_log', { food: 'Oats' })

    const logRequest = sent('GET', '/api/inventory-log/')[0]
    expect(logRequest && fullPath(logRequest)).toBe('/api/inventory-log/?page_size=20&food_id=7')
    expect(log.json).toEqual([
      {
        id: 21,
        entry: 11,
        food: 'Oats',
        booking_type: 'remove',
        old_amount: 500,
        new_amount: 400,
        old_inventory_location: 'Freezer',
        new_inventory_location: 'Freezer',
        note: null,
        created_at: '2026-11-28T18:00:00Z',
      },
    ])
  })
})
