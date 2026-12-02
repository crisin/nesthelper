import {
  cleanTrackTitle,
  findOnLrclib,
  parseLrc,
  pickBest,
  type LrclibRecord,
} from './lrclib.util';

function record(over: Partial<LrclibRecord>): LrclibRecord {
  return {
    id: 1,
    trackName: 'Song',
    artistName: 'Artist',
    albumName: 'Album',
    duration: 200,
    instrumental: false,
    plainLyrics: 'la\nla',
    syncedLyrics: null,
    ...over,
  };
}

describe('cleanTrackTitle', () => {
  it.each([
    ['Bohemian Rhapsody - Remastered 2011', 'Bohemian Rhapsody'],
    ['Stan (feat. Dido)', 'Stan'],
    ['Hurt - Live at the Ryman', 'Hurt'],
    ['Halo [Radio Edit]', 'Halo'],
    ['One More Time - Radio Edit', 'One More Time'],
  ])('strips edition noise from "%s"', (title, expected) => {
    expect(cleanTrackTitle(title)).toBe(expected);
  });

  it.each([
    ['Bohemian Rhapsody'],
    // A dash or bracket that belongs to the title stays.
    ['Anti-Hero'],
    ['Paranoid Android - Karma Police'],
    ['(Sittin’ On) The Dock of the Bay'],
  ])('leaves "%s" alone', (title) => {
    expect(cleanTrackTitle(title)).toBeNull();
  });
});

describe('parseLrc', () => {
  it('reads timestamps with and without fractions', () => {
    expect(parseLrc('[00:12.50]one\n[01:02]two\nnot a line')).toEqual([
      { text: 'one', timestampMs: 12_500 },
      { text: 'two', timestampMs: 62_000 },
    ]);
  });
});

describe('pickBest', () => {
  it('skips instrumentals and entries without text', () => {
    const best = pickBest([
      record({ id: 1, instrumental: true }),
      record({ id: 2, plainLyrics: null }),
      record({ id: 3 }),
    ]);
    expect(best?.id).toBe(3);
  });

  it('prefers the recording with the matching duration over the first hit', () => {
    const best = pickBest(
      [
        record({ id: 1, duration: 262, syncedLyrics: '[00:01.00]a' }), // live cut
        record({ id: 2, duration: 201, syncedLyrics: '[00:01.00]a' }),
      ],
      200_000,
    );
    expect(best?.id).toBe(2);
  });

  it('prefers synced over plain when both fit', () => {
    const best = pickBest(
      [
        record({ id: 1, duration: 200 }),
        record({ id: 2, duration: 201, syncedLyrics: '[00:01.00]a' }),
      ],
      200_000,
    );
    expect(best?.id).toBe(2);
  });

  it('takes plain text of the right recording over synced text of another one', () => {
    const best = pickBest(
      [
        record({ id: 1, duration: 330, syncedLyrics: '[00:01.00]a' }),
        record({ id: 2, duration: 200 }),
      ],
      200_000,
    );
    expect(best?.id).toBe(2);
  });

  it('keeps LRCLib order without a duration to compare', () => {
    const best = pickBest([
      record({ id: 1, syncedLyrics: '[00:01.00]a' }),
      record({ id: 2, syncedLyrics: '[00:01.00]a' }),
    ]);
    expect(best?.id).toBe(1);
  });
});

describe('findOnLrclib', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  function mockFetch(handler: (url: URL) => unknown) {
    const calls: string[] = [];
    global.fetch = jest.fn((input: string | URL | Request) => {
      const url = new URL(
        typeof input === 'string' || input instanceof URL ? input : input.url,
      );
      calls.push(`${url.pathname}?${url.searchParams.get('track_name')}`);
      const body = handler(url);
      return Promise.resolve(
        new Response(body === null ? 'null' : JSON.stringify(body), {
          status: body === null ? 404 : 200,
        }),
      );
    }) as unknown as typeof fetch;
    return calls;
  }

  it('retries with the bare title when the Spotify title finds nothing', async () => {
    const calls = mockFetch((url) => {
      if (url.pathname.endsWith('/get')) return null;
      return url.searchParams.get('track_name') === 'Song'
        ? [record({ duration: 200, syncedLyrics: '[00:01.00]hello' })]
        : [];
    });

    const result = await findOnLrclib(
      'Song - Remastered 2011',
      'Artist',
      200_000,
    );

    expect(calls).toEqual([
      '/api/get?Song - Remastered 2011',
      '/api/search?Song - Remastered 2011',
      '/api/search?Song',
    ]);
    expect(result?.match).toMatchObject({
      searchedAs: 'Song',
      synced: true,
      lineCount: 1,
      durationDiff: 0,
    });
    expect(result?.lines).toEqual([{ text: 'hello', timestampMs: 1000 }]);
  });

  it('answers null when LRCLib has nothing', async () => {
    mockFetch((url) => (url.pathname.endsWith('/get') ? null : []));
    expect(await findOnLrclib('Song', 'Artist', 200_000)).toBeNull();
  });

  it('throws when LRCLib is down, so the caller can retry instead of giving up', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve(new Response('oops', { status: 503 })),
    ) as unknown as typeof fetch;
    await expect(findOnLrclib('Song', 'Artist')).rejects.toThrow('503');
  });
});
