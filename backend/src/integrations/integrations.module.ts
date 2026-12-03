import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SpotifyModule } from '../spotify/spotify.module';
import { ApiTokenGuard } from './api-token.guard';
import { ApiTokensService } from './api-tokens.service';
import { FeedbackService } from './feedback.service';
import { IntegrationLogService } from './integration-log.service';
import { TakeSongResolver } from './take-song.resolver';
import {
  ApiTokensController,
  FeedbackController,
  IntegrationEventsController,
  VizzyController,
} from './integrations.controller';
import { VizzyLogInterceptor } from './vizzy-log.interceptor';
import { VizzyService } from './vizzy.service';
import { VizzyTakesService } from './vizzy-takes.service';

/**
 * Personal API tokens and the endpoints local tools use with them
 * (currently vizzy: tags / mood / lyric sections of the song it plays, and
 * the takes it sends back; the feedback pull script: bugs and wishes).
 */
@Module({
  imports: [PrismaModule, AuthModule, SpotifyModule],
  controllers: [
    ApiTokensController,
    FeedbackController,
    IntegrationEventsController,
    VizzyController,
  ],
  providers: [
    ApiTokensService,
    ApiTokenGuard,
    FeedbackService,
    IntegrationLogService,
    TakeSongResolver,
    VizzyLogInterceptor,
    VizzyService,
    VizzyTakesService,
  ],
  // For modules whose routes are called with a personal API token too
  // (tikky-sync).
  exports: [ApiTokenGuard, ApiTokensService],
})
export class IntegrationsModule {}
