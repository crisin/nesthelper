import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { ApiTokenGuard } from '../integrations/api-token.guard';
import { CreateListDto } from './dto/create-list.dto';
import { SyncDto } from './dto/sync.dto';
import { TikkyListGuard } from './tikky-list.guard';
import type { TikkyListRequest } from './tikky-list.guard';
import {
  THROTTLE_CREATE_LIMIT,
  THROTTLE_SYNC_LIMIT,
  THROTTLE_TTL_MS,
} from './tikky-sync.constants';
import { TikkySyncService } from './tikky-sync.service';
import type {
  TikkyListCreated,
  TikkyListInfo,
  TikkySyncResult,
} from './tikky-sync.service';

type AuthedRequest = { user: { id: string } };

/**
 * Sync endpoint of the Tikky Takka app (a separate project).
 *
 * No JwtAuthGuard here — a deliberate exception to the rule in CLAUDE.md:
 * the caller is an app, not this frontend. The owner of a list authenticates
 * with a personal API token (ApiTokenGuard, same user scoping as the JWT);
 * members have no account and authenticate with the list token
 * (TikkyListGuard). The server only ever sees ciphertext.
 */
@Controller('tikky/v1/lists')
@UseGuards(ThrottlerGuard)
export class TikkySyncController {
  constructor(private readonly service: TikkySyncService) {}

  @Get()
  @UseGuards(ApiTokenGuard)
  list(@Req() req: AuthedRequest): Promise<TikkyListInfo[]> {
    return this.service.listLists(req.user.id);
  }

  @Put(':listId')
  @Throttle({ default: { limit: THROTTLE_CREATE_LIMIT, ttl: THROTTLE_TTL_MS } })
  @UseGuards(ApiTokenGuard)
  create(
    @Req() req: AuthedRequest,
    @Param('listId', ParseUUIDPipe) listId: string,
    @Body() dto: CreateListDto,
  ): Promise<TikkyListCreated> {
    return this.service.createList(req.user.id, listId, dto.tokenHash);
  }

  @Delete(':listId')
  @HttpCode(204)
  @UseGuards(ApiTokenGuard)
  async remove(
    @Req() req: AuthedRequest,
    @Param('listId') listId: string,
  ): Promise<void> {
    await this.service.deleteList(req.user.id, listId);
  }

  @Post(':listId/sync')
  @HttpCode(200)
  @Throttle({ default: { limit: THROTTLE_SYNC_LIMIT, ttl: THROTTLE_TTL_MS } })
  @UseGuards(TikkyListGuard)
  sync(
    @Req() req: TikkyListRequest,
    @Body() dto: SyncDto,
  ): Promise<TikkySyncResult> {
    // Set by TikkyListGuard; the route cannot be reached without it.
    return this.service.sync(req.tikkyListId ?? '', dto);
  }
}
