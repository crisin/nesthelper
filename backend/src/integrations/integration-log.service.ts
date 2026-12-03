import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export type IntegrationEventKind = 'ping' | 'song' | 'take';

/** What was asked and what came back, as stored in `IntegrationEvent.detail`. */
export type IntegrationEventDetail = {
  spotifyId?: string | null;
  title?: string | null;
  artist?: string | null;
  /** song lookup: did vizzy ask with a Spotify id (false: by title only) */
  byId?: boolean;
  /** song lookup: does Lyrics Helper know the song */
  found?: boolean;
  /** song lookup: lines sent back · take: lines taken in */
  lines?: number;
  /** song lookup: how many of those lines carry a time */
  timedLines?: number;
  /** song lookup: tags sent back */
  tags?: number;
  /** take: false when it replaced the same take sent before */
  created?: boolean;
  takeId?: string;
  /** take: "id", or how a take without one found its song */
  matchedBy?: string;
  /** take: what vizzy said about itself */
  clock?: string;
  heardMs?: number;
  durationMs?: number | null;
  /** why the call failed */
  error?: string;
};

const EVENT_SELECT = {
  id: true,
  source: true,
  kind: true,
  status: true,
  ms: true,
  detail: true,
  createdAt: true,
} satisfies Prisma.IntegrationEventSelect;

type EventRow = Prisma.IntegrationEventGetPayload<{
  select: typeof EVENT_SELECT;
}>;

export type IntegrationEventItem = Omit<EventRow, 'detail'> & {
  detail: IntegrationEventDetail;
};

/** events kept per user; older ones go when new ones arrive */
export const EVENTS_KEPT = 300;
/** events one request hands out */
const EVENTS_LISTED = 150;

/**
 * The sync log: every call vizzy makes with an API token, and how it ended.
 * It is there to answer "did that take arrive, and if not, why" — so writing
 * to it must never be the reason a call fails.
 */
@Injectable()
export class IntegrationLogService {
  private readonly logger = new Logger(IntegrationLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(
    userId: string,
    event: {
      kind: IntegrationEventKind;
      status: number;
      ms: number;
      detail: IntegrationEventDetail;
    },
  ): Promise<void> {
    try {
      await this.prisma.integrationEvent.create({
        data: {
          userId,
          source: 'vizzy',
          kind: event.kind,
          status: event.status,
          ms: event.ms,
          detail: event.detail as object,
        },
      });
      // the first one past the limit, and everything older than it
      const [cut] = await this.prisma.integrationEvent.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        skip: EVENTS_KEPT,
        take: 1,
        select: { createdAt: true },
      });
      if (cut) {
        await this.prisma.integrationEvent.deleteMany({
          where: { userId, createdAt: { lte: cut.createdAt } },
        });
      }
    } catch (err) {
      this.logger.warn(`could not write the sync log: ${String(err)}`);
    }
  }

  /** Own events, newest first. */
  async list(userId: string): Promise<IntegrationEventItem[]> {
    const rows = await this.prisma.integrationEvent.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: EVENTS_LISTED,
      select: EVENT_SELECT,
    });
    return rows.map((r) => ({
      ...r,
      detail: r.detail as unknown as IntegrationEventDetail,
    }));
  }

  async clear(userId: string): Promise<void> {
    await this.prisma.integrationEvent.deleteMany({ where: { userId } });
  }
}
