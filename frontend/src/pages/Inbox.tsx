import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AudioLines, CheckCheck } from 'lucide-react'
import api from '../services/api'
import type { LyricsTakeListItem } from '../types'
import TrackCover from '../components/TrackCover'
import QueryError from '../components/QueryError'
import TakeDetail from '../components/inbox/TakeDetail'
import SyncLog from '../components/inbox/SyncLog'
import { queryHasNoData } from '../lib/queryState'
import { takeHeard, timeAgo } from '../lib/format'

type Filter = 'open' | 'done' | 'all'

const STATE: Record<LyricsTakeListItem['songLyrics'], string> = {
  none: 'kein Text',
  text: 'Text ohne Zeiten',
  synced: 'synchron',
}

const TAKES_KEY = ['lyrics-takes']

function tabClass(active: boolean): string {
  return [
    'px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors',
    active
      ? 'border-accent text-foreground'
      : 'border-transparent text-foreground-muted hover:text-foreground',
  ].join(' ')
}

/**
 * The vizzy inbox: every take vizzy sent in, to go through one by one —
 * raw transcript, comparison with the song's text, done or delete. The second
 * tab is the sync log, the debug view of the connection itself.
 */
export default function Inbox({ tab = 'takes' }: { tab?: 'takes' | 'sync' }) {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [filter, setFilter] = useState<Filter>('open')

  const { data: takes = [], status, fetchStatus, isLoading } = useQuery<LyricsTakeListItem[]>({
    queryKey: TAKES_KEY,
    queryFn: () => api.get<LyricsTakeListItem[]>('/lyrics-takes').then((r) => r.data),
    staleTime: 30_000,
  })

  const openCount = takes.filter((t) => !t.reviewedAt).length
  const shown = useMemo(
    () =>
      takes.filter((t) =>
        filter === 'all' ? true : filter === 'open' ? !t.reviewedAt : !!t.reviewedAt,
      ),
    [takes, filter],
  )

  /** The take after `from` in the list as shown, else the one before. */
  const neighbour = useCallback(
    (from: string, step: 1 | -1 = 1): LyricsTakeListItem | undefined => {
      const i = shown.findIndex((t) => t.id === from)
      if (i < 0) return shown[0]
      return shown[i + step] ?? (step === 1 ? shown[i - 1] : undefined)
    },
    [shown],
  )

  const onHandled = useCallback(
    (handled: string) => {
      const next = neighbour(handled)
      navigate(next && next.id !== handled ? `/inbox/${next.id}` : '/inbox', { replace: true })
    },
    [neighbour, navigate],
  )

  // j / k walk the list, like every inbox
  useEffect(() => {
    if (tab !== 'takes') return
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      if (e.key !== 'j' && e.key !== 'k') return
      const target = id ? neighbour(id, e.key === 'j' ? 1 : -1) : shown[0]
      if (target && target.id !== id) {
        e.preventDefault()
        navigate(`/inbox/${target.id}`, { replace: !!id })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tab, id, shown, neighbour, navigate])

  const loadFailed = queryHasNoData(status, fetchStatus)

  return (
    <div className="px-4 sm:px-8 pt-8 pb-24 max-w-6xl mx-auto space-y-5">
      <div className={id ? 'hidden lg:block' : ''}>
        <p className="text-[11px] font-semibold text-foreground-subtle uppercase tracking-widest mb-1">vizzy</p>
        <h1 className="text-2xl font-bold text-foreground">Inbox</h1>
        <p className="text-sm text-foreground-muted mt-1">
          Was vizzy beim Hören mitgeschrieben hat, roh und mit Zeiten.
        </p>
      </div>

      <div className={`flex gap-1 border-b border-edge ${id ? 'hidden lg:flex' : ''}`}>
        <Link to="/inbox" className={tabClass(tab === 'takes')}>
          Aufnahmen
          {openCount > 0 && (
            <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-accent/15 text-accent text-[10px] font-semibold">
              {openCount}
            </span>
          )}
        </Link>
        <Link to="/inbox/sync" className={tabClass(tab === 'sync')}>
          Sync-Protokoll
        </Link>
      </div>

      {tab === 'sync' ? (
        <SyncLog />
      ) : loadFailed ? (
        <QueryError queryKey={TAKES_KEY} />
      ) : (
        <div className="lg:grid lg:grid-cols-[21rem_minmax(0,1fr)] lg:gap-5 lg:items-start">
          {/* ── The pile ──────────────────────────────────────────── */}
          <div className={`space-y-3 ${id ? 'hidden lg:block' : ''}`}>
            <div className="flex gap-1.5">
              {(
                [
                  ['open', `Offen${openCount ? ` (${openCount})` : ''}`],
                  ['done', 'Erledigt'],
                  ['all', 'Alle'],
                ] as [Filter, string][]
              ).map(([value, label]) => (
                <button
                  key={value}
                  onClick={() => setFilter(value)}
                  aria-pressed={filter === value}
                  className={[
                    'flex-1 py-1.5 rounded-lg text-xs font-medium transition-colors',
                    filter === value
                      ? 'bg-accent text-black'
                      : 'bg-surface-overlay text-foreground-muted hover:text-foreground',
                  ].join(' ')}
                >
                  {label}
                </button>
              ))}
            </div>

            {isLoading ? (
              <div className="space-y-1.5">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-16 rounded-xl bg-surface-raised border border-edge animate-pulse" />
                ))}
              </div>
            ) : shown.length === 0 ? (
              <div className="rounded-xl border border-edge bg-surface-raised px-4 py-8 text-center space-y-2">
                {takes.length > 0 && filter === 'open' ? (
                  <>
                    <CheckCheck size={20} strokeWidth={1.5} className="mx-auto text-accent" />
                    <p className="text-sm text-foreground-muted">Alles durchgesehen.</p>
                  </>
                ) : (
                  <>
                    <AudioLines size={20} strokeWidth={1.5} className="mx-auto text-foreground-subtle" />
                    <p className="text-sm text-foreground-muted max-w-[34ch] mx-auto">
                      {takes.length === 0
                        ? 'Noch keine Aufnahmen. vizzy schickt sie, wenn ein Song durchgelaufen ist und „Aufnahmen hochladen“ an ist.'
                        : 'Nichts in dieser Auswahl.'}
                    </p>
                    {takes.length === 0 && (
                      <Link to="/inbox/sync" className="inline-block text-xs text-accent hover:underline">
                        Im Sync-Protokoll nachsehen, ob vizzy ankommt
                      </Link>
                    )}
                  </>
                )}
              </div>
            ) : (
              <ul className="space-y-1.5">
                {shown.map((t) => {
                  const active = t.id === id
                  return (
                    <li key={t.id}>
                      <Link
                        to={`/inbox/${t.id}`}
                        aria-current={active ? 'true' : undefined}
                        className={[
                          'flex items-center gap-3 px-3 py-2.5 rounded-xl border transition-colors',
                          active
                            ? 'border-accent/50 bg-accent/5'
                            : 'border-edge bg-surface-raised hover:bg-surface-overlay',
                        ].join(' ')}
                      >
                        <TrackCover
                          src={t.song.imgUrl}
                          track={t.song.title}
                          artist={t.song.artist}
                          className="w-10 h-10 rounded-lg flex-shrink-0"
                          iconSize={14}
                        />
                        <div className="flex-1 min-w-0">
                          <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                            {!t.reviewedAt && (
                              <span className="w-1.5 h-1.5 rounded-full bg-accent flex-shrink-0" aria-label="offen" />
                            )}
                            <span className="truncate">{t.song.title}</span>
                          </p>
                          <p className="text-xs text-foreground-muted truncate">{t.song.artist}</p>
                          <p className="text-[11px] text-foreground-subtle truncate">
                            {t.lineCount} Zeilen · {takeHeard(t)} · {STATE[t.songLyrics]}
                          </p>
                        </div>
                        <span className="text-[10px] text-foreground-subtle flex-shrink-0 self-start mt-0.5">
                          {timeAgo(t.recordedAt)}
                        </span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            )}
            {shown.length > 1 && (
              <p className="hidden lg:block text-[11px] text-foreground-subtle">
                <kbd className="font-mono">j</kbd> / <kbd className="font-mono">k</kbd> geht durch die Liste.
              </p>
            )}
          </div>

          {/* ── The take ──────────────────────────────────────────── */}
          <div className={id ? '' : 'hidden lg:block'}>
            {id ? (
              <TakeDetail key={id} id={id} onHandled={onHandled} />
            ) : (
              <div className="rounded-xl border border-dashed border-edge px-4 py-16 text-center text-sm text-foreground-subtle">
                {shown.length > 0 ? 'Wähl links eine Aufnahme aus.' : 'Keine Aufnahme ausgewählt.'}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
