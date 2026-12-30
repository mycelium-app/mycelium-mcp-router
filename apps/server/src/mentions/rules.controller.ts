import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common'

import { CurrentPerson, type Person } from '../auth/actor.js'
import { ACCOUNTS_PATH } from '../constants.js'
import { type Rule, type RuleEntry, ruleEntry, type RuleOrder, ruleOrder } from './rules.schemas.js'
import { RulesService } from './rules.service.js'

@Controller(`${ACCOUNTS_PATH}/:id/rules`)
export class RulesController {
  constructor(@Inject(RulesService) private readonly rules: RulesService) {}

  @Post()
  create(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: ruleEntry }) body: RuleEntry,
  ): Promise<Rule> {
    return this.rules.create(person.ownerId, id, body)
  }

  @Get()
  list(@CurrentPerson() person: Person, @Param('id', ParseUUIDPipe) id: string): Promise<Rule[]> {
    return this.rules.list(person.ownerId, id)
  }

  @Put('order')
  @HttpCode(204)
  reorder(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
    @Body({ schema: ruleOrder }) { ids }: RuleOrder,
  ): Promise<void> {
    return this.rules.reorder(person.ownerId, id, ids)
  }

  @Put(':rule')
  update(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rule', ParseUUIDPipe) rule: string,
    @Body({ schema: ruleEntry }) body: RuleEntry,
  ): Promise<Rule> {
    return this.rules.update(person.ownerId, id, rule, body)
  }

  @Delete(':rule')
  @HttpCode(204)
  delete(
    @CurrentPerson() person: Person,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('rule', ParseUUIDPipe) rule: string,
  ): Promise<void> {
    return this.rules.delete(person.ownerId, id, rule)
  }
}
