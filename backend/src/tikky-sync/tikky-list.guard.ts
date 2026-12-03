import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { UUID_PATTERN } from './tikky-sync.constants';

export type TikkyListRequest = Request & { tikkyListId?: string };

/** Compared against when the list does not exist, so both cases take as long. */
const NO_LIST_HASH = Buffer.alloc(32);

/**
 * Auth for members of a shared list: `Authorization: Bearer <list token>`.
 * Members have no account here; the token is derived from the invite secret
 * on the device and the server only knows its sha256. An unknown list and a
 * wrong token both answer 401, so list ids cannot be probed.
 */
@Injectable()
export class TikkyListGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<TikkyListRequest>();
    const listId = req.params.listId;
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';

    if (token && typeof listId === 'string' && UUID_PATTERN.test(listId)) {
      const list = await this.prisma.tikkyList.findUnique({
        where: { id: listId },
        select: { tokenHash: true },
      });
      const given = createHash('sha256').update(token).digest();
      const stored = list ? Buffer.from(list.tokenHash, 'hex') : NO_LIST_HASH;
      const matches =
        stored.length === given.length && timingSafeEqual(stored, given);
      if (list && matches) {
        req.tikkyListId = listId;
        return true;
      }
    }
    throw new UnauthorizedException('Invalid list or token');
  }
}
