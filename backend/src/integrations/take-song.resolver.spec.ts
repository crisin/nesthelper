import { UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SpotifyService } from '../spotify/spotify.service';
import { TakeSongResolver, plain } from './take-song.resolver';

const USER = 'user-1';
const RECORDED = new Date('2026-12-03T10:00:00.000Z');

const asked = (over: object = {}) => ({
  title: 'Honey',
  artist: 'SOHMI, Someone Else',
  durationMs: 347_000,
  recordedAt: RECORDED,
  ...over,
});

const track = (id: string, over: object = {}) => ({
  id,
  name: 'Honey',
  artists: [{ id: 'a1', name: 'SOHMI' }],
  album: { id: 'al', name: 'Honey', images: [{ url: `${id}.jpg` }] },
  duration_ms: 347_500,
  external_urls: { spotify: '' },
  ...over,
});

function setup(
  rows: {
    song?: { spotifyId: string } | null;
    played?: { spotifyId: string; playedAt: Date }[];
    library?: { spotifyId: string } | null;
    search?: { tracks: object[] } | { error: string };
  } = {},
) {
  const prisma = {
    song: { findFirst: jest.fn().mockResolvedValue(rows.song ?? null) },
    playHistory: {
      findMany: jest
        .fn()
        .mockResolvedValue(
          (rows.played ?? []).map((p) => ({ artists: [], imgUrl: null, ...p })),
        ),
    },
    libraryTrack: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          rows.library ? { artists: [], imgUrl: null, ...rows.library } : null,
        ),
    },
  };
  const spotify = {
    searchTracks: jest.fn().mockResolvedValue(rows.search ?? { tracks: [] }),
  };
  return {
    prisma,
    spotify,
    resolver: new TakeSongResolver(
      prisma as unknown as PrismaService,
      spotify as unknown as SpotifyService,
    ),
  };
}

describe('TakeSongResolver', () => {
  it('prefers the song known here and asks by the main artist', async () => {
    const { resolver, prisma, spotify } = setup({
      song: { spotifyId: 'known' },
      played: [{ spotifyId: 'played', playedAt: RECORDED }],
    });
    await expect(resolver.resolve(USER, asked())).resolves.toEqual({
      spotifyId: 'known',
      matchedBy: 'known',
    });
    expect(prisma.song.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { artist: { equals: 'SOHMI', mode: 'insensitive' } },
            { artists: { has: 'SOHMI' } },
          ],
        }) as unknown,
      }),
    );
    expect(prisma.playHistory.findMany).not.toHaveBeenCalled();
    expect(spotify.searchTracks).not.toHaveBeenCalled();
  });

  it('takes the release played when vizzy listened', async () => {
    const { resolver, prisma } = setup({
      played: [
        { spotifyId: 'last-week', playedAt: new Date('2026-11-26T10:00:00Z') },
        { spotifyId: 'then', playedAt: new Date('2026-12-03T09:58:00Z') },
      ],
    });
    await expect(resolver.resolve(USER, asked())).resolves.toMatchObject({
      spotifyId: 'then',
      matchedBy: 'history',
    });
    // only this user's history
    expect(prisma.playHistory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: USER }) as unknown,
      }),
    );
  });

  it('falls back to the library, then to a Spotify hit of the right length', async () => {
    await expect(
      setup({ library: { spotifyId: 'lib' } }).resolver.resolve(USER, asked()),
    ).resolves.toMatchObject({ spotifyId: 'lib', matchedBy: 'library' });

    const { resolver } = setup({
      search: {
        tracks: [
          track('remix', { name: 'Honey - Remix' }),
          track('other-artist', { artists: [{ id: 'a2', name: 'Robyn' }] }),
          track('radio-edit', { duration_ms: 200_000 }),
          track('right'),
        ],
      },
    });
    await expect(resolver.resolve(USER, asked())).resolves.toEqual({
      spotifyId: 'right',
      matchedBy: 'spotify',
      artists: ['SOHMI'],
      imgUrl: 'right.jpg',
    });
  });

  it('says why when nothing fits', async () => {
    const wrong = setup({
      search: { tracks: [track('x', { name: 'Other' })] },
    });
    await expect(wrong.resolver.resolve(USER, asked())).rejects.toThrow(
      /keinen eindeutigen Treffer/,
    );
    const offline = setup({ search: { error: 'Spotify not connected' } });
    await expect(offline.resolver.resolve(USER, asked())).rejects.toThrow(
      /Spotify not connected/,
    );
    // a stream without an artist cannot be told apart by its title
    const { resolver, prisma } = setup();
    await expect(resolver.resolve(USER, asked({ artist: '' }))).rejects.toThrow(
      UnprocessableEntityException,
    );
    expect(prisma.song.findFirst).not.toHaveBeenCalled();
  });

  it('compares names without case, accents and punctuation', () => {
    expect(plain('Beyoncé')).toBe('beyonce');
    expect(plain("Catz 'n Dogz")).toBe(plain('catz n dogz'));
    expect(plain('Jakarta - Extended Mix')).toBe('jakarta extended mix');
  });
});
