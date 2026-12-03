import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { FeatureStatus, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  FeedbackService,
  OPEN_STATUSES,
  parseStatuses,
} from './feedback.service';

function row(over: {
  id: string;
  kind?: string;
  votes?: number;
  createdAt?: string;
  status?: FeatureStatus;
}) {
  const createdAt = new Date(over.createdAt ?? '2026-11-01T10:00:00Z');
  return {
    id: over.id,
    kind: over.kind ?? 'feature',
    title: null,
    content: `content ${over.id}`,
    page: '/songs',
    status: over.status ?? FeatureStatus.DRAFT,
    createdAt,
    updatedAt: createdAt,
    user: { name: 'Chris' },
    _count: { votes: over.votes ?? 0 },
  };
}

function prismaWith(rows: ReturnType<typeof row>[], role: Role = Role.ADMIN) {
  return {
    featureRequest: {
      findMany: jest.fn().mockResolvedValue(rows),
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve(rows.find((r) => r.id === where.id) ?? null),
      ),
      update: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string };
          data: { status: FeatureStatus };
        }) =>
          Promise.resolve({
            ...rows.find((r) => r.id === where.id)!,
            status: data.status,
          }),
      ),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ role }) },
  };
}

function service(prisma: ReturnType<typeof prismaWith>) {
  return new FeedbackService(prisma as unknown as PrismaService);
}

describe('parseStatuses', () => {
  it('defaults to the open ones, and "all" lifts the filter', () => {
    expect(parseStatuses()).toEqual(OPEN_STATUSES);
    expect(parseStatuses('open')).toEqual(OPEN_STATUSES);
    expect(parseStatuses('all')).toBeNull();
  });

  it('takes a list, whatever the case', () => {
    expect(parseStatuses('done, must_have')).toEqual([
      FeatureStatus.DONE,
      FeatureStatus.MUST_HAVE,
    ]);
  });

  it('refuses statuses that do not exist', () => {
    expect(() => parseStatuses('DONE,NOPE')).toThrow(BadRequestException);
    expect(() => parseStatuses(',')).toThrow(BadRequestException);
  });
});

describe('FeedbackService', () => {
  it('lists open entries by default and passes the filters on', async () => {
    const prisma = prismaWith([]);
    await service(prisma).list({ kind: 'bug', since: '2026-12-01' });

    expect(prisma.featureRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { in: OPEN_STATUSES },
          kind: 'bug',
          updatedAt: { gte: new Date('2026-12-01') },
        },
      }),
    );
  });

  it('applies no status filter for "all"', async () => {
    const prisma = prismaWith([]);
    await service(prisma).list({ status: 'all' });
    expect(prisma.featureRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: {} }),
    );
  });

  it('refuses a since that is not a date', async () => {
    await expect(
      service(prismaWith([])).list({ since: 'gestern' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('flattens rows and sorts by votes, then bugs, then newest', async () => {
    const prisma = prismaWith([
      row({ id: 'old-wish', createdAt: '2026-10-01T00:00:00Z' }),
      row({ id: 'new-wish', createdAt: '2026-11-20T00:00:00Z' }),
      row({ id: 'bug', kind: 'bug' }),
      row({ id: 'wanted', votes: 3 }),
    ]);

    const result = await service(prisma).list();

    expect(result.count).toBe(4);
    expect(result.items.map((i) => i.id)).toEqual([
      'wanted',
      'bug',
      'new-wish',
      'old-wish',
    ]);
    expect(result.items[0]).toEqual({
      id: 'wanted',
      kind: 'feature',
      title: null,
      content: 'content wanted',
      page: '/songs',
      status: FeatureStatus.DRAFT,
      votes: 3,
      author: 'Chris',
      createdAt: new Date('2026-11-01T10:00:00Z'),
      updatedAt: new Date('2026-11-01T10:00:00Z'),
    });
  });

  it('lets an admin set a status', async () => {
    const prisma = prismaWith([row({ id: 'a' })]);
    const item = await service(prisma).setStatus(
      'admin',
      'a',
      FeatureStatus.DONE,
    );
    expect(item.status).toBe(FeatureStatus.DONE);
    expect(prisma.featureRequest.update.mock.calls[0][0].data).toEqual({
      status: FeatureStatus.DONE,
    });
  });

  it('refuses a status change from a non-admin token', async () => {
    const prisma = prismaWith([row({ id: 'a' })], Role.USER);
    await expect(
      service(prisma).setStatus('user', 'a', FeatureStatus.DONE),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.featureRequest.update).not.toHaveBeenCalled();
  });

  it('answers 404 for an unknown id', async () => {
    await expect(
      service(prismaWith([])).setStatus('admin', 'nope', FeatureStatus.DONE),
    ).rejects.toThrow(NotFoundException);
  });
});
