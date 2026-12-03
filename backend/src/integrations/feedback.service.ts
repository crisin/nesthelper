import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FeatureStatus, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** What "open" means: everything nobody has closed yet. */
export const OPEN_STATUSES: FeatureStatus[] = [
  FeatureStatus.MUST_HAVE,
  FeatureStatus.WORKING_ON_IT,
  FeatureStatus.DRAFT,
];

const FEEDBACK_SELECT = {
  id: true,
  kind: true,
  title: true,
  content: true,
  page: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { name: true } },
  _count: { select: { votes: true } },
} satisfies Prisma.FeatureRequestSelect;

type FeedbackRow = Prisma.FeatureRequestGetPayload<{
  select: typeof FEEDBACK_SELECT;
}>;

export type FeedbackItem = {
  id: string;
  kind: string;
  title: string | null;
  content: string;
  page: string | null;
  status: FeatureStatus;
  votes: number;
  author: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type FeedbackExport = {
  generatedAt: Date;
  count: number;
  items: FeedbackItem[];
};

export type FeedbackFilter = {
  /** "open" (default), "all", or a comma-separated list of FeatureStatus */
  status?: string;
  /** "feature" | "bug" */
  kind?: string;
  /** ISO date — only entries changed since then */
  since?: string;
};

function toItem(row: FeedbackRow): FeedbackItem {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    content: row.content,
    page: row.page,
    status: row.status,
    votes: row._count.votes,
    author: row.user.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function parseStatuses(raw?: string): FeatureStatus[] | null {
  const value = (raw ?? 'open').trim();
  if (value === 'open') return OPEN_STATUSES;
  if (value === 'all') return null;
  const known = Object.values(FeatureStatus) as string[];
  const wanted = value
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const unknown = wanted.filter((s) => !known.includes(s));
  if (wanted.length === 0 || unknown.length > 0) {
    throw new BadRequestException(
      `status: "open", "all" oder eine Liste aus ${known.join(', ')}`,
    );
  }
  return wanted as FeatureStatus[];
}

/**
 * Bugs and feature wishes for a local tool (the feedback pull script): the
 * same list every logged-in user sees at /feature-requests, as a flat export.
 * Setting a status from outside is for admins only.
 */
@Injectable()
export class FeedbackService {
  constructor(private readonly prisma: PrismaService) {}

  async list(filter: FeedbackFilter = {}): Promise<FeedbackExport> {
    const statuses = parseStatuses(filter.status);
    let since: Date | undefined;
    if (filter.since) {
      since = new Date(filter.since);
      if (Number.isNaN(since.getTime())) {
        throw new BadRequestException('since: kein gültiges Datum');
      }
    }

    const rows = await this.prisma.featureRequest.findMany({
      where: {
        ...(statuses ? { status: { in: statuses } } : {}),
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(since ? { updatedAt: { gte: since } } : {}),
      },
      select: FEEDBACK_SELECT,
      orderBy: [{ createdAt: 'desc' }],
    });

    // Most wanted first; bugs before wishes when the votes are equal.
    const items = rows
      .map(toItem)
      .sort(
        (a, b) =>
          b.votes - a.votes ||
          Number(b.kind === 'bug') - Number(a.kind === 'bug') ||
          b.createdAt.getTime() - a.createdAt.getTime(),
      );
    return { generatedAt: new Date(), count: items.length, items };
  }

  async setStatus(
    userId: string,
    id: string,
    status: FeatureStatus,
  ): Promise<FeedbackItem> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true },
    });
    if (user?.role !== Role.ADMIN) {
      throw new ForbiddenException('Nur für Admins');
    }
    const existing = await this.prisma.featureRequest.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Feature request not found');

    const row = await this.prisma.featureRequest.update({
      where: { id },
      data: { status },
      select: FEEDBACK_SELECT,
    });
    return toItem(row);
  }
}
