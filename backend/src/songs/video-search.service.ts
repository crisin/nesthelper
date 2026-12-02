import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

export interface VideoSuggestion {
  videoId: string;
  title: string;
  channel: string;
  thumbnail: string;
}

export interface VideoSuggestions {
  /** False without `YOUTUBE_API_KEY` — the UI then only offers the search link. */
  configured: boolean;
  /** What was (or would be) searched for. */
  query: string;
  results: VideoSuggestion[];
  /** Why there are no results although a key is set (quota, bad key). */
  error?: string;
}

const CACHE_MS = 24 * 60 * 60_000;

/**
 * Music video candidates from the YouTube Data API.
 *
 * A search costs 100 of the 10,000 free quota units a day, so results are
 * cached per song and only fetched when someone opens the suggestions.
 */
@Injectable()
export class VideoSearchService {
  private readonly logger = new Logger(VideoSearchService.name);
  private readonly apiKey: string | undefined;
  private readonly cache = new Map<
    string,
    { at: number; results: VideoSuggestion[] }
  >();

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.apiKey = config.get<string>('YOUTUBE_API_KEY')?.trim() || undefined;
  }

  async suggest(spotifyId: string): Promise<VideoSuggestions> {
    const song = await this.prisma.song.findUnique({
      where: { spotifyId },
      select: { title: true, artist: true },
    });
    if (!song) throw new NotFoundException('Song not found');

    const query = `${song.artist} ${song.title} official video`.trim();
    if (!this.apiKey) return { configured: false, query, results: [] };

    const cached = this.cache.get(spotifyId);
    if (cached && Date.now() - cached.at < CACHE_MS) {
      return { configured: true, query, results: cached.results };
    }

    try {
      const params = new URLSearchParams({
        part: 'snippet',
        type: 'video',
        maxResults: '6',
        videoCategoryId: '10', // Music
        q: query,
        key: this.apiKey,
      });
      const res = await fetch(
        `https://www.googleapis.com/youtube/v3/search?${params}`,
        { signal: AbortSignal.timeout(10_000) },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        const error = `YouTube answered ${res.status}: ${body?.error?.message ?? 'no detail'}`;
        this.logger.warn(error);
        return { configured: true, query, results: [], error };
      }
      const data = (await res.json()) as {
        items?: {
          id?: { videoId?: string };
          snippet?: {
            title?: string;
            channelTitle?: string;
            thumbnails?: { medium?: { url?: string } };
          };
        }[];
      };
      const results: VideoSuggestion[] = [];
      for (const item of data.items ?? []) {
        const videoId = item.id?.videoId;
        if (!videoId) continue;
        results.push({
          videoId,
          // Snippet text arrives HTML-escaped.
          title: decodeEntities(item.snippet?.title ?? ''),
          channel: decodeEntities(item.snippet?.channelTitle ?? ''),
          thumbnail:
            item.snippet?.thumbnails?.medium?.url ??
            `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`,
        });
      }
      this.cache.set(spotifyId, { at: Date.now(), results });
      return { configured: true, query, results };
    } catch (err) {
      const error = `YouTube search failed: ${err instanceof Error ? err.message : String(err)}`;
      this.logger.warn(error);
      return { configured: true, query, results: [], error };
    }
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(+code))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
