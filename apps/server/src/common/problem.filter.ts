import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common'
import type { Response } from 'express'

import { Problem } from './problem.js'

type Body = { code: string; message: string; errors?: Problem['errors'] }

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http')

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>()

    if (response.headersSent) {
      response.end()

      return
    }

    const { status, body } = this.describe(exception)
    response.status(status).json(body)
  }

  private describe(exception: unknown): { status: number; body: Body } {
    if (exception instanceof Problem) {
      return {
        status: exception.getStatus(),
        body: { code: exception.code, message: exception.detail, errors: exception.errors },
      }
    }

    const status = clientErrorStatus(exception)

    if (status === 413) {
      return {
        status,
        body: { code: 'too_large', message: 'The request is too large. Send a smaller file.' },
      }
    }

    if (status === 404) {
      return { status, body: { code: 'not_found', message: 'This address does not exist. Check the link.' } }
    }

    if (status) {
      return {
        status,
        body: { code: 'bad_request', message: 'The request could not be read. Check its format.' },
      }
    }

    this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception))

    return {
      status: 500,
      body: { code: 'server_error', message: 'The server failed to answer. Try again in a minute.' },
    }
  }
}

function clientErrorStatus(exception: unknown): number | undefined {
  if (exception instanceof HttpException) {
    return exception.getStatus() < 500 ? exception.getStatus() : undefined
  }

  const status =
    typeof exception === 'object' && exception !== null && 'status' in exception ? exception.status : 0

  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined
}
