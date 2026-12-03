import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft, Check, CheckCheck, Clock, Copy, ExternalLink, Loader2, Play, Repeat, RotateCcw, Trash2,
} from 'lucide-react'
import api from '../../services/api'
import type { LyricsTakeDetail, LyricsTakeListItem, SongLyrics } from '../../types'
import TrackCover from '../TrackCover'
import QueryError from '../QueryError'
import { usePlayer } from '../../hooks/usePlayer'
import { useNotify } from '../../stores/notificationStore'
import { describeError } from '../../lib/errors'
import { queryHasNoData } from '../../lib/queryState'
import { formatDate, formatMs, takeHeard } from '../../lib/format'
import { adoptTake, adoptTakeTimes, compareTake, formatDelta, timesFromTake } from '../../lib/takes'

/** a silence this long between two heard lines gets its own row */
const GAP_MS = 12_000

const STATE: Record<LyricsTakeDetail['songLyrics'], string> = {
  none: 'Der Song hat noch keinen Text.',
  text: 'Der Song hat Text ohne Zeiten.',
  synced: 'Der Song hat schon Text mit Zeiten.',
}

function deltaTone(ms: number): string {
  const off = Math.abs(ms)
  if (off < 700) return 'text-emerald-600 dark:text-emerald-400'
  if (off < 2000) return 'text-amber-600 dark:text-amber-400'
  return 'text-red-600 dark:text-red-400'
}

function engineLabel(engine: LyricsTakeDetail['engine']): string | null {
  if (!engine) return null
  const parts = Object.values(engine).filter(
    (v): v is string | number => typeof v === 'string' || typeof v === 'number',
  )
  return parts.length ? parts.join(' · ') : null
}

/**
 * One take, raw: every line vizzy heard with its song time, the silences in
 * between, and — when the song has text — where each line sits in that text
 * and how far the heard time is from the written one.
 */
export default function TakeDetail({
  id,
  onHandled,
}: {
  id: string
  /** the take left the open pile (done or deleted) — move on */
  onHandled: (id: string) => void
}) {
  const queryClient = useQueryClient()
  const player = usePlayer()
  const notify = useNotify()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [compare, setCompare] = useState(true)
  const [copied, setCopied] = useState(false)

  const key = ['lyrics-take', id]
  const { data: take, status, fetchStatus } = useQuery<LyricsTakeDetail>({
    queryKey: key,
    queryFn: () => api.get<LyricsTakeDetail>(`/lyrics-takes/${id}`).then((r) => r.data),
    staleTime: 60_000,
  })
  const spotifyId = take?.song.spotifyId

  // the song's text, to hold the take against — same cache the song page uses
  const { data: lyrics = null } = useQuery<SongLyrics | null>({
    queryKey: ['lyrics', spotifyId],
    queryFn: () =>
      api.get<SongLyrics | null | ''>(`/songs/${spotifyId}/lyrics`).then((r) => r.data || null),
    staleTime: 60_000,
    enabled: !!take && take.songLyrics !== 'none',
  })

  const comparison = useMemo(
    () => (take && lyrics?.rawText.trim() ? compareTake(take.lines, lyrics.lines) : null),
    [take, lyrics],
  )

  /** Writes the new state into both caches instead of fetching the list again. */
  function setReviewedInCache(reviewedAt: string | null) {
    queryClient.setQueryData<LyricsTakeDetail>(key, (t) => (t ? { ...t, reviewedAt } : t))
    queryClient.setQueryData<LyricsTakeListItem[]>(['lyrics-takes'], (list) =>
      list?.map((t) => (t.id === id ? { ...t, reviewedAt } : t)),
    )
  }

  const review = useMutation({
    mutationFn: (reviewed: boolean) =>
      api
        .patch<{ reviewedAt: string | null }>(`/lyrics-takes/${id}/reviewed`, { reviewed })
        .then((r) => r.data),
    onSuccess: ({ reviewedAt }) => {
      setReviewedInCache(reviewedAt)
      if (reviewedAt) onHandled(id)
    },
    onError: (err) => notify.error(describeError(err, 'Konnte nicht gespeichert werden')),
  })

  // text without times: the times this take could put onto it
  const times = useMemo(
    () =>
      take && comparison && take.songLyrics === 'text' ? timesFromTake(take.lines, comparison) : [],
    [take, comparison],
  )

  const adoptTimes = useMutation({
    mutationFn: async () => {
      if (!take || times.length === 0) return null
      await adoptTakeTimes(take.song.spotifyId, times)
      return api
        .patch<{ reviewedAt: string | null }>(`/lyrics-takes/${id}/reviewed`, { reviewed: true })
        .then((r) => r.data)
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['lyrics', spotifyId] })
      queryClient.invalidateQueries({ queryKey: ['lyrics-takes'] })
      queryClient.invalidateQueries({ queryKey: key })
      if (res) setReviewedInCache(res.reviewedAt)
      notify.info(`${times.length} Zeilen haben jetzt eine Zeit. Der Text selbst ist unverändert.`)
    },
    onError: (err) => notify.error(describeError(err, 'Zeiten übernehmen hat nicht geklappt')),
  })

  const adopt = useMutation({
    mutationFn: async () => {
      if (!take) return null
      await adoptTake(take.song.spotifyId, take.lines, lyrics?.version)
      return api
        .patch<{ reviewedAt: string | null }>(`/lyrics-takes/${id}/reviewed`, { reviewed: true })
        .then((r) => r.data)
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['lyrics', spotifyId] })
      queryClient.invalidateQueries({ queryKey: ['lyrics-takes'] })
      queryClient.invalidateQueries({ queryKey: key })
      if (res) setReviewedInCache(res.reviewedAt)
      notify.info('Als Entwurf übernommen. Verfeinern kannst du ihn auf der Song-Seite.')
    },
    onError: (err) => notify.error(describeError(err, 'Übernehmen hat nicht geklappt')),
  })

  const remove = useMutation({
    mutationFn: () => api.delete(`/lyrics-takes/${id}`),
    onSuccess: () => {
      onHandled(id)
      queryClient.setQueryData<LyricsTakeListItem[]>(['lyrics-takes'], (list) =>
        list?.filter((t) => t.id !== id),
      )
      queryClient.invalidateQueries({ queryKey: ['lyrics-takes', spotifyId] })
      queryClient.removeQueries({ queryKey: key })
    },
    onError: (err) => notify.error(describeError(err, 'Löschen hat nicht geklappt')),
  })

  if (queryHasNoData(status, fetchStatus)) {
    return <QueryError queryKey={key} message="Die Aufnahme konnte nicht geladen werden." />
  }
  if (!take) {
    return (
      <div className="space-y-3">
        <div className="h-20 rounded-xl bg-surface-raised border border-edge animate-pulse" />
        <div className="h-96 rounded-xl bg-surface-raised border border-edge animate-pulse" />
      </div>
    )
  }

  const engine = engineLabel(take.engine)
  const repeats = take.lines.filter((l) => l.repeat).length

  async function copy() {
    if (!take) return
    await navigator.clipboard.writeText(take.lines.map((l) => l.text).join('\n'))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="space-y-4">
      <Link
        to="/inbox"
        className="lg:hidden inline-flex items-center gap-1.5 text-xs text-foreground-muted hover:text-foreground"
      >
        <ArrowLeft size={13} strokeWidth={2} />
        Inbox
      </Link>

      {/* ── Song + what vizzy says about the take ─────────────────── */}
      <div className="rounded-xl border border-edge bg-surface-raised p-3 sm:p-4 space-y-3">
        <div className="flex items-center gap-3">
          <TrackCover
            src={take.song.imgUrl}
            track={take.song.title}
            artist={take.song.artist}
            className="w-12 h-12 rounded-lg flex-shrink-0"
            iconSize={18}
          />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-foreground truncate">{take.song.title}</p>
            <p className="text-xs text-foreground-muted truncate">{take.song.artist}</p>
          </div>
          <Link
            to={`/songs/${take.song.spotifyId}`}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-edge text-xs text-foreground-muted
                       hover:text-foreground transition-colors flex-shrink-0"
          >
            <ExternalLink size={12} strokeWidth={2} />
            Zum Song
          </Link>
        </div>

        <dl className="grid grid-cols-2 xl:grid-cols-4 gap-x-4 gap-y-2 text-[11px]">
          <div>
            <dt className="text-foreground-subtle">Mitgehört</dt>
            <dd className="text-foreground">
              {formatDate(take.recordedAt)},{' '}
              {new Date(take.recordedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-subtle">Gehört</dt>
            <dd className="text-foreground">
              {takeHeard(take)} · {formatMs(take.fromMs)}–{formatMs(take.toMs)}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-subtle">Zeilen</dt>
            <dd className="text-foreground">
              {take.lines.length}
              {repeats > 0 && `, davon ${repeats} Wdh.`}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-subtle">Zeiten</dt>
            <dd className="text-foreground">
              {take.clock === 'media' ? 'nach Wiedergabeposition' : 'nur grob (ab Songwechsel)'}
            </dd>
          </div>
          {engine && (
            <div className="col-span-2 xl:col-span-4">
              <dt className="text-foreground-subtle">Erkennung</dt>
              <dd className="text-foreground font-mono break-words">{engine}</dd>
            </div>
          )}
        </dl>
      </div>

      {/* ── Sync check against the song's text ───────────────────── */}
      <div className="rounded-xl border border-edge bg-surface-raised px-3 sm:px-4 py-3 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs font-semibold text-foreground flex-1 min-w-[12ch]">{STATE[take.songLyrics]}</p>
          {comparison && (
            <button
              onClick={() => setCompare((v) => !v)}
              aria-pressed={compare}
              className={[
                'px-2.5 py-1 rounded-md text-[11px] font-medium border transition-colors',
                compare
                  ? 'bg-accent/10 border-accent/30 text-accent'
                  : 'border-edge text-foreground-subtle hover:text-foreground-muted',
              ].join(' ')}
            >
              Mit Text vergleichen
            </button>
          )}
        </div>
        {comparison ? (
          <ul className="text-[11px] text-foreground-muted space-y-0.5">
            <li>
              <span className="text-foreground font-medium">
                {comparison.matched} von {take.lines.length}
              </span>{' '}
              gehörten Zeilen stehen so im Text.
            </li>
            {comparison.unheard.length > 0 && (
              <li>
                {comparison.unheard.length} Textzeilen hat vizzy nicht gehört (oder zu anders verstanden).
              </li>
            )}
            {take.songLyrics === 'text' && (
              <li>
                {times.length > 0 ? (
                  <>
                    Die Zeiten lassen sich übernehmen:{' '}
                    <span className="text-foreground font-medium">
                      {times.length} von {times.length + comparison.unheard.length}
                    </span>{' '}
                    Textzeilen bekämen eine Zeit, zugeordnet nach der Reihenfolge im Song. Der Text bleibt, wie
                    er ist; die übrigen Zeilen setzt du im Editor.
                    {take.clock !== 'media' && ' Achtung: Diese Aufnahme hat nur grobe Zeiten.'}
                  </>
                ) : (
                  'Keine gehörte Zeile passt zum Text, Zeiten lassen sich daraus nicht übernehmen.'
                )}
              </li>
            )}
            {comparison.timing && (
              <li>
                Zeiten: vizzy liegt im Mittel{' '}
                <span className={`font-medium ${deltaTone(comparison.timing.medianMs)}`}>
                  {formatDelta(comparison.timing.medianMs)}
                </span>{' '}
                neben dem Text, 90 % der Zeilen streuen höchstens{' '}
                {formatDelta(comparison.timing.spreadMs).slice(1)} darum ({comparison.timing.count} Zeilen
                verglichen).
              </li>
            )}
          </ul>
        ) : (
          take.songLyrics === 'none' && (
            <p className="text-[11px] text-foreground-muted">
              Die Aufnahme kann als Entwurf mit Zeiten übernommen werden. Hörfehler korrigierst du danach im
              normalen Editor.
            </p>
          )
        )}
      </div>

      {/* ── The raw transcript ───────────────────────────────────── */}
      <div className="rounded-xl border border-edge bg-surface-raised overflow-hidden">
        <div className="flex items-center gap-2 px-3 sm:px-4 py-2.5 border-b border-edge bg-surface">
          <p className="text-xs font-semibold text-foreground flex-1">Rohtranskript</p>
          <button
            onClick={() => void copy()}
            className="flex items-center gap-1.5 text-[11px] text-foreground-subtle hover:text-foreground transition-colors"
          >
            {copied ? <Check size={12} strokeWidth={2} /> : <Copy size={12} strokeWidth={2} />}
            {copied ? 'Kopiert' : 'Text kopieren'}
          </button>
        </div>
        <ol className="divide-y divide-edge/60">
          {take.lines.map((line, i) => {
            const prevEnd = i === 0 ? 0 : take.lines[i - 1].endMs
            const gap = line.startMs - prevEnd
            const match = compare ? comparison?.matches[i] : undefined
            return (
              <li key={i}>
                {gap >= GAP_MS && (
                  <p className="px-3 sm:px-4 py-1 text-[10px] text-foreground-subtle bg-surface">
                    {formatMs(prevEnd)}–{formatMs(line.startMs)} · {Math.round(gap / 1000)} s nichts gehört
                  </p>
                )}
                <div className="flex items-start gap-2 px-3 sm:px-4 py-2">
                  <button
                    onClick={() => void player.playFrom(take.song.spotifyId, line.startMs)}
                    title="Ab hier abspielen"
                    aria-label={`Ab ${formatMs(line.startMs)} abspielen`}
                    className="group flex items-center gap-1 flex-shrink-0 min-h-[28px] -my-1 pr-1 text-[11px] font-mono tabular-nums
                               text-foreground-subtle hover:text-accent transition-colors"
                  >
                    <Play size={10} strokeWidth={2.5} className="opacity-60 group-hover:opacity-100" />
                    {formatMs(line.startMs)}
                  </button>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-foreground leading-snug break-words">
                      {line.text}
                      {line.repeat && (
                        <span
                          className="inline-flex items-center gap-0.5 ml-2 align-middle text-[10px] text-foreground-subtle"
                          title="vizzy hat diese Zeile als Wiederholung erkannt"
                        >
                          <Repeat size={10} strokeWidth={2} />
                          Wdh.
                        </span>
                      )}
                    </p>
                    {compare && comparison && (
                      match ? (
                        <p className="text-[11px] text-foreground-muted leading-snug break-words mt-0.5">
                          <span className="text-foreground-subtle">im Text:</span> {match.line.text}
                        </p>
                      ) : (
                        <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-0.5">
                          steht so nicht im Text
                        </p>
                      )
                    )}
                  </div>
                  <div className="flex-shrink-0 text-right text-[10px] font-mono tabular-nums leading-snug">
                    <p className="text-foreground-subtle">
                      {((line.endMs - line.startMs) / 1000).toFixed(1).replace('.', ',')} s
                    </p>
                    {match && match.deltaMs == null && (
                      <p className="text-foreground-muted">→ Z. {match.line.lineNumber}</p>
                    )}
                    {match?.deltaMs != null && (
                      <p className={deltaTone(match.deltaMs)}>{formatDelta(match.deltaMs)}</p>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
        </ol>
      </div>

      {compare && comparison && comparison.unheard.length > 0 && (
        <details className="rounded-xl border border-edge bg-surface-raised px-3 sm:px-4 py-2.5">
          <summary className="text-xs font-semibold text-foreground cursor-pointer">
            Nicht gehörte Textzeilen ({comparison.unheard.length})
          </summary>
          <ul className="mt-2 space-y-1">
            {comparison.unheard.map((l) => (
              <li key={l.id} className="flex items-baseline gap-2 text-xs text-foreground-muted">
                <span className="text-[10px] font-mono tabular-nums text-foreground-subtle flex-shrink-0 w-9">
                  {l.timestampMs != null ? formatMs(l.timestampMs) : `Z. ${l.lineNumber}`}
                </span>
                <span className="break-words min-w-0">{l.text}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {/* ── What to do with it ───────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2">
        {take.songLyrics === 'none' && (
          <button
            onClick={() => adopt.mutate()}
            disabled={adopt.isPending}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-accent text-black text-xs font-semibold
                       hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            {adopt.isPending ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} strokeWidth={2.5} />}
            Als Entwurf übernehmen
          </button>
        )}
        {times.length > 0 && (
          <button
            onClick={() => adoptTimes.mutate()}
            disabled={adoptTimes.isPending}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-accent text-black text-xs font-semibold
                       hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            {adoptTimes.isPending ? <Loader2 size={13} className="animate-spin" /> : <Clock size={13} strokeWidth={2.5} />}
            Nur die Zeiten übernehmen ({times.length})
          </button>
        )}
        <button
          onClick={() => review.mutate(!take.reviewedAt)}
          disabled={review.isPending}
          className={[
            'flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50',
            take.reviewedAt || take.songLyrics === 'none' || times.length > 0
              ? 'border border-edge text-foreground-muted hover:text-foreground'
              : 'bg-accent text-black hover:opacity-90',
          ].join(' ')}
        >
          {take.reviewedAt ? <RotateCcw size={13} strokeWidth={2} /> : <CheckCheck size={13} strokeWidth={2} />}
          {take.reviewedAt ? 'Wieder öffnen' : 'Erledigt'}
        </button>
        {confirmDelete ? (
          <>
            <button
              onClick={() => remove.mutate()}
              disabled={remove.isPending}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-500/40 text-xs font-semibold
                         text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-50"
            >
              {remove.isPending && <Loader2 size={13} className="animate-spin" />}
              Aufnahme löschen
            </button>
            <button
              onClick={() => setConfirmDelete(false)}
              className="px-3 py-2 rounded-lg text-xs text-foreground-subtle hover:text-foreground-muted transition-colors"
            >
              Behalten
            </button>
          </>
        ) : (
          <button
            onClick={() => setConfirmDelete(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-edge text-xs text-foreground-subtle
                       hover:text-foreground-muted transition-colors"
          >
            <Trash2 size={13} strokeWidth={2} />
            Löschen
          </button>
        )}
        {take.reviewedAt && (
          <span className="text-[11px] text-foreground-subtle">Erledigt am {formatDate(take.reviewedAt)}</span>
        )}
      </div>
    </div>
  )
}
