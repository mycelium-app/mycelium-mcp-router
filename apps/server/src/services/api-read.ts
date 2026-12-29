import { at, textAt } from '../common/values.js'
import { ServiceError } from './service.js'

const METHOD_OVERRIDES = ['_method', 'method_override', 'x-http-method-override', 'x-method-override']

export function refuseOtherMethods(args: unknown): void {
  const method = textAt(args, 'method')

  if (method !== undefined && method.toUpperCase() !== 'GET') {
    throw new ServiceError('api_read always sends GET. Use api to choose another method.')
  }

  const path = textAt(args, 'path') ?? ''
  const mark = path.indexOf('?')
  const inPath = mark < 0 ? [] : [...new URLSearchParams(path.slice(mark + 1)).keys()]
  const override = [...inPath, ...Object.keys(at(args, 'query') ?? {})].find((key) =>
    METHOD_OVERRIDES.includes(key.trim().toLowerCase()),
  )

  if (override !== undefined) {
    throw new ServiceError(
      `api_read always sends GET, so it must not set ${override}. Use api to choose another method.`,
    )
  }
}
