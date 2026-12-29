import { Module } from '@nestjs/common'
import { APP_FILTER, APP_PIPE } from '@nestjs/core'

import { AccountsController } from './accounts/accounts.controller.js'
import { AccountsRepository } from './accounts/accounts.repository.js'
import { AccountsService } from './accounts/accounts.service.js'
import { SealingService } from './accounts/sealing.js'
import { BootService, MIGRATIONS } from './boot/boot.service.js'
import { HealthController } from './boot/health.controller.js'
import { CLOCK, systemClock } from './common/clock.js'
import { ProblemFilter } from './common/problem.filter.js'
import { createValidationPipe } from './common/validation.js'
import { CONFIG, type Config, loadConfig } from './config/config.js'
import { createDb, DB } from './db/database.js'
import { migrations } from './db/migrations.js'
import { McpController } from './mcp/mcp.controller.js'
import { McpService } from './mcp/mcp.service.js'
import { MentionsController } from './mentions/mentions.controller.js'
import { MentionsGateway } from './mentions/mentions.gateway.js'
import { MentionsRepository } from './mentions/mentions.repository.js'
import { MentionsService } from './mentions/mentions.service.js'
import { ListenersService } from './mentions/listeners.service.js'
import { RuntimeService } from './runtime/runtime.service.js'
import { UsedCallsRepository } from './runtime/used-calls.repository.js'
import { SERVICES, services } from './services/services.js'

@Module({
  controllers: [HealthController, AccountsController, MentionsController, McpController],
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig(process.env) },
    { provide: CLOCK, useValue: systemClock },
    { provide: DB, useFactory: (config: Config) => createDb(config.databaseUrl), inject: [CONFIG] },
    { provide: MIGRATIONS, useValue: migrations },
    { provide: SERVICES, useValue: services },
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: APP_PIPE, useFactory: createValidationPipe },
    BootService,
    UsedCallsRepository,
    RuntimeService,
    SealingService,
    AccountsRepository,
    AccountsService,
    MentionsRepository,
    MentionsService,
    MentionsGateway,
    ListenersService,
    McpService,
  ],
})
export class AppModule {}
