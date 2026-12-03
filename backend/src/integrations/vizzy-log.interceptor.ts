import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { Observable, catchError, tap, throwError } from 'rxjs';
import {
  IntegrationEventDetail,
  IntegrationEventKind,
  IntegrationLogService,
} from './integration-log.service';

type VizzyRequest = Request & { user?: { id: string } };

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, 300) : null;
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const count = (v: unknown): number | undefined =>
  Array.isArray(v) ? v.length : undefined;

function kindOf(req: Request): IntegrationEventKind {
  const path = req.path.replace(/\/+$/, '');
  if (path.endsWith('/takes')) return 'take';
  if (path.endsWith('/song')) return 'song';
  return 'ping';
}

/** What the caller asked for — from the raw request, so a rejected upload
 *  still says which song it was about. */
export function askedFor(
  kind: IntegrationEventKind,
  req: Pick<Request, 'query' | 'body'>,
): IntegrationEventDetail {
  if (kind === 'song') {
    return {
      spotifyId: str(req.query.spotifyId),
      // the answer's id replaces the one above; this keeps what vizzy knew
      byId: str(req.query.spotifyId) !== null,
      title: str(req.query.title),
      artist: str(req.query.artist),
    };
  }
  if (kind === 'take') {
    const body = (req.body ?? {}) as Record<string, unknown>;
    return {
      spotifyId: str(body.spotifyId),
      title: str(body.title),
      artist: str(body.artist),
      lines: count(body.lines),
      clock: str(body.clock) ?? undefined,
      heardMs: num(body.heardMs),
      durationMs: num(body.durationMs) ?? null,
    };
  }
  return {};
}

/** What it got back. */
export function answered(
  kind: IntegrationEventKind,
  result: unknown,
): IntegrationEventDetail {
  const r = (result ?? {}) as Record<string, unknown>;
  if (kind === 'song') {
    const lines = Array.isArray(r.lines)
      ? (r.lines as { startMs?: number | null }[])
      : [];
    return {
      found: r.found === true,
      // vizzy asks by title when it has no id; the answer carries the id
      ...(str(r.spotifyId) ? { spotifyId: str(r.spotifyId) } : {}),
      ...(str(r.title) ? { title: str(r.title) } : {}),
      ...(str(r.artist) ? { artist: str(r.artist) } : {}),
      lines: lines.length,
      timedLines: lines.filter((l) => l.startMs != null).length,
      tags: count(r.tags) ?? 0,
    };
  }
  if (kind === 'take') {
    return {
      created: r.created === true,
      // a take sent without an id: the song it was matched to, and how
      ...(str(r.spotifyId) ? { spotifyId: str(r.spotifyId) } : {}),
      matchedBy: str(r.matchedBy) ?? undefined,
      takeId: str(r.id) ?? undefined,
      lines: num(r.lines),
    };
  }
  return {};
}

function reason(err: unknown): { status: number; error: string } {
  if (err instanceof HttpException) {
    const body = err.getResponse();
    const message =
      typeof body === 'string'
        ? body
        : (body as { message?: string | string[] }).message;
    return {
      status: err.getStatus(),
      error: (Array.isArray(message) ? message.join('; ') : (message ?? ''))
        .toString()
        .slice(0, 500),
    };
  }
  return { status: 500, error: String(err).slice(0, 500) };
}

/**
 * Writes every vizzy call into the sync log, failed ones included (validation
 * runs inside the handler chain, so a rejected take is seen here). Calls with
 * a bad token never get this far — there is no user to file them under.
 */
@Injectable()
export class VizzyLogInterceptor implements NestInterceptor {
  constructor(private readonly log: IntegrationLogService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<VizzyRequest>();
    const userId = req.user?.id;
    if (!userId) return next.handle();

    const kind = kindOf(req);
    const asked = askedFor(kind, req);
    const started = Date.now();
    const write = (status: number, detail: IntegrationEventDetail) =>
      void this.log.record(userId, {
        kind,
        status,
        ms: Date.now() - started,
        detail,
      });

    return next.handle().pipe(
      tap((result) =>
        write(
          context.switchToHttp().getResponse<{ statusCode: number }>()
            .statusCode,
          {
            ...asked,
            ...answered(kind, result),
          },
        ),
      ),
      catchError((err: unknown) => {
        const { status, error } = reason(err);
        write(status, { ...asked, error });
        return throwError(() => err);
      }),
    );
  }
}
