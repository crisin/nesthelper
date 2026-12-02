import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { UpdateSongLyricsDto } from './dto/update-song-lyrics.dto';
import { UpdateTimestampsDto } from './dto/update-timestamps.dto';
import { UpdateLyricsStatusDto } from './dto/update-lyrics-status.dto';
import { SongLyricsService } from './song-lyrics.service';
import { TranslationService } from './translation.service';

type AuthedRequest = { user: { id: string } };

@Controller('songs')
@UseGuards(JwtAuthGuard)
export class SongLyricsController {
  constructor(
    private readonly service: SongLyricsService,
    private readonly translations: TranslationService,
  ) {}

  // Declared before the `:spotifyId` routes — Nest matches in declaration
  // order, and a literal segment must not be shadowed by a parameter.

  /** GET /songs/lyrics/lrclib-batch — how many songs still have no lyrics */
  @Get('lyrics/lrclib-batch')
  lrclibBatchStatus(@Req() req: AuthedRequest) {
    return this.service.lrclibBatchStatus(req.user.id);
  }

  /** POST /songs/lyrics/lrclib-batch — look up and save the next batch */
  @Post('lyrics/lrclib-batch')
  lrclibBatch(@Req() req: AuthedRequest) {
    return this.service.lrclibBatch(req.user.id);
  }

  /** GET /songs/:spotifyId/lyrics */
  @Get(':spotifyId/lyrics')
  get(@Param('spotifyId') spotifyId: string) {
    return this.service.get(spotifyId);
  }

  /** GET /songs/:spotifyId/lyrics/lrclib-preview — fetch LRCLib suggestion without saving */
  @Get(':spotifyId/lyrics/lrclib-preview')
  lrclibPreview(@Param('spotifyId') spotifyId: string) {
    return this.service.lrclibPreview(spotifyId);
  }

  /** GET /songs/:spotifyId/lyrics/translation?lang=de — cached translation, if any */
  @Get(':spotifyId/lyrics/translation')
  async getTranslation(
    @Param('spotifyId') spotifyId: string,
    @Query('lang') lang = 'de',
  ) {
    return {
      provider: this.translations.provider,
      translation: await this.translations.get(spotifyId, lang),
    };
  }

  /** POST /songs/:spotifyId/lyrics/translation — translate (or redo with `force`) */
  @Post(':spotifyId/lyrics/translation')
  @HttpCode(HttpStatus.OK)
  async translate(
    @Param('spotifyId') spotifyId: string,
    @Body() body: { lang?: string; force?: boolean } = {},
  ) {
    return {
      provider: this.translations.provider,
      translation: await this.translations.create(
        spotifyId,
        typeof body?.lang === 'string' ? body.lang : 'de',
        body?.force === true,
      ),
    };
  }

  /** PUT /songs/:spotifyId/lyrics */
  @Put(':spotifyId/lyrics')
  upsert(
    @Req() req: AuthedRequest,
    @Param('spotifyId') spotifyId: string,
    @Body() dto: UpdateSongLyricsDto,
  ) {
    return this.service.upsert(
      req.user.id,
      spotifyId,
      dto.rawText,
      dto.version,
      dto.source,
      dto.sections,
      dto.lines,
      dto.lrclibMatch,
    );
  }

  /** POST /songs/:spotifyId/lyrics/restore/:version */
  @Post(':spotifyId/lyrics/restore/:version')
  restore(
    @Req() req: AuthedRequest,
    @Param('spotifyId') spotifyId: string,
    @Param('version', ParseIntPipe) version: number,
  ) {
    return this.service.restoreVersion(req.user.id, spotifyId, version);
  }

  /** POST /songs/:spotifyId/lyrics/fetch — trigger BullMQ fetch */
  @Post(':spotifyId/lyrics/fetch')
  @HttpCode(HttpStatus.ACCEPTED)
  enqueueFetch(@Param('spotifyId') spotifyId: string) {
    return this.service.enqueueFetch(spotifyId);
  }

  /** PATCH /songs/:spotifyId/lyrics/timestamps — update only timestamps, no version bump */
  @Patch(':spotifyId/lyrics/timestamps')
  @HttpCode(HttpStatus.OK)
  updateTimestamps(
    @Param('spotifyId') spotifyId: string,
    @Body() dto: UpdateTimestampsDto,
  ) {
    return this.service.updateTimestamps(spotifyId, dto.lines);
  }

  /** PATCH /songs/:spotifyId/lyrics/status — update lyrics status (no version bump) */
  @Patch(':spotifyId/lyrics/status')
  @HttpCode(HttpStatus.OK)
  updateStatus(
    @Param('spotifyId') spotifyId: string,
    @Body() dto: UpdateLyricsStatusDto,
  ) {
    return this.service.updateStatus(spotifyId, dto.status);
  }
}
