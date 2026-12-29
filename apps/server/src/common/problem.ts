import { HttpException } from '@nestjs/common'

export type FieldError = { field: string; message: string }

export class Problem extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    readonly detail: string,
    readonly errors?: FieldError[],
  ) {
    super(detail, status)
  }
}

export function badRequest(code: string, detail: string, errors?: FieldError[]): Problem {
  return new Problem(400, code, detail, errors)
}

export function signInRequired(): Problem {
  return new Problem(401, 'sign_in_required', 'Sign in to continue.')
}

export function forbidden(code: string, detail: string): Problem {
  return new Problem(403, code, detail)
}

export function notFound(what: string): Problem {
  return new Problem(404, 'not_found', `${what} does not exist, or you do not have access to it.`)
}

export function conflict(code: string, detail: string, errors?: FieldError[]): Problem {
  return new Problem(409, code, detail, errors)
}

export function unavailable(code: string, detail: string): Problem {
  return new Problem(503, code, detail)
}
