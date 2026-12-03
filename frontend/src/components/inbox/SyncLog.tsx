import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AudioLines, ChevronDown, Radio, Search, Trash2 } from 'lucide-react'
import api from '../../services/api'
import type { ApiTokenInfo, IntegrationEvent } from '../../types'
import QueryError from '../QueryError'
import { queryHasNoData } from '../../lib/queryState'
import { timeAgo } from '../../lib/format'

const KEY = ['integration-events']
const DAY = 86_400_000

type Filter = 'all' | 'take' | 'song' | 'error'
const FILTERS: [Filter, string][] = [
  ['all', 'Alles'],
  ['take', 'Aufnahmen'],
  ['song', 'Song-Abfragen'],
  ['error', 'Fehler'],
]

/** how a take sent without a Spotify id found its song */
const MATCHED: Record<string, string> = {
  known: 'über Titel einem bekannten Song zugeordnet',
  history: 'über den Hörverlauf zugeordnet',
  library: 'über die Bibliothek zugeordnet',
  spotify: 'über die Spotify-Suche zugeordnet',
}

const ICON = { ping: Radio, song: Search, take: AudioLines } as const

const failed = (e: IntegrationEvent) => e.status >= 400

/** A lookup vizzy made by title alone. Entries from before `byId` was
 *  recorded only tell when nothing was found: a hit carries the song's id. */
const withoutId = (e: IntegrationEvent) =>
  e.kind === 'song' && (e.detail.byId === false || (e.detail.byId == null && !e.detail.found && !e.detail.spotifyId))

function songName(e: IntegrationEvent): string {
  const { artist, title, spotifyId } = e.detail
  if (title) return artist ? `${artist} – ${title}` : title
  return spotifyId ?? 'ohne Angabe'
}

/** What happened, in one line. */
function describe(e: IntegrationEvent): { what: string; result: string } {
  const d = e.detail
  if (e.kind === 'ping') return { what: 'Verbindung geprüft', result: failed(e) ? (d.error ?? '') : 'ok' }
  if (e.kind === 'song') {
    return {
      what: `Song-Abfrage: ${songName(e)}`,
      result: failed(e)
        ? (d.error ?? '')
        : !d.found
          ? 'nicht bekannt'
          : d.lines
            ? `${d.lines} Zeilen, ${d.timedLines ?? 0} mit Zeit · ${d.tags ?? 0} Tags`
            : `bekannt, kein Text · ${d.tags ?? 0} Tags`,
    }
  }
  return {
    what: `Aufnahme: ${songName(e)}`,
    result: failed(e)
      ? `abgelehnt: ${d.error ?? ''}`
      : [
          `${d.lines ?? '?'} Zeilen ${d.created ? 'neu angelegt' : 'ersetzt (gleiche Aufnahme nochmal)'}`,
          d.matchedBy ? MATCHED[d.matchedBy] : null,
        ]
          .filter(Boolean)
          .join(' · '),
  }
}

function clock(iso: string): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return d.toDateString() === new Date().toDateString()
    ? time
    : `${d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })} ${time}`
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-edge bg-surface-raised px-3 py-2.5">
      <p className="text-[10px] text-foreground-subtle uppercase tracking-wider">{label}</p>
      <p className={`text-sm font-semibold mt-0.5 ${tone ?? 'text-foreground'}`}>{value}</p>
    </div>
  )
}

/**
 * The debug view for the vizzy connection: every call vizzy made with an API
 * token and how it ended. Answers "did that take arrive, and if not, why".
 */
export default function SyncLog() {
  const queryClient = useQueryClient()
  const [filter, setFilter] = useState<Filter>('all')
  const [open, setOpen] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  const { data: events = [], status, fetchStatus, isLoading, dataUpdatedAt } = useQuery<IntegrationEvent[]>({
    queryKey: KEY,
    queryFn: () => api.get<IntegrationEvent[]>('/integrations/events').then((r) => r.data),
    // a log is for watching things arrive
    refetchInterval: 10_000,
  })
  const { data: tokens = [] } = useQuery<ApiTokenInfo[]>({
    queryKey: ['api-tokens'],
    queryFn: () => api.get<ApiTokenInfo[]>('/api-tokens').then((r) => r.data),
    staleTime: 60_000,
  })

  const clear = useMutation({
    mutationFn: () => api.delete('/integrations/events'),
    onSuccess: () => {
      setConfirmClear(false)
      queryClient.setQueryData<IntegrationEvent[]>(KEY, [])
    },
  })

  if (queryHasNoData(status, fetchStatus)) {
    return <QueryError queryKey={KEY} message="Das Sync-Protokoll konnte nicht geladen werden." />
  }

  // "now" is when the log was last fetched — every 10 seconds
  const now = dataUpdatedAt
  const today = events.filter((e) => now - new Date(e.createdAt).getTime() < DAY)
  const lookups = today.filter((e) => e.kind === 'song' && !failed(e))
  const known = lookups.filter((e) => e.detail.found).length
  const errors = today.filter(failed).length
  const last = events[0]
  const lastTake = events.find((e) => e.kind === 'take' && !failed(e))
  const blind = lookups.filter(withoutId).length
  // a vizzy from before 3 Dec 2026 keeps takes of songs it has no Spotify id
  // for; when it asks by title all day and no take arrives, that is why
  const noIds = blind >= 3 && blind >= lookups.length - known && !today.some((e) => e.kind === 'take')

  const shown = events.filter((e) =>
    filter === 'all' ? true : filter === 'error' ? failed(e) : e.kind === filter,
  )

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <Stat label="Letzter Kontakt" value={last ? timeAgo(last.createdAt) : 'noch keiner'} />
        <Stat label="Letzte Aufnahme" value={lastTake ? timeAgo(lastTake.createdAt) : 'noch keine'} />
        <Stat
          label="Songs bekannt (24 h)"
          value={lookups.length ? `${known} von ${lookups.length}` : '–'}
        />
        <Stat
          label="Fehler (24 h)"
          value={String(errors)}
          tone={errors > 0 ? 'text-red-600 dark:text-red-400' : undefined}
        />
      </div>

      {noIds && (
        <div role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 sm:px-4 py-3">
          <p className="text-xs font-semibold text-foreground">
            vizzy kommt an, kennt aber keine Spotify-ID
          </p>
          <p className="text-[11px] text-foreground-muted mt-1 leading-relaxed">
            {blind} Song-Abfragen der letzten 24 Stunden kamen nur mit Titel und Künstler, und keine Aufnahme
            ist angekommen. Ein älteres vizzy schickt Aufnahmen solcher Songs nicht ab („ohne Spotify-ID,
            bleibt lokal“). Ein aktuelles schickt sie trotzdem, und der Song wird hier über Titel und Künstler
            gefunden: vizzy aktualisieren, dort unter Lyrics → Aufnahmen prüfen, dass „An Lyrics Helper senden“
            auf automatisch steht, und für Liegengebliebenes „Alle hochladen“ drücken.
          </p>
        </div>
      )}

      <div className="rounded-xl border border-edge bg-surface-raised px-3 sm:px-4 py-3">
        <p className="text-xs font-semibold text-foreground">Tokens</p>
        {tokens.length === 0 ? (
          <p className="text-[11px] text-foreground-muted mt-1">
            Noch kein Token. vizzy braucht einen aus{' '}
            <Link to="/settings" className="text-accent hover:underline">
              Einstellungen → Verbundene Apps
            </Link>
            .
          </p>
        ) : (
          <ul className="mt-1.5 space-y-1">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-wrap items-baseline gap-x-2 text-[11px]">
                <span className="text-foreground font-medium">{t.name}</span>
                <span className="font-mono text-foreground-subtle">{t.prefix}…</span>
                <span className="text-foreground-muted">
                  {t.lastUsedAt ? `zuletzt benutzt ${timeAgo(t.lastUsedAt)}` : 'nie benutzt'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {FILTERS.map(([value, label]) => (
          <button
            key={value}
            onClick={() => setFilter(value)}
            aria-pressed={filter === value}
            className={[
              'px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors',
              filter === value
                ? 'bg-accent text-black'
                : 'bg-surface-overlay text-foreground-muted hover:text-foreground',
            ].join(' ')}
          >
            {label}
          </button>
        ))}
        <span className="flex-1" />
        {events.length > 0 &&
          (confirmClear ? (
            <>
              <button
                onClick={() => clear.mutate()}
                disabled={clear.isPending}
                className="text-xs font-semibold text-red-600 dark:text-red-400 disabled:opacity-40"
              >
                Wirklich leeren
              </button>
              <button
                onClick={() => setConfirmClear(false)}
                className="text-xs text-foreground-subtle hover:text-foreground-muted"
              >
                Abbrechen
              </button>
            </>
          ) : (
            <button
              onClick={() => setConfirmClear(true)}
              className="flex items-center gap-1.5 text-xs text-foreground-subtle hover:text-foreground-muted"
            >
              <Trash2 size={12} strokeWidth={2} />
              Protokoll leeren
            </button>
          ))}
      </div>

      <div className="rounded-xl border border-edge bg-surface-raised overflow-hidden divide-y divide-edge/60">
        {isLoading ? (
          <div className="px-4 py-3">
            <div className="h-3 w-40 rounded-full bg-surface-overlay animate-pulse" />
          </div>
        ) : shown.length === 0 ? (
          <p className="px-4 py-6 text-xs text-foreground-muted text-center">
            {events.length === 0
              ? 'Noch nichts angekommen. Sobald vizzy einen Song abfragt oder eine Aufnahme schickt, steht es hier.'
              : 'Nichts in dieser Auswahl.'}
          </p>
        ) : (
          shown.map((e) => {
            const Icon = ICON[e.kind]
            const { what, result } = describe(e)
            const bad = failed(e)
            const expanded = open === e.id
            return (
              <div key={e.id}>
                <button
                  onClick={() => setOpen(expanded ? null : e.id)}
                  aria-expanded={expanded}
                  className="w-full text-left flex items-start gap-2.5 px-3 sm:px-4 py-2.5 hover:bg-surface-overlay transition-colors"
                >
                  <Icon
                    size={13}
                    strokeWidth={2}
                    className={`mt-0.5 flex-shrink-0 ${bad ? 'text-red-600 dark:text-red-400' : 'text-foreground-subtle'}`}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-xs text-foreground break-words">{what}</p>
                    <p
                      className={`text-[11px] break-words ${bad ? 'text-red-600 dark:text-red-400' : 'text-foreground-muted'}`}
                    >
                      {result}
                      {!bad && withoutId(e) && ' · ohne Spotify-ID gefragt'}
                    </p>
                  </div>
                  <div className="flex-shrink-0 text-right text-[10px] font-mono tabular-nums text-foreground-subtle leading-snug">
                    <p>{clock(e.createdAt)}</p>
                    <p>
                      <span className={bad ? 'text-red-600 dark:text-red-400' : ''}>{e.status}</span> · {e.ms} ms
                    </p>
                  </div>
                  <ChevronDown
                    size={13}
                    className={`mt-0.5 flex-shrink-0 text-foreground-subtle transition-transform ${expanded ? 'rotate-180' : ''}`}
                  />
                </button>
                {expanded && (
                  <div className="px-3 sm:px-4 pb-3 space-y-2">
                    <pre className="rounded-lg bg-surface border border-edge p-2.5 text-[10px] font-mono text-foreground-muted overflow-x-auto select-all">
                      {JSON.stringify({ kind: e.kind, status: e.status, ms: e.ms, at: e.createdAt, ...e.detail }, null, 2)}
                    </pre>
                    <div className="flex flex-wrap gap-3 text-[11px]">
                      {e.detail.takeId && (
                        <Link to={`/inbox/${e.detail.takeId}`} className="text-accent hover:underline">
                          Aufnahme in der Inbox öffnen
                        </Link>
                      )}
                      {e.detail.spotifyId && (e.kind === 'take' || e.detail.found) && (
                        <Link to={`/songs/${e.detail.spotifyId}`} className="text-accent hover:underline">
                          Zum Song
                        </Link>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      <p className="text-[11px] text-foreground-subtle leading-relaxed">
        Aktualisiert sich alle 10 Sekunden, die letzten 150 Aufrufe. Aufrufe mit ungültigem Token stehen hier
        nicht (sie gehören zu keinem Konto), und was vizzy gar nicht erst abschickt, auch nicht: Aufnahmen ohne
        Titel und Künstler bleiben in vizzy liegen.
      </p>
    </div>
  )
}
