type FieldError = { field: string; message: string }
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly errors: FieldError[] = [],
  ) {
    super(message)
  }
}

export function signIn(): void {
  const next = location.pathname + location.search
  location.assign(`/api/auth/sign-in?next=${encodeURIComponent(next)}`)
}

export const session = { ended: (): void => undefined }

async function send(method: Method, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }

  if (body !== undefined) {
    init.body = JSON.stringify(body)
    init.headers = { 'Content-Type': 'application/json' }
  }

  const response = await fetch(path, init).catch(() => {
    throw new ApiError(0, 'offline', 'The router cannot be reached. Check your connection.')
  })

  if (response.ok) {
    return response
  }

  if (response.status === 401) {
    session.ended()
  }

  const problem = (await response.json().catch(() => ({}))) as {
    code?: string
    message?: string
    errors?: FieldError[]
  }

  throw new ApiError(
    response.status,
    problem.code ?? 'server_error',
    problem.message ?? 'The server failed to answer. Try again in a minute.',
    problem.errors,
  )
}

async function json<Result>(method: Method, path: string, body?: unknown): Promise<Result> {
  const response = await send(method, path, body)
  const text = await response.text()

  return (text ? JSON.parse(text) : undefined) as Result
}

export const api = {
  get: <Result>(path: string) => json<Result>('GET', path),
  post: <Result>(path: string, body?: unknown) => json<Result>('POST', path, body),
  put: <Result>(path: string, body: unknown) => json<Result>('PUT', path, body),
  patch: <Result>(path: string, body: unknown) => json<Result>('PATCH', path, body),
  delete: (path: string) => json<void>('DELETE', path),
}

export function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something in the app failed. Reload the page.'
}
