import api from '../services/api'
import type { LyricsLine, LyricsTakeLine, SongLyrics } from '../types'

/**
 * Turns a take into the song's lyrics. Same two steps as the LRCLib import:
 * the text first, then the times onto the lines it created.
 */
export async function adoptTake(
  spotifyId: string,
  lines: LyricsTakeLine[],
  version?: number,
): Promise<void> {
  const rawText = lines.map((l) => l.text).join('\n')
  const saved = await api
    .put<SongLyrics>(`/songs/${spotifyId}/lyrics`, { rawText, version })
    .then((r) => r.data)
  const timestamps = lines
    .map((l, i) => ({ id: saved.lines[i]?.id, timestampMs: l.startMs }))
    .filter((l): l is { id: string; timestampMs: number } => !!l.id)
  if (timestamps.length > 0) {
    await api.patch(`/songs/${spotifyId}/lyrics/timestamps`, { lines: timestamps })
  }
}

// ─── Comparing a take with the song's text ───────────────────────────────────

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/** Shared words of two lines, 0–1 (Dice over the word lists). */
export function similarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0
  const left = new Map<string, number>()
  for (const w of b) left.set(w, (left.get(w) ?? 0) + 1)
  let common = 0
  for (const w of a) {
    const n = left.get(w) ?? 0
    if (n > 0) {
      common++
      left.set(w, n - 1)
    }
  }
  return (2 * common) / (a.length + b.length)
}

/** below this two lines are not the same line */
const SAME_LINE = 0.55

export interface TakeLineMatch {
  line: LyricsLine
  /** 0–1 */
  similarity: number
  /** heard minus written time; null when the written line has none */
  deltaMs: number | null
}

export interface TakeComparison {
  /** one entry per take line, null where nothing in the text fits */
  matches: (TakeLineMatch | null)[]
  matched: number
  /** text lines (non-empty) no take line was matched to */
  unheard: LyricsLine[]
  /** over the matches that have a time; null without any */
  timing: {
    count: number
    medianMs: number
    /** 90 % of the lines are within this of the median */
    spreadMs: number
  } | null
}

function quantile(sorted: number[], q: number): number {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))
  return sorted[i]
}

type Written = { line: LyricsLine; words: string[] }

/**
 * Text with times: a chorus stands in the text several times, so among the
 * lines that fit, the one closest in time wins.
 */
function matchByTime(take: LyricsTakeLine[], written: Written[]): (TakeLineMatch | null)[] {
  return take.map((heard) => {
    const w = words(heard.text)
    let best: TakeLineMatch | null = null
    for (const cand of written) {
      const sim = similarity(w, cand.words)
      if (sim < SAME_LINE) continue
      const at = cand.line.timestampMs
      const deltaMs = at == null ? null : heard.startMs - at
      const better =
        !best ||
        (deltaMs != null && best.deltaMs != null
          ? Math.abs(deltaMs) < Math.abs(best.deltaMs)
          : deltaMs != null && best.deltaMs == null
            ? true
            : deltaMs == null && best.deltaMs != null
              ? false
              : sim > best.similarity)
      if (better) best = { line: cand.line, similarity: sim, deltaMs }
    }
    return best
  })
}

/**
 * Text without times: all there is to go by is the order. Heard lines (in
 * song order) are laid against the text (in line order) so that nothing
 * crosses and the lines that fit, fit as well as possible — a weighted
 * longest common subsequence. Each text line gets at most one heard line, the
 * first time it was sung.
 */
function matchInOrder(take: LyricsTakeLine[], written: Written[]): (TakeLineMatch | null)[] {
  const n = take.length
  const m = written.length
  const cols = m + 1
  const sims = new Float32Array(n * m)
  const score = new Float32Array((n + 1) * cols)
  for (let i = 1; i <= n; i++) {
    const w = words(take[i - 1].text)
    for (let j = 1; j <= m; j++) {
      const sim = similarity(w, written[j - 1].words)
      sims[(i - 1) * m + (j - 1)] = sim
      let best = Math.max(score[(i - 1) * cols + j], score[i * cols + j - 1])
      if (sim >= SAME_LINE) best = Math.max(best, score[(i - 1) * cols + j - 1] + sim)
      score[i * cols + j] = best
    }
  }
  const matches: (TakeLineMatch | null)[] = take.map(() => null)
  let i = n
  let j = m
  while (i > 0 && j > 0) {
    const here = score[i * cols + j]
    // leaving the later heard line out first keeps the earliest one that fits
    if (here === score[(i - 1) * cols + j]) i--
    else if (here === score[i * cols + j - 1]) j--
    else {
      matches[i - 1] = {
        line: written[j - 1].line,
        similarity: sims[(i - 1) * m + (j - 1)],
        deltaMs: null,
      }
      i--
      j--
    }
  }
  return matches
}

/** Finds each heard line in the song's text — by time when the text has
 *  times, by order when it has none. */
export function compareTake(take: LyricsTakeLine[], text: LyricsLine[]): TakeComparison {
  const written: Written[] = text
    .filter((l) => l.text.trim() !== '')
    .map((line) => ({ line, words: words(line.text) }))
  const timed = written.some((c) => c.line.timestampMs != null)
  const matches = timed ? matchByTime(take, written) : matchInOrder(take, written)
  const heardIds = new Set(matches.flatMap((m) => (m ? [m.line.id] : [])))

  const deltas = matches
    .map((m) => m?.deltaMs)
    .filter((d): d is number => d != null)
    .sort((a, b) => a - b)
  let timing: TakeComparison['timing'] = null
  if (deltas.length > 0) {
    const medianMs = quantile(deltas, 0.5)
    const off = deltas.map((d) => Math.abs(d - medianMs)).sort((a, b) => a - b)
    timing = { count: deltas.length, medianMs, spreadMs: quantile(off, 0.9) }
  }

  return {
    matches,
    matched: matches.filter(Boolean).length,
    unheard: written.filter((c) => !heardIds.has(c.line.id)).map((c) => c.line),
    timing,
  }
}

/**
 * The times a take can give a text that has none: for every text line a heard
 * line was matched to, the moment it was (first) heard.
 */
export function timesFromTake(
  take: LyricsTakeLine[],
  comparison: TakeComparison,
): { id: string; timestampMs: number }[] {
  const times = new Map<string, number>()
  comparison.matches.forEach((match, i) => {
    if (match && !times.has(match.line.id)) times.set(match.line.id, take[i].startMs)
  })
  return [...times].map(([id, timestampMs]) => ({ id, timestampMs }))
}

/** Puts a take's times onto the song's existing text. The text stays as it is. */
export async function adoptTakeTimes(
  spotifyId: string,
  lines: { id: string; timestampMs: number }[],
): Promise<void> {
  await api.patch(`/songs/${spotifyId}/lyrics/timestamps`, { lines })
}

/** "+0,4 s" · "−1,2 s" */
export function formatDelta(ms: number): string {
  const s = Math.abs(ms) / 1000
  const sign = ms > 0 ? '+' : ms < 0 ? '−' : '±'
  return `${sign}${s.toFixed(1).replace('.', ',')} s`
}
