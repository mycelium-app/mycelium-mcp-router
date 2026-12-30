import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common'
import type { Request } from 'express'

import { signInRequired } from '../common/problem.js'

export type Person = { ownerId: string; name: string }

export type RequestWithPerson = Request & { person?: Person }

export const IS_PUBLIC = 'IS_PUBLIC'

export const Public = () => SetMetadata(IS_PUBLIC, true)

export const CurrentPerson = createParamDecorator((_: unknown, context: ExecutionContext): Person => {
  const person = context.switchToHttp().getRequest<RequestWithPerson>().person

  if (!person) {
    throw signInRequired()
  }

  return person
})
