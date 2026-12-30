import { Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe } from '@nestjs/common'

import { CurrentPerson, type Person } from '../auth/actor.js'
import { AppsService } from './apps.service.js'
import type { ConnectedApp } from './apps.schemas.js'

@Controller('api/apps')
export class AppsController {
  constructor(@Inject(AppsService) private readonly apps: AppsService) {}

  @Get()
  list(@CurrentPerson() person: Person): Promise<ConnectedApp[]> {
    return this.apps.list(person.ownerId)
  }

  @Delete(':id')
  @HttpCode(204)
  disconnect(@CurrentPerson() person: Person, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.apps.disconnect(person.ownerId, id)
  }
}
