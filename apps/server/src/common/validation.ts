import { StandardSchemaValidationPipe } from '@nestjs/common'

import { badRequest } from './problem.js'

export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    exceptionFactory: (issues) => {
      const errors = issues.map((issue) => ({
        field: (issue.path ?? []).map((part) => String(typeof part === 'object' ? part.key : part)).join('.'),
        message: issue.message,
      }))
      const fields = [...new Set(errors.map((error) => error.field).filter(Boolean))].join(', ')

      return badRequest(
        'invalid_request',
        fields ? `Correct these fields: ${fields}.` : 'Correct the request.',
        errors,
      )
    },
  })
}
