import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SpotifyService } from '../spotify/spotify.service';

/** How a take without a Spotify id found its song. */
export type TakeMatch = 'known' | 'history' | 'library' | 'spotify';

export type ResolvedSong = {
  spotifyId: string;
  matchedBy: TakeMatch;
  /** what the source knows beyond the take's own title and artist */
  artists?: string[];
  imgUrl?: string | null;
};

type Asked = {
  title: string;
  artist: string;
  durationMs?: number | null;
  recordedAt: Date;
};

/** a search hit may differ this much in length from what vizzy measured */
const DURATION_SLACK_MS = 3000;

/** Lower case, without accents and punctuation: "Beyoncé" = "beyonce". */
export function plain(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Finds the song of a take that came without a Spotify id — vizzy only has
 * one when it is connected to Spotify itself; otherwise it knows title and
 * artist from the OS media session. Asked in this order: the songs known
 * here (so the take lands where the lookup by title pointed), the user's
 * play history, the imported library, and last Spotify's search with the
 * user's own connection.
 */
@Injectable()
export class TakeSongResolver {
  constructor(
    private readonly prisma: PrismaService,
    private readonly spotify: SpotifyService,
  ) {}

  async resolve(userId: string, take: Asked): Promise<ResolvedSong> {
    const title = take.title.trim();
    // the media session lists every artist; the first is the main one
    const artist = take.artist.split(',')[0].trim();
    if (!title || !artist) {
      // shown to the user in vizzy and in the sync log
      throw new UnprocessableEntityException(
        'Ohne Spotify-ID braucht die Aufnahme Titel und Künstler',
      );
    }
    const byArtist = [
      { artist: { equals: artist, mode: 'insensitive' as const } },
      { artists: { has: artist } },
    ];

    const known = await this.prisma.song.findFirst({
      where: { title: { equals: title, mode: 'insensitive' }, OR: byArtist },
      orderBy: { firstSeenAt: 'asc' },
      select: { spotifyId: true },
    });
    if (known) return { spotifyId: known.spotifyId, matchedBy: 'known' };

    const played = await this.prisma.playHistory.findMany({
      where: {
        userId,
        track: { equals: title, mode: 'insensitive' },
        OR: byArtist,
      },
      select: { spotifyId: true, artists: true, imgUrl: true, playedAt: true },
      orderBy: { playedAt: 'desc' },
      take: 50,
    });
    if (played.length > 0) {
      // several releases of one song: the one played when vizzy listened
      const at = take.recordedAt.getTime();
      const nearest = played.reduce((a, b) =>
        Math.abs(b.playedAt.getTime() - at) <
        Math.abs(a.playedAt.getTime() - at)
          ? b
          : a,
      );
      return {
        spotifyId: nearest.spotifyId,
        matchedBy: 'history',
        artists: nearest.artists,
        imgUrl: nearest.imgUrl,
      };
    }

    const inLibrary = await this.prisma.libraryTrack.findFirst({
      where: { name: { equals: title, mode: 'insensitive' }, OR: byArtist },
      orderBy: { firstSeenAt: 'asc' },
      select: { spotifyId: true, artists: true, imgUrl: true },
    });
    if (inLibrary) {
      return {
        spotifyId: inLibrary.spotifyId,
        matchedBy: 'library',
        artists: inLibrary.artists,
        imgUrl: inLibrary.imgUrl,
      };
    }

    const found = await this.spotify.searchTracks(userId, title, artist);
    if ('error' in found) {
      throw new UnprocessableEntityException(
        `„${artist} – ${title}“ ist hier nicht bekannt und war bei Spotify nicht nachzuschlagen (${found.error})`,
      );
    }
    const wantTitle = plain(title);
    const wantArtist = plain(artist);
    const hit = found.tracks.find(
      (t) =>
        plain(t.name) === wantTitle &&
        t.artists.some((a) => plain(a.name) === wantArtist) &&
        (take.durationMs == null ||
          Math.abs(t.duration_ms - take.durationMs) <= DURATION_SLACK_MS),
    );
    if (!hit) {
      throw new UnprocessableEntityException(
        `Zu „${artist} – ${title}“ gibt es bei Spotify keinen eindeutigen Treffer`,
      );
    }
    return {
      spotifyId: hit.id,
      matchedBy: 'spotify',
      artists: hit.artists.map((a) => a.name),
      imgUrl: hit.album?.images?.[0]?.url ?? null,
    };
  }
}
