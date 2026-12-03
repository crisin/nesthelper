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

/**
 * Finds each heard line in the song's text. A chorus stands in the text
 * several times, so among the lines that fit, the one closest in time wins
 * when the text has times; without times, the best fit.
 */
export function compareTake(take: LyricsTakeLine[], text: LyricsLine[]): TakeComparison {
  const written = text
    .filter((l) => l.text.trim() !== '')
    .map((line) => ({ line, words: words(line.text) }))
  const heardIds = new Set<string>()

  const matches = take.map((heard): TakeLineMatch | null => {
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
    if (best) heardIds.add(best.line.id)
    return best
  })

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

/** "+0,4 s" · "−1,2 s" */
export function formatDelta(ms: number): string {
  const s = Math.abs(ms) / 1000
  const sign = ms > 0 ? '+' : ms < 0 ? '−' : '±'
  return `${sign}${s.toFixed(1).replace('.', ',')} s`
}
