import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { IntegrationsModule } from '../integrations/integrations.module';
import { PrismaModule } from '../prisma/prisma.module';
import { TikkyListGuard } from './tikky-list.guard';
import { THROTTLE_SYNC_LIMIT, THROTTLE_TTL_MS } from './tikky-sync.constants';
import { TikkySyncController } from './tikky-sync.controller';
import { TikkySyncService } from './tikky-sync.service';

/**
 * Storage for the encrypted records of shared Tikky Takka lists
 * (TIKKY_SYNC_PLAN.md). Touches no other table or route. The throttler is
 * only applied by this module's controller; nothing else in the backend is
 * rate limited.
 */
@Module({
  imports: [
    PrismaModule,
    IntegrationsModule,
    ThrottlerModule.forRoot([
      { ttl: THROTTLE_TTL_MS, limit: THROTTLE_SYNC_LIMIT },
    ]),
  ],
  controllers: [TikkySyncController],
  providers: [TikkySyncService, TikkyListGuard],
})
export class TikkySyncModule {}
