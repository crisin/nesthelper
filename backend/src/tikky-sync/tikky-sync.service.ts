import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { PushRecordDto, SyncDto } from './dto/sync.dto';
import {
  MAX_LISTS_PER_USER,
  MAX_RECORDS_PER_LIST,
  PULL_PAGE_SIZE,
  STALE_AFTER_DAYS,
} from './tikky-sync.constants';

export type TikkyListCreated = { id: string; head: number; createdAt: Date };

export type TikkyListInfo = {
  id: string;
  head: number;
  records: number;
  createdAt: Date;
  lastSyncAt: Date;
};

export type TikkyRecordOut = {
  key: string;
  rev: number;
  seq: number;
  blob: string;
};

export type TikkySyncResult = {
  head: number;
  records: TikkyRecordOut[];
  more: boolean;
};

const CREATED_SELECT = {
  id: true,
  head: true,
  createdAt: true,
} satisfies Prisma.TikkyListSelect;

/**
 * A dumb store for the encrypted records of shared Tikky Takka lists. It
 * keeps the newest version of each record and numbers accepted changes per
 * list (`seq`) so a device can ask for "everything since X". It never reads
 * a blob and never merges; that happens on the devices.
 */
@Injectable()
export class TikkySyncService {
  private readonly logger = new Logger(TikkySyncService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Idempotent: repeating the call with the same owner and hash changes nothing. */
  async createList(
    ownerId: string,
    id: string,
    tokenHash: string,
  ): Promise<TikkyListCreated> {
    const hash = tokenHash.toLowerCase();
    const existing = await this.prisma.tikkyList.findUnique({
      where: { id },
      select: { ...CREATED_SELECT, ownerId: true, tokenHash: true },
    });
    if (existing) {
      if (existing.ownerId !== ownerId || existing.tokenHash !== hash) {
        throw new ConflictException({
          statusCode: 409,
          code: 'TIKKY_LIST_EXISTS',
          message: 'A list with this id already exists',
        });
      }
      return {
        id: existing.id,
        head: existing.head,
        createdAt: existing.createdAt,
      };
    }

    const owned = await this.prisma.tikkyList.count({ where: { ownerId } });
    if (owned >= MAX_LISTS_PER_USER) {
      throw new ConflictException({
        statusCode: 409,
        code: 'TIKKY_LIST_LIMIT',
        message: `No more than ${MAX_LISTS_PER_USER} lists per account`,
      });
    }
    // Two creates of the same id racing each other end in P2002, which the
    // exception filter already answers with 409.
    return this.prisma.tikkyList.create({
      data: { id, ownerId, tokenHash: hash },
      select: CREATED_SELECT,
    });
  }

  async listLists(ownerId: string): Promise<TikkyListInfo[]> {
    const lists = await this.prisma.tikkyList.findMany({
      where: { ownerId },
      select: {
        id: true,
        head: true,
        createdAt: true,
        lastSyncAt: true,
        _count: { select: { records: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return lists.map(({ _count, ...list }) => ({
      id: list.id,
      head: list.head,
      records: _count.records,
      createdAt: list.createdAt,
      lastSyncAt: list.lastSyncAt,
    }));
  }

  /** Removes the list with all its records. Someone else's list looks unknown. */
  async deleteList(ownerId: string, id: string): Promise<void> {
    const { count } = await this.prisma.tikkyList.deleteMany({
      where: { id, ownerId },
    });
    if (count === 0) throw new NotFoundException('List not found');
  }

  /** Push and pull in one call, in one transaction. */
  sync(listId: string, dto: SyncDto): Promise<TikkySyncResult> {
    const since = dto.since ?? 0;
    const push = dto.push ?? [];

    return this.prisma.$transaction(
      async (tx) => {
        // The row lock queues all writers of one list. Without it a reader
        // could see a higher seq before a lower one is committed and would
        // skip that record forever.
        const locked = await tx.$queryRaw<{ head: number }[]>`
          SELECT "head" FROM "TikkyList" WHERE "id" = ${listId} FOR UPDATE`;
        if (locked.length === 0) {
          // Deleted between the guard and here.
          throw new UnauthorizedException('Invalid list or token');
        }

        const head = await this.applyPush(tx, listId, locked[0].head, push);
        await tx.tikkyList.update({
          where: { id: listId },
          data: { head, lastSyncAt: new Date() },
        });

        const rows = await tx.tikkyRecord.findMany({
          where: { listId, seq: { gt: since } },
          orderBy: { seq: 'asc' },
          take: PULL_PAGE_SIZE + 1,
          select: { key: true, rev: true, seq: true, blob: true },
        });
        const more = rows.length > PULL_PAGE_SIZE;
        return {
          head,
          records: rows.slice(0, PULL_PAGE_SIZE).map((r) => ({
            key: r.key,
            // BigInt does not survive JSON.stringify.
            rev: Number(r.rev),
            seq: r.seq,
            blob: r.blob,
          })),
          more,
        };
      },
      { maxWait: 10_000, timeout: 30_000 },
    );
  }

  /**
   * Stores the records that are newer than what the list has and returns the
   * new head. A record wins with a higher `rev`, or with the same `rev` and
   * the greater `blob` (plain code unit comparison), so two devices that hit
   * the same millisecond still end up with the same state.
   */
  private async applyPush(
    tx: Prisma.TransactionClient,
    listId: string,
    startHead: number,
    push: PushRecordDto[],
  ): Promise<number> {
    if (push.length === 0) return startHead;

    const keys = [...new Set(push.map((r) => r.key))];
    const stored = await tx.tikkyRecord.findMany({
      where: { listId, key: { in: keys } },
      select: { key: true, rev: true, blob: true },
    });
    const known = new Set(stored.map((r) => r.key));
    const current = new Map(
      stored.map((r) => [r.key, { rev: r.rev, blob: r.blob }]),
    );

    // The last accepted version of each key; a key sent twice in one push
    // only needs its final row written.
    const accepted = new Map<
      string,
      { rev: bigint; blob: string; seq: number }
    >();
    let head = startHead;
    for (const record of push) {
      const rev = BigInt(record.rev);
      const have = current.get(record.key);
      const wins =
        !have ||
        rev > have.rev ||
        (rev === have.rev && record.blob > have.blob);
      if (!wins) continue;
      head += 1;
      current.set(record.key, { rev, blob: record.blob });
      accepted.set(record.key, { rev, blob: record.blob, seq: head });
    }
    if (accepted.size === 0) return startHead;

    const created = [...accepted].filter(([key]) => !known.has(key));
    if (created.length > 0) {
      const count = await tx.tikkyRecord.count({ where: { listId } });
      if (count + created.length > MAX_RECORDS_PER_LIST) {
        // Throwing rolls the whole call back: nothing of this push is kept.
        throw new ConflictException({
          statusCode: 409,
          code: 'TIKKY_LIST_FULL',
          message: `No more than ${MAX_RECORDS_PER_LIST} records per list`,
        });
      }
      await tx.tikkyRecord.createMany({
        data: created.map(([key, r]) => ({ listId, key, ...r })),
      });
    }
    for (const [key, r] of accepted) {
      if (!known.has(key)) continue;
      await tx.tikkyRecord.update({
        where: { listId_key: { listId, key } },
        data: r,
      });
    }
    return head;
  }

  /** The devices keep their data; the owner can create the list again. */
  @Cron('30 4 * * *')
  purgeStaleDaily(): Promise<number> {
    return this.purgeStale(new Date());
  }

  async purgeStale(now: Date): Promise<number> {
    const before = new Date(
      now.getTime() - STALE_AFTER_DAYS * 24 * 60 * 60 * 1000,
    );
    const { count } = await this.prisma.tikkyList.deleteMany({
      where: { lastSyncAt: { lt: before } },
    });
    if (count > 0) this.logger.log(`Removed ${count} stale Tikky list(s)`);
    return count;
  }
}
