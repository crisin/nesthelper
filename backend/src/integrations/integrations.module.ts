import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ApiTokenGuard } from './api-token.guard';
import { ApiTokensService } from './api-tokens.service';
import { IntegrationLogService } from './integration-log.service';
import {
  ApiTokensController,
  IntegrationEventsController,
  VizzyController,
} from './integrations.controller';
import { VizzyLogInterceptor } from './vizzy-log.interceptor';
import { VizzyService } from './vizzy.service';
import { VizzyTakesService } from './vizzy-takes.service';

/**
 * Personal API tokens and the endpoints local tools use with them
 * (currently vizzy: tags / mood / lyric sections of the song it plays, and
 * the takes it sends back).
 */
@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [
    ApiTokensController,
    IntegrationEventsController,
    VizzyController,
  ],
  providers: [
    ApiTokensService,
    ApiTokenGuard,
    IntegrationLogService,
    VizzyLogInterceptor,
    VizzyService,
    VizzyTakesService,
  ],
})
export class IntegrationsModule {}
