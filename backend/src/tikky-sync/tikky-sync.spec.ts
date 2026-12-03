import {
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CreateListDto } from './dto/create-list.dto';
import { SyncDto } from './dto/sync.dto';
import { TikkyListGuard } from './tikky-list.guard';
import {
  MAX_BLOB_LENGTH,
  MAX_LISTS_PER_USER,
  MAX_PUSH_RECORDS,
  MAX_RECORDS_PER_LIST,
  PULL_PAGE_SIZE,
  STALE_AFTER_DAYS,
} from './tikky-sync.constants';
import { TikkySyncService } from './tikky-sync.service';

const OWNER = 'user-1';
const LIST = '0b8f6c1e-6f0a-4a57-9c3e-2f1d6a3b9c10';
const OTHER_LIST = '7d1c2b3a-1111-4222-8333-444455556666';
const TOKEN = 'list-token-from-the-invite';
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const HASH = sha256(TOKEN);

type ListRow = {
  id: string;
  ownerId: string;
  tokenHash: string;
  head: number;
  createdAt: Date;
  lastSyncAt: Date;
};
type RecordRow = {
  listId: string;
  key: string;
  rev: bigint;
  seq: number;
  blob: string;
};

/** Just enough of Prisma, in memory, including rollback of a transaction. */
function fakePrisma() {
  const state = {
    lists: new Map<string, ListRow>(),
    records: [] as RecordRow[],
  };

  const db = {
    state,
    $queryRaw: (_sql: TemplateStringsArray, id: string) => {
      const list = state.lists.get(id);
      return Promise.resolve(list ? [{ head: list.head }] : []);
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const lists = new Map(
        [...state.lists].map(([id, l]) => [id, { ...l }] as const),
      );
      const records = state.records.map((r) => ({ ...r }));
      try {
        return await fn(db);
      } catch (err) {
        state.lists = lists;
        state.records = records;
        throw err;
      }
    },
    tikkyList: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(state.lists.get(where.id) ?? null),
      count: ({ where }: { where: { ownerId: string } }) =>
        Promise.resolve(
          [...state.lists.values()].filter((l) => l.ownerId === where.ownerId)
            .length,
        ),
      create: ({
        data,
      }: {
        data: { id: string; ownerId: string; tokenHash: string };
      }) => {
        const row: ListRow = {
          ...data,
          head: 0,
          createdAt: new Date(),
          lastSyncAt: new Date(),
        };
        state.lists.set(row.id, row);
        return Promise.resolve(row);
      },
      findMany: ({ where }: { where: { ownerId: string } }) =>
        Promise.resolve(
          [...state.lists.values()]
            .filter((l) => l.ownerId === where.ownerId)
            .map((l) => ({
              ...l,
              _count: {
                records: state.records.filter((r) => r.listId === l.id).length,
              },
            })),
        ),
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<ListRow>;
      }) => {
        const row = state.lists.get(where.id);
        if (!row) throw new Error('no such list');
        Object.assign(row, data);
        return Promise.resolve(row);
      },
      deleteMany: ({
        where,
      }: {
        where: { id?: string; ownerId?: string; lastSyncAt?: { lt: Date } };
      }) => {
        const gone = [...state.lists.values()].filter(
          (l) =>
            (where.id === undefined || l.id === where.id) &&
            (where.ownerId === undefined || l.ownerId === where.ownerId) &&
            (where.lastSyncAt === undefined ||
              l.lastSyncAt < where.lastSyncAt.lt),
        );
        for (const l of gone) state.lists.delete(l.id);
        // onDelete: Cascade
        const ids = new Set(gone.map((l) => l.id));
        state.records = state.records.filter((r) => !ids.has(r.listId));
        return Promise.resolve({ count: gone.length });
      },
    },
    tikkyRecord: {
      findMany: ({
        where,
        take,
      }: {
        where: { listId: string; key?: { in: string[] }; seq?: { gt: number } };
        take?: number;
      }) => {
        const keyIn = where.key?.in;
        const seqGt = where.seq?.gt;
        const rows = state.records
          .filter(
            (r) =>
              r.listId === where.listId &&
              (keyIn === undefined || keyIn.includes(r.key)) &&
              (seqGt === undefined || r.seq > seqGt),
          )
          .sort((a, b) => a.seq - b.seq);
        return Promise.resolve(take === undefined ? rows : rows.slice(0, take));
      },
      count: ({ where }: { where: { listId: string } }) =>
        Promise.resolve(
          state.records.filter((r) => r.listId === where.listId).length,
        ),
      createMany: ({ data }: { data: RecordRow[] }) => {
        state.records.push(...data.map((r) => ({ ...r })));
        return Promise.resolve({ count: data.length });
      },
      update: ({
        where,
        data,
      }: {
        where: { listId_key: { listId: string; key: string } };
        data: Partial<RecordRow>;
      }) => {
        const row = state.records.find(
          (r) =>
            r.listId === where.listId_key.listId &&
            r.key === where.listId_key.key,
        );
        if (!row) throw new Error('no such record');
        Object.assign(row, data);
        return Promise.resolve(row);
      },
    },
  };
  return db;
}

function setup() {
  const prisma = fakePrisma();
  const service = new TikkySyncService(prisma as unknown as PrismaService);
  return { prisma, service };
}

async function withList() {
  const ctx = setup();
  await ctx.service.createList(OWNER, LIST, HASH);
  return ctx;
}

describe('TikkySyncService.createList', () => {
  it('creates a list with head 0', async () => {
    const { prisma, service } = setup();
    const created = await service.createList(OWNER, LIST, HASH.toUpperCase());

    // The fake ignores `select`, so only the promised fields are checked.
    expect(created).toMatchObject({
      id: LIST,
      head: 0,
      createdAt: expect.any(Date) as Date,
    });
    expect(prisma.state.lists.get(LIST)?.tokenHash).toBe(HASH);
  });

  it('answers a repeated call without changing anything', async () => {
    const { prisma, service } = await withList();
    await service.sync(LIST, { push: [{ key: 'a', rev: 1, blob: 'x' }] });

    const again = await service.createList(OWNER, LIST, HASH);

    expect(again.head).toBe(1);
    expect(prisma.state.lists.size).toBe(1);
    expect(prisma.state.records).toHaveLength(1);
  });

  it('refuses an id taken by someone else or with another token', async () => {
    const { service } = await withList();

    await expect(
      service.createList('user-2', LIST, HASH),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.createList(OWNER, LIST, sha256('other')),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('stops at the list limit per account', async () => {
    const { prisma, service } = setup();
    for (let i = 0; i < MAX_LISTS_PER_USER; i++) {
      prisma.state.lists.set(`l${i}`, {
        id: `l${i}`,
        ownerId: OWNER,
        tokenHash: HASH,
        head: 0,
        createdAt: new Date(),
        lastSyncAt: new Date(),
      });
    }

    const attempt = service.createList(OWNER, LIST, HASH);
    await expect(attempt).rejects.toBeInstanceOf(ConflictException);
    await expect(attempt).rejects.toMatchObject({
      response: { code: 'TIKKY_LIST_LIMIT' },
    });
    // Someone else is not affected.
    await expect(
      service.createList('user-2', LIST, HASH),
    ).resolves.toMatchObject({ id: LIST });
  });
});

describe('TikkyListGuard', () => {
  function ctx(listId: string, authorization?: string) {
    const req: {
      params: { listId: string };
      headers: { authorization?: string };
      tikkyListId?: string;
    } = { params: { listId }, headers: { authorization } };
    const context = {
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    return { req, context };
  }

  it('lets the right token through and names the list', async () => {
    const { prisma } = await withList();
    const guard = new TikkyListGuard(prisma as unknown as PrismaService);
    const { req, context } = ctx(LIST, `Bearer ${TOKEN}`);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(req.tikkyListId).toBe(LIST);
  });

  it('answers a wrong token and an unknown list alike', async () => {
    const { prisma } = await withList();
    const guard = new TikkyListGuard(prisma as unknown as PrismaService);

    const outcomes = await Promise.all(
      [
        ctx(LIST, 'Bearer wrong'),
        ctx(OTHER_LIST, `Bearer ${TOKEN}`),
        ctx(LIST),
        ctx('not-a-uuid', `Bearer ${TOKEN}`),
        // The stored hash is not a password.
        ctx(LIST, `Bearer ${HASH}`),
      ].map(({ context }) =>
        guard.canActivate(context).catch((e: unknown) => e),
      ),
    );

    for (const outcome of outcomes) {
      expect(outcome).toBeInstanceOf(UnauthorizedException);
      expect((outcome as UnauthorizedException).message).toBe(
        (outcomes[0] as UnauthorizedException).message,
      );
    }
  });
});

describe('TikkySyncService.sync', () => {
  it('gives a new record the next seq and returns it', async () => {
    const { service } = await withList();

    const first = await service.sync(LIST, {
      since: 0,
      push: [
        { key: 'a', rev: 1764790000000, blob: 'AAA' },
        { key: 'b', rev: 1764790000001, blob: 'BBB' },
      ],
    });

    expect(first).toEqual({
      head: 2,
      records: [
        { key: 'a', rev: 1764790000000, seq: 1, blob: 'AAA' },
        { key: 'b', rev: 1764790000001, seq: 2, blob: 'BBB' },
      ],
      more: false,
    });
    expect(() => JSON.stringify(first)).not.toThrow();
  });

  it('replaces a record with a higher rev and drops a lower one', async () => {
    const { prisma, service } = await withList();
    await service.sync(LIST, { push: [{ key: 'a', rev: 10, blob: 'old' }] });

    const newer = await service.sync(LIST, {
      since: 1,
      push: [{ key: 'a', rev: 20, blob: 'new' }],
    });
    expect(newer.head).toBe(2);
    expect(newer.records).toEqual([{ key: 'a', rev: 20, seq: 2, blob: 'new' }]);

    const older = await service.sync(LIST, {
      since: 2,
      push: [{ key: 'a', rev: 15, blob: 'late' }],
    });
    expect(older).toEqual({ head: 2, records: [], more: false });
    expect(prisma.state.records).toHaveLength(1);
    expect(prisma.state.records[0].blob).toBe('new');
  });

  it('lets the greater blob win when two devices hit the same rev', async () => {
    const one = await withList();
    await one.service.sync(LIST, { push: [{ key: 'a', rev: 5, blob: 'abc' }] });
    await one.service.sync(LIST, { push: [{ key: 'a', rev: 5, blob: 'abd' }] });

    const two = await withList();
    await two.service.sync(LIST, { push: [{ key: 'a', rev: 5, blob: 'abd' }] });
    const same = await two.service.sync(LIST, {
      push: [{ key: 'a', rev: 5, blob: 'abc' }],
    });

    // Whatever the order of arrival, both servers hold the same record.
    expect(one.prisma.state.records[0].blob).toBe('abd');
    expect(two.prisma.state.records[0].blob).toBe('abd');
    // An identical or smaller blob is not a change.
    expect(same.head).toBe(1);
    expect(one.prisma.state.lists.get(LIST)?.head).toBe(2);
  });

  it('keeps the last accepted version of a key sent twice in one push', async () => {
    const { prisma, service } = await withList();

    const result = await service.sync(LIST, {
      push: [
        { key: 'a', rev: 1, blob: 'first' },
        { key: 'a', rev: 2, blob: 'second' },
        { key: 'a', rev: 1, blob: 'stale' },
      ],
    });

    expect(prisma.state.records).toHaveLength(1);
    expect(result.records).toEqual([
      { key: 'a', rev: 2, seq: 2, blob: 'second' },
    ]);
    expect(result.head).toBe(2);
  });

  it('returns only what is newer than since', async () => {
    const { service } = await withList();
    await service.sync(LIST, {
      push: [
        { key: 'a', rev: 1, blob: 'A' },
        { key: 'b', rev: 1, blob: 'B' },
        { key: 'c', rev: 1, blob: 'C' },
      ],
    });

    const pulled = await service.sync(LIST, { since: 2 });

    expect(pulled.head).toBe(3);
    expect(pulled.records.map((r) => r.key)).toEqual(['c']);
  });

  it('pages with more when a list holds more than one page', async () => {
    const { service } = await withList();
    const batch = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        key: `k${from + i}`,
        rev: 1,
        blob: 'x',
      }));
    await service.sync(LIST, { since: 0, push: batch(0, PULL_PAGE_SIZE) });
    await service.sync(LIST, { since: PULL_PAGE_SIZE, push: batch(500, 1) });

    const page1 = await service.sync(LIST, { since: 0 });
    expect(page1.records).toHaveLength(PULL_PAGE_SIZE);
    expect(page1.more).toBe(true);

    const last = page1.records[page1.records.length - 1].seq;
    const page2 = await service.sync(LIST, { since: last });
    expect(page2.records).toHaveLength(1);
    expect(page2.more).toBe(false);
  });

  it('refuses new records for a full list and writes nothing', async () => {
    const { prisma, service } = await withList();
    for (let i = 1; i < MAX_RECORDS_PER_LIST; i++) {
      prisma.state.records.push({
        listId: LIST,
        key: `k${i}`,
        rev: 1n,
        seq: i,
        blob: 'x',
      });
    }
    const list = prisma.state.lists.get(LIST);
    if (list) list.head = MAX_RECORDS_PER_LIST - 1;

    const attempt = service.sync(LIST, {
      push: [
        { key: 'k1', rev: 2, blob: 'changed' },
        { key: 'new-1', rev: 1, blob: 'x' },
        { key: 'new-2', rev: 1, blob: 'x' },
      ],
    });
    await expect(attempt).rejects.toMatchObject({
      response: { code: 'TIKKY_LIST_FULL' },
    });
    expect(prisma.state.records).toHaveLength(MAX_RECORDS_PER_LIST - 1);
    expect(prisma.state.records[0].blob).toBe('x');
    expect(prisma.state.lists.get(LIST)?.head).toBe(MAX_RECORDS_PER_LIST - 1);

    // The last free slot and changes to known records still work.
    const fits = await service.sync(LIST, {
      since: MAX_RECORDS_PER_LIST - 1,
      push: [
        { key: 'k1', rev: 2, blob: 'changed' },
        { key: 'new-1', rev: 1, blob: 'x' },
      ],
    });
    expect(fits.records).toHaveLength(2);
  });

  it('stamps lastSyncAt', async () => {
    const { prisma, service } = await withList();
    const list = prisma.state.lists.get(LIST);
    if (list) list.lastSyncAt = new Date(0);

    await service.sync(LIST, {});

    expect(prisma.state.lists.get(LIST)?.lastSyncAt.getTime()).toBeGreaterThan(
      0,
    );
  });

  it('answers 401 when the list vanished after the guard', async () => {
    const { service } = setup();
    await expect(service.sync(LIST, {})).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

describe('sync DTOs', () => {
  const errorsOf = (body: unknown) =>
    validate(plainToInstance(SyncDto, body), {
      whitelist: true,
      forbidNonWhitelisted: true,
    });

  it('accepts a regular call', async () => {
    await expect(
      errorsOf({
        since: 41,
        push: [{ key: 'Ab_-9', rev: 1764790000000, blob: 'x' }],
      }),
    ).resolves.toHaveLength(0);
    await expect(errorsOf({})).resolves.toHaveLength(0);
  });

  it('rejects a blob that is too long', async () => {
    const blob = 'x'.repeat(MAX_BLOB_LENGTH + 1);
    await expect(
      errorsOf({ push: [{ key: 'a', rev: 1, blob }] }),
    ).resolves.not.toHaveLength(0);
    await expect(
      errorsOf({ push: [{ key: 'a', rev: 1, blob: blob.slice(1) }] }),
    ).resolves.toHaveLength(0);
  });

  it('rejects invalid keys', async () => {
    for (const key of ['', 'a'.repeat(65), 'a b', 'ä', 'a/b', 7]) {
      await expect(
        errorsOf({ push: [{ key, rev: 1, blob: 'x' }] }),
      ).resolves.not.toHaveLength(0);
    }
  });

  it('rejects too many records, bad revs and unknown fields', async () => {
    const push = Array.from({ length: MAX_PUSH_RECORDS + 1 }, (_, i) => ({
      key: `k${i}`,
      rev: 1,
      blob: 'x',
    }));
    await expect(errorsOf({ push })).resolves.not.toHaveLength(0);
    await expect(errorsOf({ push: push.slice(1) })).resolves.toHaveLength(0);
    for (const rev of [-1, 1.5, '1', 2 ** 60]) {
      await expect(
        errorsOf({ push: [{ key: 'a', rev, blob: 'x' }] }),
      ).resolves.not.toHaveLength(0);
    }
    await expect(errorsOf({ since: -1 })).resolves.not.toHaveLength(0);
    await expect(
      errorsOf({ push: [{ key: 'a', rev: 1, blob: 'x', seq: 9 }] }),
    ).resolves.not.toHaveLength(0);
  });

  it('wants a sha256 hex hash to create a list', async () => {
    const check = (tokenHash: unknown) =>
      validate(plainToInstance(CreateListDto, { tokenHash }));
    await expect(check(HASH)).resolves.toHaveLength(0);
    await expect(check(TOKEN)).resolves.not.toHaveLength(0);
    await expect(check(HASH.slice(1))).resolves.not.toHaveLength(0);
    await expect(check(undefined)).resolves.not.toHaveLength(0);
  });
});

describe('TikkySyncService.deleteList / listLists', () => {
  it('removes the own list with its records', async () => {
    const { prisma, service } = await withList();
    await service.sync(LIST, { push: [{ key: 'a', rev: 1, blob: 'x' }] });

    await expect(service.deleteList(OWNER, LIST)).resolves.toBeUndefined();

    expect(prisma.state.lists.size).toBe(0);
    expect(prisma.state.records).toHaveLength(0);
  });

  it("answers 404 for someone else's or an unknown list", async () => {
    const { prisma, service } = await withList();

    await expect(service.deleteList('user-2', LIST)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.deleteList(OWNER, OTHER_LIST)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.state.lists.size).toBe(1);
  });

  it('lists only the own lists, with their record count', async () => {
    const { service } = await withList();
    await service.createList('user-2', OTHER_LIST, HASH);
    await service.sync(LIST, {
      push: [
        { key: 'a', rev: 1, blob: 'x' },
        { key: 'b', rev: 1, blob: 'x' },
      ],
    });

    const lists = await service.listLists(OWNER);

    expect(lists).toEqual([
      {
        id: LIST,
        head: 2,
        records: 2,
        createdAt: expect.any(Date) as Date,
        lastSyncAt: expect.any(Date) as Date,
      },
    ]);
  });
});

describe('TikkySyncService.purgeStale', () => {
  it('removes only lists nobody synced for a year', async () => {
    const { prisma, service } = await withList();
    await service.createList(OWNER, OTHER_LIST, HASH);
    await service.sync(OTHER_LIST, { push: [{ key: 'a', rev: 1, blob: 'x' }] });
    const now = new Date('2027-06-01T04:30:00Z');
    const day = 24 * 60 * 60 * 1000;
    const fresh = prisma.state.lists.get(LIST);
    const stale = prisma.state.lists.get(OTHER_LIST);
    if (fresh) {
      fresh.lastSyncAt = new Date(now.getTime() - (STALE_AFTER_DAYS - 1) * day);
    }
    if (stale) {
      stale.lastSyncAt = new Date(now.getTime() - (STALE_AFTER_DAYS + 1) * day);
    }

    await expect(service.purgeStale(now)).resolves.toBe(1);

    expect([...prisma.state.lists.keys()]).toEqual([LIST]);
    expect(prisma.state.records).toHaveLength(0);
  });
});
