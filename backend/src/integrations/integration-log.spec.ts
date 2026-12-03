import { BadRequestException, type ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { EVENTS_KEPT, IntegrationLogService } from './integration-log.service';
import {
  VizzyLogInterceptor,
  answered,
  askedFor,
} from './vizzy-log.interceptor';

const USER = 'user-1';

function context(req: object, statusCode = 200): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({ statusCode }),
    }),
  } as unknown as ExecutionContext;
}

const flush = () => new Promise((r) => setImmediate(r));

describe('IntegrationLogService', () => {
  function setup() {
    const prisma = {
      integrationEvent: {
        create: jest.fn().mockResolvedValue({}),
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    return {
      prisma,
      service: new IntegrationLogService(prisma as unknown as PrismaService),
    };
  }

  it('writes an event and drops what is past the limit', async () => {
    const { service, prisma } = setup();
    const cut = new Date('2026-12-01T10:00:00Z');
    prisma.integrationEvent.findMany.mockResolvedValue([{ createdAt: cut }]);

    await service.record(USER, {
      kind: 'take',
      status: 201,
      ms: 12,
      detail: { spotifyId: 'sp-1', lines: 40 },
    });

    expect(prisma.integrationEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: USER,
        kind: 'take',
        status: 201,
      }) as unknown,
    });
    expect(prisma.integrationEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: USER }, skip: EVENTS_KEPT }),
    );
    expect(prisma.integrationEvent.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER, createdAt: { lte: cut } },
    });
  });

  it('never throws, so a broken log cannot break the call', async () => {
    const { service, prisma } = setup();
    prisma.integrationEvent.create.mockRejectedValue(new Error('db down'));
    await expect(
      service.record(USER, { kind: 'ping', status: 200, ms: 1, detail: {} }),
    ).resolves.toBeUndefined();
  });
});

describe('vizzy sync log', () => {
  it('reads what was asked from the raw request', () => {
    expect(
      askedFor('take', {
        query: {},
        body: {
          spotifyId: 'sp-1',
          title: 'Take On Me',
          artist: 'a-ha',
          clock: 'media',
          heardMs: 200_000,
          lines: [{}, {}, {}],
        },
      }),
    ).toMatchObject({ spotifyId: 'sp-1', title: 'Take On Me', lines: 3 });
    // the body is not validated yet at this point
    expect(
      askedFor('take', { query: {}, body: { lines: 'x', title: 7 } }),
    ).toMatchObject({ title: null, lines: undefined });
    expect(
      askedFor('song', {
        query: { title: 'Kokain', artist: 'Bonez MC' },
        body: {},
      }),
    ).toEqual({
      spotifyId: null,
      byId: false,
      title: 'Kokain',
      artist: 'Bonez MC',
    });
    expect(
      askedFor('song', { query: { spotifyId: 'sp-1' }, body: {} }),
    ).toMatchObject({ spotifyId: 'sp-1', byId: true });
  });

  it('sums up the answer', () => {
    expect(
      answered('song', {
        found: true,
        spotifyId: 'sp-1',
        tags: [{}, {}],
        lines: [{ startMs: 1 }, { startMs: null }, { startMs: 0 }],
      }),
    ).toMatchObject({
      found: true,
      spotifyId: 'sp-1',
      lines: 3,
      timedLines: 2,
      tags: 2,
    });
    expect(answered('take', { id: 't1', created: false, lines: 40 })).toEqual({
      created: false,
      takeId: 't1',
      lines: 40,
    });
  });

  it('logs a good call with its status and a rejected one with the reason', async () => {
    const record = jest.fn().mockResolvedValue(undefined);
    const interceptor = new VizzyLogInterceptor({
      record,
    } as unknown as IntegrationLogService);
    const req = {
      path: '/integrations/vizzy/takes',
      user: { id: USER },
      query: {},
      body: { spotifyId: 'sp-1', title: 'Take On Me', lines: [{}] },
    };

    await lastValueFrom(
      interceptor.intercept(context(req, 201), {
        handle: () => of({ id: 't1', created: true, lines: 1 }),
      }),
    );
    await flush();
    expect(record).toHaveBeenLastCalledWith(
      USER,
      expect.objectContaining({
        kind: 'take',
        status: 201,
        detail: expect.objectContaining({
          spotifyId: 'sp-1',
          created: true,
          takeId: 't1',
        }) as unknown,
      }),
    );

    const bad = new BadRequestException(['v must be one of 1', 'clock is odd']);
    await expect(
      lastValueFrom(
        interceptor.intercept(context(req), {
          handle: () => throwError(() => bad),
        }),
      ),
    ).rejects.toBe(bad);
    await flush();
    expect(record).toHaveBeenLastCalledWith(
      USER,
      expect.objectContaining({
        status: 400,
        detail: expect.objectContaining({
          title: 'Take On Me',
          error: 'v must be one of 1; clock is odd',
        }) as unknown,
      }),
    );
  });

  it('leaves calls without a user alone', async () => {
    const record = jest.fn();
    const interceptor = new VizzyLogInterceptor({
      record,
    } as unknown as IntegrationLogService);
    await lastValueFrom(
      interceptor.intercept(context({ path: '/integrations/vizzy/ping' }), {
        handle: () => of({ ok: true }),
      }),
    );
    expect(record).not.toHaveBeenCalled();
  });
});
