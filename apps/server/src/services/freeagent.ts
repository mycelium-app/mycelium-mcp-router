import { at, booleanAt, countAt, listAt, numberAt, textAt, trimmedAt } from '../common/values.js'
import { allRows } from './all-rows.js'
import { refuseOtherMethods } from './api-read.js'
import { ownNextRoute, ownRoute } from './api-route.js'
import { basicAuth, isSuccess, send, Unreachable, type HttpRequest, type Reply } from './http.js'
import type {
  CallContext,
  Credentials,
  Service,
  ServiceSession,
  Settings,
  ToolDefinition,
  ToolOutput,
} from './service.js'
import { accountField, field, secretField } from './form.js'
import { ServiceError, SessionRefused } from './service.js'

const PRODUCTION_ADDRESS = 'https://api.freeagent.com'
const API = 'api'
const API_READ = 'api_read'
const API_METHODS = ['GET', 'POST', 'PUT', 'DELETE']
const MOST_RATE_LIMIT_RETRIES = 5
const DEFAULT_RETRY_AFTER_SECONDS = 5
const MOST_RETRY_AFTER_SECONDS = 60
const DEFAULT_PER_PAGE = 25
const MAX_PER_PAGE = 100
const DEFAULT_PAYMENT_TERMS_IN_DAYS = 30
const SIGN_IN_FIRST = 'Sign in to FreeAgent first.'
const UNREACHABLE = 'Mycelium could not reach FreeAgent. Try again in a moment.'

type Resource = { list: string; get: string; path: string; singular: string; noun: string }

const RESOURCES: Resource[] = [
  { list: 'list_contacts', get: 'get_contact', path: 'contacts', singular: 'contact', noun: 'contact' },
  { list: 'list_invoices', get: 'get_invoice', path: 'invoices', singular: 'invoice', noun: 'invoice' },
  { list: 'list_bills', get: 'get_bill', path: 'bills', singular: 'bill', noun: 'bill' },
  {
    list: 'list_bank_accounts',
    get: 'get_bank_account',
    path: 'bank_accounts',
    singular: 'bank_account',
    noun: 'bank account',
  },
  {
    list: 'list_bank_transactions',
    get: 'get_bank_transaction',
    path: 'bank_transactions',
    singular: 'bank_transaction',
    noun: 'bank transaction',
  },
  { list: 'list_expenses', get: 'get_expense', path: 'expenses', singular: 'expense', noun: 'expense' },
]

const paging = {
  view: {
    type: 'string',
    description:
      "FreeAgent's view filter for this kind, for example open, overdue, paid or draft for invoices and bills, and unexplained for bank transactions.",
  },
  from_date: { type: 'string', description: 'Only records dated on or after this day, as YYYY-MM-DD.' },
  to_date: { type: 'string', description: 'Only records dated on or before this day, as YYYY-MM-DD.' },
  page: { type: 'integer', description: 'Which page of results, from 1.' },
  per_page: {
    type: 'integer',
    description: `How many to return. Defaults to ${DEFAULT_PER_PAGE}, at most ${MAX_PER_PAGE}.`,
  },
}

const tools: ToolDefinition[] = []

for (const resource of RESOURCES) {
  const properties: Record<string, unknown> = { ...paging }
  const required: string[] = []

  if (resource.path === 'bank_transactions') {
    properties['bank_account'] = {
      type: 'string',
      description: "The bank account's id or url, from list_bank_accounts.",
    }
    required.push('bank_account')
  }

  tools.push({
    name: resource.list,
    description: `List ${resource.noun}s in FreeAgent.`,
    inputSchema: { type: 'object', properties, required },
    effect: 'read',
  })
  tools.push({
    name: resource.get,
    description: `Read one ${resource.noun} in full.`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: `The ${resource.noun}'s id or url, as the list returned it.` },
      },
      required: ['id'],
    },
    effect: 'read',
  })
}

tools.push({
  name: 'create_draft_invoice',
  description: 'Create a draft invoice. It is not sent: the person reviews and sends it in FreeAgent.',
  inputSchema: {
    type: 'object',
    properties: {
      contact: { type: 'string', description: "The contact's id or url, from list_contacts." },
      dated_on: { type: 'string', description: 'The invoice date, as YYYY-MM-DD.' },
      payment_terms_in_days: {
        type: 'integer',
        description: `Days to pay. Defaults to ${DEFAULT_PAYMENT_TERMS_IN_DAYS}.`,
      },
      reference: { type: 'string' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            description: { type: 'string' },
            price: { type: 'number', description: 'The price of one unit.' },
            quantity: { type: 'number' },
            item_type: {
              type: 'string',
              description: 'Hours, Days, Products, Services or Comment. Leave out for no unit.',
            },
          },
          required: ['description', 'price'],
        },
      },
    },
    required: ['contact', 'dated_on', 'items'],
  },
  effect: 'write',
})

tools.push({
  name: 'create_expense',
  description: 'Create an expense for the person.',
  inputSchema: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        description: "The accounting category's nominal code, such as 285, or its url.",
      },
      dated_on: { type: 'string', description: 'The expense date, as YYYY-MM-DD.' },
      gross_value: {
        type: 'number',
        description:
          "The total including tax, in the company's currency. Negative is a payment to the person.",
      },
      description: { type: 'string' },
    },
    required: ['category', 'dated_on', 'gross_value'],
  },
  effect: 'write',
})

const apiDescription =
  "Call any FreeAgent API v2 endpoint, for everything the other tools do not cover: bank transaction explanations, categories, the company, profit and loss, journals, projects, timeslips, estimates, credit notes and the rest. See https://dev.freeagent.com/docs for them. Give a path under /v2, such as bank_transaction_explanations or accounting/profit_and_loss/summary, or a full FreeAgent url from an earlier answer. With all_pages, a GET follows every page and returns all the rows. An attachment's data is base64. Waits and retries when FreeAgent limits the rate."
const apiReadDescription =
  'Call any FreeAgent API v2 endpoint with GET only, for everything the other tools do not cover: bank transaction explanations, categories, the company, profit and loss, journals, projects, timeslips, estimates, credit notes and the rest. See https://dev.freeagent.com/docs for them. Give a path under /v2, such as bank_transaction_explanations or accounting/profit_and_loss/summary, or a full FreeAgent url from an earlier answer. With all_pages, a GET follows every page and returns all the rows. Waits and retries when FreeAgent limits the rate.'
const apiPath = {
  type: 'string',
  description:
    'The endpoint under /v2, such as bank_transaction_explanations, or a full https://api.freeagent.com/v2 url.',
}
const apiQuery = {
  type: 'object',
  description: 'Query parameters, such as {"bank_account": "...", "from_date": "2026-04-06", "view": "all"}.',
}
const apiAllPages = {
  type: 'boolean',
  description: 'For a GET of a list, follow every page and return all the rows. Defaults to false.',
}

tools.push({
  name: API,
  description: apiDescription,
  inputSchema: {
    type: 'object',
    properties: {
      method: { type: 'string', enum: API_METHODS },
      path: apiPath,
      query: apiQuery,
      body: {
        type: 'object',
        description:
          'The JSON body for POST and PUT, such as {"bank_transaction_explanation": {"category": "..."}}.',
      },
      all_pages: apiAllPages,
    },
    required: ['method', 'path'],
  },
  effect: 'delete',
})

tools.push({
  name: API_READ,
  description: apiReadDescription,
  inputSchema: {
    type: 'object',
    properties: { path: apiPath, query: apiQuery, all_pages: apiAllPages },
    required: ['path'],
  },
  effect: 'read',
})

export const freeagent: Service = {
  kind: 'freeagent',
  title: 'FreeAgent',
  icon: [
    'M13 16H8',
    'M14 8H8',
    'M16 12H8',
    'M4 3a1 1 0 0 1 1-1 1.3 1.3 0 0 1 .7.2l.933.6a1.3 1.3 0 0 0 1.4 0l.934-.6a1.3 1.3 0 0 1 1.4 0l.933.6a1.3 1.3 0 0 0 1.4 0l.933-.6a1.3 1.3 0 0 1 1.4 0l.934.6a1.3 1.3 0 0 0 1.4 0l.933-.6A1.3 1.3 0 0 1 19 2a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1 1.3 1.3 0 0 1-.7-.2l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.934.6a1.3 1.3 0 0 1-1.4 0l-.933-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-1.4 0l-.934-.6a1.3 1.3 0 0 0-1.4 0l-.933.6a1.3 1.3 0 0 1-.7.2 1 1 0 0 1-1-1z',
  ],
  rows: [
    [field({ key: 'name', label: 'Name (optional, otherwise the company name)' })],
    [accountField('OAuth identifier', 'Enter the OAuth identifier')],
    [secretField('OAuth secret', 'Enter the OAuth secret')],
  ],
  submitLabel: 'Continue to sign in',
  canChangeLogin: false,
  needsAddress: true,
  defaultAddress: PRODUCTION_ADDRESS,
  accountPrompt: 'Enter your FreeAgent OAuth identifier.',
  secretPrompt: 'Enter your FreeAgent OAuth secret.',
  secretSettings: [],
  tools,
  signIn: {
    signedInAsLabel: 'Company',
    required: SIGN_IN_FIRST,
    address: (credentials, callback, state) => {
      const url = new URL(`${base(credentials.address)}/v2/approve_app`)

      url.searchParams.append('client_id', clientId(credentials.settings))
      url.searchParams.append('response_type', 'code')
      url.searchParams.append('redirect_uri', callback)
      url.searchParams.append('state', state)

      return url.toString()
    },
    finish: async (credentials, query, callback) => {
      const code = query.get('code')

      if (!code) {
        throw new ServiceError('FreeAgent did not sign you in. Start the sign-in again.')
      }

      const tokens = await exchange(credentials, [
        ['grant_type', 'authorization_code'],
        ['code', code],
        ['redirect_uri', callback],
      ])

      if (tokens === null) {
        throw new ServiceError(
          'FreeAgent did not give access. Check the client id and secret, then start the sign-in again.',
        )
      }

      return tokens
    },
    refresh: async (credentials, refreshToken) => {
      const reply = await send(
        tokenRequest(credentials, [
          ['grant_type', 'refresh_token'],
          ['refresh_token', refreshToken],
        ]),
      )

      if (reply.status === 429 || reply.status >= 500) {
        throw new Unreachable('it cannot renew the sign-in at the moment')
      }

      const access = isSuccess(reply) ? textAt(reply.json, 'access_token') : undefined

      if (access === undefined) {
        throw new SessionRefused()
      }

      return sessionOf(reply.json, access)
    },
    appOf: (credentials) => clientId(credentials.settings),
    nameOf: async (credentials) => {
      const session = credentials.session

      if (!session) {
        return undefined
      }

      const page = await sendPage(authRequest(session, 'GET', `${base(credentials.address)}/v2/company`))
      const name = textAt(page.body, 'company', 'name')?.trim()

      if (page.status < 200 || page.status >= 300 || !name) {
        return undefined
      }

      return name
    },
  },
  readSettings: () => ({}),
  verify: async (credentials) => ({
    settings: { client_id: credentials.account || at(credentials.settings, 'client_id') },
  }),
  call: async (context, tool, args) => {
    const session = context.credentials.session

    if (!session) {
      throw new ServiceError(SIGN_IN_FIRST)
    }

    return callTool(context, session, tool, args)
  },
}

function base(address: string): string {
  return address.replace(/\/+$/, '')
}

function clientId(settings: Settings): string {
  return textAt(settings, 'client_id') ?? ''
}

function locator(credentials: Credentials, path: string, entered: string): string {
  const id = entered.trim().replace(/\/+$/, '').split('/').pop() ?? ''

  return `${base(credentials.address)}/v2/${path}/${id}`
}

function tokenRequest(credentials: Credentials, body: [string, string][]): HttpRequest {
  return {
    url: `${base(credentials.address)}/v2/token_endpoint`,
    method: 'POST',
    headers: {
      authorization: basicAuth(clientId(credentials.settings), credentials.secret),
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(body).toString(),
  }
}

function sessionOf(body: unknown, access: string): ServiceSession {
  const lifetime = numberAt(body, 'expires_in') ?? 3600

  return {
    access,
    refresh: textAt(body, 'refresh_token') ?? null,
    expiresAt: new Date(Date.now() + lifetime * 1000),
  }
}

async function exchange(credentials: Credentials, body: [string, string][]): Promise<ServiceSession | null> {
  let reply: Reply

  try {
    reply = await send(tokenRequest(credentials, body))
  } catch {
    return null
  }

  if (!isSuccess(reply)) {
    return null
  }

  const access = textAt(reply.json, 'access_token')

  if (access === undefined) {
    return null
  }

  return sessionOf(reply.json, access)
}

function authRequest(session: string, method: string, url: string, jsonBody?: string): HttpRequest {
  const request: HttpRequest = {
    url,
    method,
    headers: { authorization: `Bearer ${session}`, accept: 'application/json', 'user-agent': 'Mycelium' },
  }

  if (jsonBody !== undefined) {
    request.headers = { ...request.headers, 'content-type': 'application/json' }
    request.body = jsonBody
  }

  return request
}

function nextPage(link: string | null): string | null {
  if (link === null) {
    return null
  }

  const part = link.split(',').find((entry) => entry.includes('rel="next"') || entry.includes("rel='next'"))

  if (part === undefined) {
    return null
  }

  const target = part.split(';')[0] ?? ''

  return target.trim().replace(/^<+/, '').replace(/>+$/, '')
}

type PageReply = { status: number; body: unknown; next: string | null }

async function sendPage(request: HttpRequest): Promise<PageReply> {
  let retries = 0
  let reply: Reply

  for (;;) {
    try {
      reply = await send(request)
    } catch (error) {
      if (error instanceof Unreachable) {
        throw new ServiceError(UNREACHABLE, 'address')
      }

      throw error
    }

    if (reply.status !== 429 || retries === MOST_RATE_LIMIT_RETRIES) {
      break
    }

    const raw = (reply.headers.get('retry-after') ?? '').trim()
    const parsed = /^\d+$/.test(raw) ? Number(raw) : Number.NaN
    const wait = Number.isNaN(parsed)
      ? DEFAULT_RETRY_AFTER_SECONDS
      : Math.min(parsed, MOST_RETRY_AFTER_SECONDS)

    await new Promise((resolve) => setTimeout(resolve, wait * 1000))
    retries += 1
  }

  const location = reply.headers.get('location')
  const body = reply.json

  if (location !== null && typeof body === 'object' && body !== null && !Array.isArray(body)) {
    const fields = body as Record<string, unknown>

    fields['location'] = location
  }

  return { status: reply.status, body, next: nextPage(reply.headers.get('link')) }
}

async function sendChecked(request: HttpRequest): Promise<PageReply> {
  const page = await sendPage(request)

  if (page.status === 401) {
    throw new SessionRefused()
  }

  if (page.status < 200 || page.status >= 300) {
    throw new ServiceError(complaint(page.status, page.body))
  }

  return page
}

function complaint(status: number, body: unknown): string {
  const errors = listAt(body, 'errors')
  const reason = textAt(errors[0], 'message') ?? `status ${status}`

  return `FreeAgent answered with an error: ${reason}`
}

function queryOf(args: unknown, bankTransactions: boolean, credentials: Credentials): string {
  const perPage = Math.min(Math.max(countAt(args, 'per_page') ?? DEFAULT_PER_PAGE, 1), MAX_PER_PAGE)
  const params = new URLSearchParams()

  params.append('per_page', String(perPage))

  for (const key of ['view', 'from_date', 'to_date']) {
    const value = trimmedAt(args, key)

    if (value !== undefined) {
      params.append(key, value)
    }
  }

  const page = countAt(args, 'page')

  if (page !== undefined) {
    params.append('page', String(page))
  }

  if (bankTransactions) {
    const account = trimmedAt(args, 'bank_account')

    if (account !== undefined) {
      params.append('bank_account', locator(credentials, 'bank_accounts', account))
    }
  }

  return params.toString()
}

function arrayField(body: unknown): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return null
  }

  for (const [key, value] of Object.entries(body)) {
    if (Array.isArray(value)) {
      return key
    }
  }

  return null
}

async function apiCall(
  credentials: Credentials,
  session: string,
  args: unknown,
  readOnly: boolean,
): Promise<ToolOutput> {
  let method = 'GET'

  if (readOnly) {
    refuseOtherMethods(args)
  } else {
    const given = textAt(args, 'method')?.toUpperCase()

    if (given === undefined || !API_METHODS.includes(given)) {
      throw new ServiceError(`Choose a method: ${API_METHODS.join(', ')}.`)
    }

    method = given
  }

  const path = textAt(args, 'path')
  const route = path === undefined ? null : ownRoute(credentials.address, 'v2/', path)

  if (route === null) {
    throw new ServiceError(
      'Give a path under /v2, such as bank_transaction_explanations, or a FreeAgent url. Do not use "..".',
    )
  }

  let url: URL

  try {
    url = new URL(`${base(credentials.address)}/v2/${route}`)
  } catch {
    throw new ServiceError('That path is not a FreeAgent address.')
  }

  const allPages = method === 'GET' && booleanAt(args, 'all_pages') === true
  const queryArgs = at(args, 'query')

  if (typeof queryArgs === 'object' && queryArgs !== null) {
    for (const [key, value] of Object.entries(queryArgs)) {
      url.searchParams.append(key, typeof value === 'string' ? value : JSON.stringify(value))
    }
  }

  if (allPages && !url.searchParams.has('per_page')) {
    url.searchParams.append('per_page', String(MAX_PER_PAGE))
  }

  const request = authRequest(session, method, url.toString())
  const bodyArg = at(args, 'body')

  if (bodyArg !== null && method !== 'GET') {
    request.headers = { ...request.headers, 'content-type': 'application/json' }
    request.body = JSON.stringify(bodyArg)
  }

  const first = await sendChecked(request)

  if (!allPages) {
    return { json: { status: first.status, body: first.body } }
  }

  const field = arrayField(first.body)

  if (field === null) {
    return { json: { status: first.status, body: first.body } }
  }

  const nextRoute = (next: string | null) =>
    next === null ? null : ownNextRoute(credentials.address, 'v2/', next, 'FreeAgent')
  const asked = url.search === '' ? '' : url.search.slice(1)
  const { rows, pages } = await allRows(
    { rows: listAt(first.body, field), next: nextRoute(first.next) },
    asked,
    async (nextPageRoute) => {
      const page = await sendChecked(
        authRequest(session, 'GET', `${base(credentials.address)}/v2/${nextPageRoute}`),
      )

      return { rows: listAt(page.body, field), next: nextRoute(page.next) }
    },
    (reason) => new ServiceError(reason),
  )

  return { json: { status: first.status, pages, rows: rows.length, body: { [field]: rows } } }
}

async function createDraftInvoice(
  credentials: Credentials,
  session: string,
  args: unknown,
): Promise<ToolOutput> {
  const contact = textAt(args, 'contact')
  const datedOn = textAt(args, 'dated_on')
  const items = listAt(args, 'items')

  if (contact === undefined || datedOn === undefined || items.length === 0) {
    throw new ServiceError('Give the contact, the invoice date and at least one item.')
  }

  const lines = items.map((item) => {
    const line: Record<string, unknown> = {
      description: at(item, 'description'),
      price: String(numberAt(item, 'price') ?? 0),
      quantity: String(numberAt(item, 'quantity') ?? 1),
    }
    const kind = textAt(item, 'item_type')

    if (kind !== undefined && kind !== '') {
      line['item_type'] = kind
    }

    return line
  })
  const invoice: Record<string, unknown> = {
    contact: locator(credentials, 'contacts', contact),
    dated_on: datedOn,
    payment_terms_in_days: countAt(args, 'payment_terms_in_days') ?? DEFAULT_PAYMENT_TERMS_IN_DAYS,
    invoice_items: lines,
  }
  const reference = textAt(args, 'reference')

  if (reference !== undefined && reference !== '') {
    invoice['reference'] = reference
  }

  const page = await sendChecked(
    authRequest(session, 'POST', `${base(credentials.address)}/v2/invoices`, JSON.stringify({ invoice })),
  )

  return {
    json: {
      created: true,
      status: textAt(page.body, 'invoice', 'status') ?? 'Draft',
      url: textAt(page.body, 'location') ?? at(page.body, 'invoice', 'url'),
    },
  }
}

async function createExpense(credentials: Credentials, session: string, args: unknown): Promise<ToolOutput> {
  const category = textAt(args, 'category')
  const datedOn = textAt(args, 'dated_on')
  const grossValue = numberAt(args, 'gross_value')

  if (category === undefined || datedOn === undefined || grossValue === undefined) {
    throw new ServiceError('Give the category, the date and the gross value.')
  }

  const me = await sendChecked(authRequest(session, 'GET', `${base(credentials.address)}/v2/users/me`))
  const expense: Record<string, unknown> = {
    user: at(me.body, 'user', 'url'),
    category: locator(credentials, 'categories', category),
    dated_on: datedOn,
    gross_value: String(grossValue),
  }
  const description = textAt(args, 'description')

  if (description !== undefined && description !== '') {
    expense['description'] = description
  }

  const page = await sendChecked(
    authRequest(session, 'POST', `${base(credentials.address)}/v2/expenses`, JSON.stringify({ expense })),
  )

  return {
    json: { created: true, url: textAt(page.body, 'location') ?? at(page.body, 'expense', 'url') },
  }
}

async function callTool(
  context: CallContext,
  session: string,
  tool: string,
  args: unknown,
): Promise<ToolOutput> {
  const credentials = context.credentials
  const listed = RESOURCES.find((resource) => resource.list === tool)

  if (listed) {
    if (listed.path === 'bank_transactions' && trimmedAt(args, 'bank_account') === undefined) {
      throw new ServiceError('Give the bank account in bank_account.')
    }

    const query = queryOf(args, listed.path === 'bank_transactions', credentials)
    const page = await sendChecked(
      authRequest(session, 'GET', `${base(credentials.address)}/v2/${listed.path}?${query}`),
    )

    return { json: at(page.body, listed.path) }
  }

  const resource = RESOURCES.find((each) => each.get === tool)

  if (resource) {
    const id = trimmedAt(args, 'id')

    if (id === undefined) {
      throw new ServiceError(`Give the ${resource.noun}'s id in id.`)
    }

    const page = await sendChecked(authRequest(session, 'GET', locator(credentials, resource.path, id)))

    return { json: at(page.body, resource.singular) }
  }

  switch (tool) {
    case API:
      return apiCall(credentials, session, args, false)
    case API_READ:
      return apiCall(credentials, session, args, true)
    case 'create_draft_invoice':
      return createDraftInvoice(credentials, session, args)
    case 'create_expense':
      return createExpense(credentials, session, args)
    default:
      throw new ServiceError(`FreeAgent has no tool called ${tool}.`)
  }
}
