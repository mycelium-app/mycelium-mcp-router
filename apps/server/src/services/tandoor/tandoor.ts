import { countAt, textAt } from '../../common/values.js'
import { addressField, expiryField, nameField, secretField } from '../form.js'
import type { CallContext, Credentials, Found, Service, ToolDefinition, ToolOutput } from '../service.js'
import { CHECK_PATH, DEFAULT_LIMIT, MAX_LIMIT, failure, hostOf, items, send } from './base.js'
import { createFood, findByName, updateFood } from './foods.js'
import { bookInventory, createInventoryLocation, listInventory, listInventoryLocations } from './inventory.js'
import { deleteMealPlan, listMealPlans, planMeal, updateMealPlan } from './meal-plans.js'
import {
  createRecipe,
  deleteRecipe,
  getRecipe,
  importRecipeFromUrl,
  searchRecipes,
  setRecipeImage,
  updateRecipe,
} from './recipes.js'
import { addToShoppingList, getShoppingList, removeShoppingItem, setChecked } from './shopping.js'

const limit = {
  type: 'integer',
  description: `How many to return. Defaults to ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}.`,
}
const date = (description: string) => ({ type: 'string', description })
type InputSchema = { type: 'object'; [key: string]: unknown }
const entryProperty: InputSchema = {
  type: 'object',
  properties: { entry: { type: 'integer', description: "The entry's id, from get_shopping_list." } },
  required: ['entry'],
}
const ids = (description: string) => ({
  type: 'array',
  items: { type: 'integer' },
  description,
})
const lookup = (what: string): InputSchema => ({
  type: 'object',
  properties: {
    query: { type: 'string', description: `Words in the ${what}'s name.` },
    limit,
  },
  required: ['query'],
})
const ingredient = {
  type: 'object',
  properties: {
    food: { type: 'string' },
    amount: { type: 'number' },
    unit: { type: 'string', description: "The unit's name, such as g. Leave it out for none." },
    note: { type: 'string' },
    order: { type: 'integer' },
  },
  required: ['food'],
}
const step = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    show_as_header: { type: 'boolean' },
    instruction: { type: 'string', description: 'The method for this step, as Markdown.' },
    time: { type: 'integer', description: 'Minutes this step takes.' },
    order: { type: 'integer', description: "Defaults to the step's place in the list." },
    ingredients: { type: 'array', items: ingredient },
  },
}
const recipeProperties: Record<string, unknown> = {
  name: { type: 'string' },
  description: { type: 'string' },
  servings: { type: 'integer' },
  servings_text: { type: 'string', description: 'What a serving is, such as pieces.' },
  working_time: { type: 'integer', description: 'Minutes of work.' },
  waiting_time: { type: 'integer', description: 'Minutes of waiting.' },
  keywords: {
    type: 'array',
    items: { type: 'string' },
    description: 'Keyword names. Ones Tandoor does not have yet are created.',
  },
  internal: { type: 'boolean', description: 'Defaults to true.' },
  show_ingredient_overview: { type: 'boolean' },
  source_url: { type: 'string' },
  steps: { type: 'array', items: step },
}
const createProperties = {
  ...recipeProperties,
  ingredients: {
    type: 'array',
    items: ingredient,
    description: 'Used with instructions as a single step when steps is left out.',
  },
  instructions: { type: 'string', description: 'The method, as text. Used when steps is left out.' },
}
const updateProperties = { ...recipeProperties, recipe: { type: 'integer', description: "The recipe's id." } }

const tools: ToolDefinition[] = [
  {
    name: 'search_recipes',
    description:
      'Search recipes by name, keyword, food and rating. Leave the query out to list the newest recipes.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: "Words in the recipe's name." },
        keywords: ids('Keyword ids, from find_keyword. Recipes have all of them.'),
        foods: ids('Food ids, from find_food. Recipes have all of them.'),
        rating_gte: { type: 'integer', description: 'Lowest rating, 0 to 5.' },
        makenow: { type: 'boolean', description: 'Only recipes that can be made with food on hand.' },
        random: { type: 'boolean', description: 'Return the results in a random order.' },
        new: { type: 'boolean', description: 'Return new recipes first.' },
        sort_order: {
          type: 'string',
          enum: [
            'score',
            '-score',
            'name',
            '-name',
            'lastcooked',
            '-lastcooked',
            'rating',
            '-rating',
            'times_cooked',
            '-times_cooked',
            'created_at',
            '-created_at',
            'lastviewed',
            '-lastviewed',
          ],
        },
        page: { type: 'integer', description: 'Which page of limit results, from 1.' },
        limit,
      },
    },
    effect: 'read',
  },
  {
    name: 'get_recipe',
    description: 'Read a recipe with its ingredients and steps.',
    inputSchema: {
      type: 'object',
      properties: { recipe: { type: 'integer', description: "The recipe's id, from search_recipes." } },
      required: ['recipe'],
    },
    effect: 'read',
  },
  {
    name: 'import_recipe_from_url',
    description:
      "Read a recipe from a web page into Tandoor's recipe format, without saving it. Pass the result to create_recipe to save it.",
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: "The recipe page's address." } },
      required: ['url'],
    },
    effect: 'read',
  },
  {
    name: 'find_food',
    description: 'Find foods by name, with their ids and nutrition properties.',
    inputSchema: lookup('food'),
    effect: 'read',
  },
  {
    name: 'find_unit',
    description: 'Find units by name, with their ids.',
    inputSchema: lookup('unit'),
    effect: 'read',
  },
  {
    name: 'find_keyword',
    description: 'Find keywords by name, with their ids.',
    inputSchema: lookup('keyword'),
    effect: 'read',
  },
  {
    name: 'list_meal_plans',
    description: 'List planned meals between two dates, with their meal type and recipe.',
    inputSchema: {
      type: 'object',
      properties: {
        from_date: date('First day, as year-month-day.'),
        to_date: date('Last day, as year-month-day.'),
      },
      required: ['from_date', 'to_date'],
    },
    effect: 'read',
  },
  {
    name: 'get_shopping_list',
    description: 'List the shopping list entries, with whether each is checked off.',
    inputSchema: {
      type: 'object',
      properties: {
        include_checked: {
          type: 'boolean',
          description: 'Also return entries already checked off. Defaults to false.',
        },
      },
    },
    effect: 'read',
  },
  {
    name: 'list_inventory',
    description:
      "List what is in the pantry: each entry's location, sub-location, code, food, amount, unit, expiry date and note.",
    inputSchema: {
      type: 'object',
      properties: {
        food: { type: 'string', description: 'Only this food, by name.' },
        location: { type: 'string', description: 'Only this inventory location, by name.' },
        limit,
      },
    },
    effect: 'read',
  },
  {
    name: 'list_inventory_locations',
    description: 'List the inventory locations, such as Freezer, and whether each is a freezer.',
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'list_inventory_log',
    description:
      "List the pantry's booking history, newest first: what was added, removed or moved, with the amounts and locations before and after.",
    inputSchema: {
      type: 'object',
      properties: {
        food: { type: 'string', description: 'Only this food, by name.' },
        entry: { type: 'integer', description: 'Only this entry, from list_inventory.' },
        limit,
      },
    },
    effect: 'read',
  },
  {
    name: 'book_inventory',
    description:
      "Book food into the pantry (add), out of it (remove: lowers the entry's amount and deletes it at 0) or between locations (move).",
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['add', 'remove', 'move'] },
        entry: { type: 'integer', description: "For remove and move: the entry's id, from list_inventory." },
        food: { type: 'string', description: "For add: the food's name." },
        amount: { type: 'number', description: 'For add and remove: how much.' },
        unit: { type: 'string', description: "For add: the unit's name, such as g or piece." },
        location: { type: 'string', description: "For add and move: the inventory location's name." },
        sub_location: {
          type: 'string',
          description: 'For add and move: where in the location, such as Top drawer.',
        },
        expires: { type: 'string', description: 'For add: the expiry date, as year-month-day.' },
        code: { type: 'string', description: 'For add: a label code for the entry.' },
        note: { type: 'string', description: 'For add: a note on the entry.' },
      },
      required: ['action'],
    },
    effect: 'write',
  },
  {
    name: 'create_inventory_location',
    description: 'Add an inventory location, such as a garage freezer, to the household.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, is_freezer: { type: 'boolean' } },
      required: ['name'],
    },
    effect: 'write',
  },
  {
    name: 'create_recipe',
    description: 'Add a recipe, with its steps and their ingredients.',
    inputSchema: { type: 'object', properties: createProperties, required: ['name'] },
    effect: 'write',
  },
  {
    name: 'update_recipe',
    description:
      'Replace a whole recipe, including its steps. Anything left out is cleared, so read it with get_recipe first and send everything to keep.',
    inputSchema: { type: 'object', properties: updateProperties, required: ['recipe', 'name', 'steps'] },
    effect: 'write',
  },
  {
    name: 'set_recipe_image',
    description:
      "Set a recipe's image from a JPEG, PNG, WebP or GIF file, or from an image address Tandoor downloads.",
    inputSchema: {
      type: 'object',
      properties: {
        recipe: { type: 'integer', description: "The recipe's id." },
        image: { type: 'string', description: 'The image as base64.' },
        image_url: { type: 'string', description: 'An image address, instead of image.' },
      },
      required: ['recipe'],
    },
    effect: 'write',
  },
  {
    name: 'delete_recipe',
    description: 'Delete a recipe.',
    inputSchema: {
      type: 'object',
      properties: { recipe: { type: 'integer', description: "The recipe's id." } },
      required: ['recipe'],
    },
    effect: 'delete',
  },
  {
    name: 'create_food',
    description: 'Add a food that no recipe uses yet, such as something shop-bought to keep in the pantry.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        plural_name: { type: 'string' },
        description: { type: 'string' },
        on_hand: {
          type: 'boolean',
          description: 'Whether the food is in the house, which search_recipes with makenow relies on.',
        },
      },
      required: ['name'],
    },
    effect: 'write',
  },
  {
    name: 'update_food',
    description:
      "Set a food's nutrition properties, whether it is on hand, or both. Properties replace all the food's properties, so include the ones to keep.",
    inputSchema: {
      type: 'object',
      properties: {
        food: { type: 'integer', description: "The food's id, from find_food." },
        properties: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'The name of a property type from Tandoor, such as Calories.',
              },
              amount: { type: 'number' },
            },
            required: ['name', 'amount'],
          },
        },
        per_amount: {
          type: 'number',
          description: 'How much of the food the amounts are for. Defaults to 100.',
        },
        per_unit: { type: 'string', description: 'The unit of per_amount, such as g.' },
        on_hand: {
          type: 'boolean',
          description: 'Whether the food is in the house, which search_recipes with makenow relies on.',
        },
      },
      required: ['food'],
    },
    effect: 'write',
  },
  {
    name: 'plan_meal',
    description: 'Plan a meal on a date. Needs a recipe id or a title.',
    inputSchema: {
      type: 'object',
      properties: {
        date: date('The day, as year-month-day.'),
        meal_type: { type: 'string', description: 'The name of a meal type from Tandoor, such as Dinner.' },
        recipe: { type: 'integer', description: "The recipe's id." },
        title: { type: 'string' },
        servings: { type: 'number' },
      },
      required: ['date', 'meal_type'],
    },
    effect: 'write',
  },
  {
    name: 'update_meal_plan',
    description: 'Change a planned meal and leave what is not given alone.',
    inputSchema: {
      type: 'object',
      properties: {
        plan: { type: 'integer', description: "The planned meal's id, from list_meal_plans." },
        date: date('The day, as year-month-day.'),
        meal_type: { type: 'string', description: 'The name of a meal type from Tandoor, such as Dinner.' },
        recipe: { type: 'integer', description: "The recipe's id." },
        title: { type: 'string' },
        servings: { type: 'number' },
        note: { type: 'string' },
      },
      required: ['plan'],
    },
    effect: 'write',
  },
  {
    name: 'delete_meal_plan',
    description: 'Delete a planned meal.',
    inputSchema: {
      type: 'object',
      properties: { plan: { type: 'integer', description: "The planned meal's id, from list_meal_plans." } },
      required: ['plan'],
    },
    effect: 'delete',
  },
  {
    name: 'add_to_shopping_list',
    description: 'Add an item to the shopping list.',
    inputSchema: {
      type: 'object',
      properties: { food: { type: 'string' }, amount: { type: 'number' }, unit: { type: 'string' } },
      required: ['food'],
    },
    effect: 'write',
  },
  {
    name: 'check_off_item',
    description: 'Check a shopping list entry off.',
    inputSchema: entryProperty,
    effect: 'write',
  },
  {
    name: 'uncheck_item',
    description: 'Put a checked off shopping list entry back on the list.',
    inputSchema: entryProperty,
    effect: 'write',
  },
  {
    name: 'remove_shopping_item',
    description: 'Remove an entry from the shopping list.',
    inputSchema: entryProperty,
    effect: 'delete',
  },
]

async function survey(credentials: Credentials): Promise<Found> {
  const space = await send(credentials, 'GET', CHECK_PATH)
  const users = await send(credentials, 'GET', 'user/')
  const recipes = await send(credentials, 'GET', 'recipe/?page_size=1')
  const spaceName = textAt(items(space)[0], 'name') ?? ''
  const user = items(users)[0]
  const userName = textAt(user, 'display_name') ?? textAt(user, 'username') ?? ''

  const count = countAt(recipes, 'count') ?? 0

  return {
    facts: [
      { label: 'Space', value: spaceName },
      { label: 'User', value: userName },
      { label: 'Recipes', value: String(count) },
    ],
    items: [],
    host: hostOf(credentials.address),
    space: spaceName,
    user: userName,
    recipes: count,
  }
}

const handlers: Record<string, (credentials: Credentials, args: unknown) => Promise<unknown>> = {
  search_recipes: searchRecipes,
  get_recipe: getRecipe,
  import_recipe_from_url: importRecipeFromUrl,
  find_food: (credentials, args) => findByName(credentials, 'food', args),
  find_unit: (credentials, args) => findByName(credentials, 'unit', args),
  find_keyword: (credentials, args) => findByName(credentials, 'keyword', args),
  list_meal_plans: listMealPlans,
  get_shopping_list: getShoppingList,
  list_inventory: (credentials, args) => listInventory(credentials, args, false),
  list_inventory_locations: (credentials) => listInventoryLocations(credentials),
  list_inventory_log: (credentials, args) => listInventory(credentials, args, true),
  book_inventory: bookInventory,
  create_inventory_location: createInventoryLocation,
  create_recipe: createRecipe,
  update_recipe: updateRecipe,
  set_recipe_image: setRecipeImage,
  delete_recipe: deleteRecipe,
  create_food: createFood,
  update_food: updateFood,
  plan_meal: planMeal,
  update_meal_plan: updateMealPlan,
  delete_meal_plan: deleteMealPlan,
  add_to_shopping_list: addToShoppingList,
  check_off_item: (credentials, args) => setChecked(credentials, args, true),
  uncheck_item: (credentials, args) => setChecked(credentials, args, false),
  remove_shopping_item: removeShoppingItem,
}

export const tandoor: Service = {
  kind: 'tandoor',
  title: 'Tandoor',
  icon: [
    'M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2',
    'M7 2v20',
    'M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7',
  ],
  rows: [[nameField()], [addressField()], [secretField('API token', 'Enter the API token')], [expiryField()]],

  needsAddress: true,
  secretPrompt: 'Enter your Tandoor API token.',
  secretSettings: [],
  tools,
  readSettings: () => ({}),
  verify: async (credentials) => ({ found: await survey(credentials) }),
  call: async (context: CallContext, tool: string, args: unknown): Promise<ToolOutput> => {
    const handler = handlers[tool]

    if (handler === undefined) {
      throw failure('other', `Tandoor has no tool called ${tool}.`)
    }

    return { json: await handler(context.credentials, args) }
  },
}
