import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** One heard line of a take, as stored in `LyricsTake.lines`. */
export type TakeLine = {
  text: string;
  startMs: number;
  endMs: number;
  repeat: boolean;
};

/** What the song already has — decides what a take can be used for. */
export type SongLyricsState = 'none' | 'text' | 'synced';

const TAKE_SELECT = {
  id: true,
  source: true,
  recordedAt: true,
  clock: true,
  durationMs: true,
  heardMs: true,
  fromMs: true,
  toMs: true,
  engine: true,
  lines: true,
  reviewedAt: true,
  createdAt: true,
} satisfies Prisma.LyricsTakeSelect;

/** The song a take belongs to, with just enough of its lyrics to tell what
 *  it already has. */
const SONG_SELECT = {
  spotifyId: true,
  title: true,
  artist: true,
  imgUrl: true,
  lyrics: {
    select: {
      rawText: true,
      lines: {
        where: { timestampMs: { not: null } },
        select: { id: true },
        take: 1,
      },
    },
  },
} satisfies Prisma.SongSelect;

type SongRow = Prisma.SongGetPayload<{ select: typeof SONG_SELECT }>;

type TakeRow = Prisma.LyricsTakeGetPayload<{ select: typeof TAKE_SELECT }>;

export type TakeDetail = Omit<TakeRow, 'lines'> & { lines: TakeLine[] };

type TakeSong = {
  song: {
    spotifyId: string;
    title: string;
    artist: string;
    imgUrl: string | null;
  };
  songLyrics: SongLyricsState;
};

export type TakeListItem = Omit<TakeRow, 'lines'> & {
  lineCount: number;
} & TakeSong;

/** One take for the inbox: its lines and the song it belongs to. */
export type TakeWithSong = TakeDetail & TakeSong;

function songOf({ lyrics, ...song }: SongRow): TakeSong {
  return {
    song,
    songLyrics: !lyrics?.rawText.trim()
      ? 'none'
      : lyrics.lines.length > 0
        ? 'synced'
        : 'text',
  };
}

function linesOf(row: TakeRow): TakeLine[] {
  return row.lines as unknown as TakeLine[];
}

/**
 * Takes — what vizzy heard while a song played — on the reading side: the
 * user looks at them, turns one into a lyrics draft (the frontend does that
 * through the normal lyrics endpoints) and throws them away. Always the
 * caller's own takes only.
 */
@Injectable()
export class LyricsTakesService {
  constructor(private readonly prisma: PrismaService) {}

  /** All own takes, newest first, without their lines. */
  async list(userId: string): Promise<TakeListItem[]> {
    const rows = await this.prisma.lyricsTake.findMany({
      where: { userId },
      orderBy: { recordedAt: 'desc' },
      take: 200,
      select: { ...TAKE_SELECT, song: { select: SONG_SELECT } },
    });
    return rows.map(({ lines, song, ...take }) => ({
      ...take,
      lineCount: (lines as unknown as TakeLine[]).length,
      ...songOf(song),
    }));
  }

  /** One own take with its lines and its song — the inbox's detail view. */
  async one(userId: string, id: string): Promise<TakeWithSong> {
    const row = await this.prisma.lyricsTake.findFirst({
      where: { id, userId },
      select: { ...TAKE_SELECT, song: { select: SONG_SELECT } },
    });
    if (!row) throw new NotFoundException('Take not found');
    const { song, ...take } = row;
    return { ...take, lines: linesOf(take), ...songOf(song) };
  }

  /** Marks a take as gone through ("erledigt"), or puts it back. */
  async setReviewed(
    userId: string,
    id: string,
    reviewed: boolean,
  ): Promise<{ id: string; reviewedAt: Date | null }> {
    const reviewedAt = reviewed ? new Date() : null;
    const { count } = await this.prisma.lyricsTake.updateMany({
      where: { id, userId },
      data: { reviewedAt },
    });
    if (count === 0) throw new NotFoundException('Take not found');
    return { id, reviewedAt };
  }

  /** Own takes of one song, newest first, with their lines. */
  async forSong(userId: string, spotifyId: string): Promise<TakeDetail[]> {
    const rows = await this.prisma.lyricsTake.findMany({
      where: { userId, song: { spotifyId } },
      orderBy: { recordedAt: 'desc' },
      select: TAKE_SELECT,
    });
    return rows.map((r) => ({ ...r, lines: linesOf(r) }));
  }

  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.lyricsTake.deleteMany({
      where: { id, userId },
    });
    if (count === 0) throw new NotFoundException('Take not found');
  }
}
