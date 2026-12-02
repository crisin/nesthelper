/**
 * The one LRCLib client. Used by the automatic fetch, the preview panel and
 * the batch import — they used to carry two copies that both took whatever
 * the search returned first.
 */

const LRCLIB = 'https://lrclib.net/api';
const HEADERS = { 'Lrclib-Client': 'lyrics-helper/1.0 (self-hosted)' };
const TIMEOUT_MS = 10_000;

export interface LrclibRecord {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

export interface LrclibLine {
  text: string;
  timestampMs?: number;
}

/** What was matched — stored next to the lyrics so the import can be checked. */
export interface LrclibMatch {
  trackName: string;
  artistName: string;
  albumName: string;
  /** Seconds, as LRCLib reports it. */
  duration: number;
  synced: boolean;
  lineCount: number;
  /** Seconds between the LRCLib entry and the Spotify track, when both are known. */
  durationDiff: number | null;
  /** The title the hit was found with, when it is not the Spotify title. */
  searchedAs: string | null;
  fetchedAt: string;
}

export interface LrclibResult {
  rawText: string;
  lines: LrclibLine[];
  match: LrclibMatch;
}

/** Parse LRC format: [mm:ss.xx]text → timestamped lines */
export function parseLrc(lrc: string): { text: string; timestampMs: number }[] {
  const result: { text: string; timestampMs: number }[] = [];
  for (const line of lrc.split('\n')) {
    const match = /^\[(\d{1,2}):(\d{2}(?:\.\d+)?)\](.*)$/.exec(line.trim());
    if (!match) continue;
    const min = parseInt(match[1], 10);
    const sec = parseFloat(match[2]);
    const text = match[3].trim();
    result.push({ text, timestampMs: Math.round((min * 60 + sec) * 1000) });
  }
  return result;
}

/**
 * Spotify titles carry edition noise LRCLib entries often lack:
 * "Song - Remastered 2011", "Song (feat. X)", "Song - Radio Edit".
 * Returns the bare title, or null when there is nothing to strip.
 */
export function cleanTrackTitle(title: string): string | null {
  const NOISE =
    /\b(remaster(ed)?|radio edit|single version|album version|mono|stereo|live|bonus track|deluxe|edit|version|mix|feat\.?|featuring|with|from)\b/i;
  let cleaned = title
    // " - Remastered 2011", " - Radio Edit"
    .replace(/\s+[-–—]\s+(.+)$/, (whole, tail: string) =>
      NOISE.test(tail) ? '' : whole,
    )
    // "(feat. X)", "[Live at …]"
    .replace(/\s*[([]([^)\]]*)[)\]]/g, (whole, inner: string) =>
      NOISE.test(inner) ? '' : whole,
    )
    .trim();
  if (!cleaned) cleaned = title;
  return cleaned !== title ? cleaned : null;
}

/**
 * Picks the entry that most likely is this track: usable lyrics first, then
 * closest duration (a live cut or an extended mix has other timestamps), then
 * synced over plain.
 */
export function pickBest(
  candidates: LrclibRecord[],
  durationMs?: number,
): LrclibRecord | null {
  const usable = candidates.filter(
    (c) => !c.instrumental && (c.syncedLyrics || c.plainLyrics),
  );
  if (usable.length === 0) return null;
  const wanted = durationMs ? durationMs / 1000 : null;

  const score = (c: LrclibRecord): number => {
    let s = c.syncedLyrics ? 0 : 6;
    if (wanted !== null) {
      const diff = Math.abs(c.duration - wanted);
      // Within 2s the timestamps fit; beyond ~10s it is another recording.
      s += diff <= 2 ? 0 : diff <= 10 ? diff : 10 + diff * 2;
    }
    return s;
  };
  // Stable: LRCLib's own ranking breaks ties.
  return usable
    .map((c, i) => ({ c, i, s: score(c) }))
    .sort((a, b) => a.s - b.s || a.i - b.i)[0].c;
}

async function getJson<T>(path: string, params: Record<string, string>) {
  const res = await fetch(`${LRCLIB}${path}?${new URLSearchParams(params)}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: HEADERS,
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`LRCLib ${path} answered ${res.status}`);
  return (await res.json()) as T;
}

async function search(track: string, artist: string): Promise<LrclibRecord[]> {
  return (
    (await getJson<LrclibRecord[]>('/search', {
      track_name: track,
      artist_name: artist,
    })) ?? []
  );
}

function toResult(
  hit: LrclibRecord,
  durationMs: number | undefined,
  searchedAs: string | null,
): LrclibResult | null {
  const synced = hit.syncedLyrics ? parseLrc(hit.syncedLyrics) : [];
  const lines: LrclibLine[] =
    synced.length > 0
      ? synced
      : (hit.plainLyrics ?? '').split('\n').map((text) => ({ text }));
  const rawText = lines.map((l) => l.text).join('\n');
  if (!rawText.trim()) return null;

  return {
    rawText,
    lines,
    match: {
      trackName: hit.trackName,
      artistName: hit.artistName,
      albumName: hit.albumName,
      duration: hit.duration,
      synced: synced.length > 0,
      lineCount: lines.filter((l) => l.text.trim()).length,
      durationDiff: durationMs
        ? Math.round(Math.abs(hit.duration - durationMs / 1000))
        : null,
      searchedAs,
      fetchedAt: new Date().toISOString(),
    },
  };
}

/**
 * Looks a track up on LRCLib. Null means "no lyrics there"; network and server
 * errors throw, so the caller can tell "not found" from "could not ask".
 */
export async function findOnLrclib(
  track: string,
  artist: string,
  durationMs?: number,
): Promise<LrclibResult | null> {
  // The exact lookup only answers when title, artist and duration (±2s) all fit.
  if (durationMs) {
    const exact = await getJson<LrclibRecord>('/get', {
      track_name: track,
      artist_name: artist,
      duration: String(Math.round(durationMs / 1000)),
    });
    const result =
      exact && !exact.instrumental ? toResult(exact, durationMs, null) : null;
    if (result) return result;
  }

  const direct = pickBest(await search(track, artist), durationMs);
  const directResult = direct ? toResult(direct, durationMs, null) : null;
  if (directResult) return directResult;

  const cleaned = cleanTrackTitle(track);
  if (!cleaned) return null;
  const retry = pickBest(await search(cleaned, artist), durationMs);
  return retry ? toResult(retry, durationMs, cleaned) : null;
}
