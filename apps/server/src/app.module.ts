import { Module } from '@nestjs/common'
import { APP_FILTER, APP_GUARD, APP_PIPE } from '@nestjs/core'

import { AccountChanges } from './accounts/account-changes.js'
import { AccountsController } from './accounts/accounts.controller.js'
import { AccountsRepository } from './accounts/accounts.repository.js'
import { AccountsService } from './accounts/accounts.service.js'
import { ExpiryService } from './accounts/expiry.service.js'
import { SealingService } from './accounts/sealing.js'
import { AppsController } from './apps/apps.controller.js'
import { AppsRepository } from './apps/apps.repository.js'
import { AppsService } from './apps/apps.service.js'
import { AuthController } from './auth/auth.controller.js'
import { AuthGuard } from './auth/auth.guard.js'
import { AuthService } from './auth/auth.service.js'
import { PeopleRepository } from './auth/people.repository.js'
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
import { RulesController } from './mentions/rules.controller.js'
import { RulesRepository } from './mentions/rules.repository.js'
import { RulesService } from './mentions/rules.service.js'
import { OauthController } from './oauth/oauth.controller.js'
import { OauthRepository } from './oauth/oauth.repository.js'
import { OauthService } from './oauth/oauth.service.js'
import { SERVICES, services } from './services/services.js'

@Module({
  controllers: [
    HealthController,
    AuthController,
    AccountsController,
    AppsController,
    MentionsController,
    RulesController,
    McpController,
    OauthController,
  ],
  providers: [
    { provide: CONFIG, useFactory: () => loadConfig(process.env) },
    { provide: CLOCK, useValue: systemClock },
    { provide: DB, useFactory: (config: Config) => createDb(config.databaseUrl), inject: [CONFIG] },
    { provide: MIGRATIONS, useValue: migrations },
    { provide: SERVICES, useValue: services },
    { provide: APP_FILTER, useClass: ProblemFilter },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_PIPE, useFactory: createValidationPipe },
    BootService,
    PeopleRepository,
    AuthService,
    SealingService,
    AccountsRepository,
    AccountsService,
    AccountChanges,
    ExpiryService,
    AppsRepository,
    AppsService,
    OauthRepository,
    OauthService,
    MentionsRepository,
    RulesRepository,
    RulesService,
    MentionsService,
    MentionsGateway,
    ListenersService,
    McpService,
  ],
})
export class AppModule {}
