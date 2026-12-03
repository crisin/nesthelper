import { useState, useMemo, useRef, useCallback, useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  X, SlidersHorizontal, Maximize2, Minimize2, Zap, Check,
  SkipForward, ChevronLeft, ArrowUpRight, Languages, Play, Loader2, RotateCcw,
} from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import api from '../services/api'
import type { SongLyrics, LyricsSection, SavedLyric, LyricsFetchStatus } from '../types'
import {
  useViewerSettings,
  computeViewerStyle,
  loadPanelWidth,
  savePanelWidth,
  VIEWER_FONT_MAX,
  VIEWER_FONT_MIN,
} from '../hooks/useViewerSettings'
import ViewerSettingsPanel from './ViewerSettingsPanel'
import {
  interpolateProgress,
  readProgressMs,
  useNowPlaying,
  useProgressTick,
} from '../hooks/useNowPlaying'
import { formatMs } from '../lib/format'
import { usePlayer } from '../hooks/usePlayer'
import { useLyricsTranslation, LANG_LABELS } from '../hooks/useLyricsTranslation'
import { useUserScrollPause, useWakeLock } from '../hooks/useFollowScroll'
import { useSpotifyStatus } from '../hooks/useSpotifyStatus'
import PlayerControls from './PlayerControls'

// ─── Helpers ──────────────────────────────────────────────────────────────────

// Module-level const — evaluated once at import (intentional, matches project convention)
const isDesktop = typeof window !== 'undefined' && window.matchMedia('(min-width: 640px)').matches

/**
 * Lyrics without timestamps: where in the text the song probably is.
 * Assumes an intro and an outro without singing and an even pace in between —
 * rough, but enough to keep the right part of the text on screen.
 */
function lyricsWindow(durationMs: number) {
  const lead = Math.min(15_000, durationMs * 0.1)
  const tail = durationMs * 0.08
  return { lead, span: Math.max(1, durationMs - lead - tail) }
}

/** Song position → fraction of the text (0–1). */
function progressToFraction(progressMs: number, durationMs: number): number {
  const { lead, span } = lyricsWindow(durationMs)
  return Math.max(0, Math.min(1, (progressMs - lead) / span))
}

/** Fraction of the text → estimated song position. */
function fractionToProgress(fraction: number, durationMs: number): number {
  const { lead, span } = lyricsWindow(durationMs)
  return lead + Math.max(0, Math.min(1, fraction)) * span
}

// ─── Props ────────────────────────────────────────────────────────────────────

export interface LyricsViewerProps {
  track:        string
  artist:       string
  artists?:     string[]
  imgUrl?:      string | null
  lyrics:       string
  /**
   * Receives the song shown at close time. It differs from `spotifyId` when
   * the viewer followed Spotify to another track.
   */
  onClose:      (shownSpotifyId?: string) => void
  authorLabel?: string
  /** When provided: fetches structured lyrics, enables karaoke + sync mode */
  spotifyId?:   string
}

/** The track the viewer switched to after Spotify moved on. */
interface FollowedTrack {
  /** `spotifyId` prop this was derived from — stale once the prop changes. */
  from:      string | undefined
  spotifyId: string
  track:     string
  artist:    string
  artists:   string[]
  imgUrl:    string | null
}

// ─── Section label ────────────────────────────────────────────────────────────

function SectionLabel({
  label, isOverlay, borderColor,
}: {
  label: string
  isOverlay: boolean
  borderColor: string
}) {
  return (
    <div
      className="flex items-center gap-2 mt-5 mb-1 first:mt-0"
      aria-label={`Abschnitt: ${label}`}
    >
      <span
        className="text-[10px] font-semibold uppercase tracking-widest"
        style={{ opacity: 0.38, color: isOverlay ? '#fff' : 'inherit' }}
      >
        {label}
      </span>
      <div className="flex-1 h-px" style={{ background: isOverlay ? 'rgba(255,255,255,0.12)' : borderColor, opacity: 0.5 }} />
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function LyricsViewer({
  track: propTrack, artist: propArtist, artists: propArtists, imgUrl: propImgUrl,
  lyrics: propLyrics, onClose, authorLabel, spotifyId: propSpotifyId,
}: LyricsViewerProps) {
  const queryClient = useQueryClient()
  const location    = useLocation()

  // ── Follow Spotify ───────────────────────────────────────────────────────
  // While the shown song is the one playing, a track change in Spotify swaps
  // the viewer to the new track. A viewer opened on some other song stays put.
  const [syncMode, setSyncMode] = useState(false)
  const { data: currentTrack, dataUpdatedAt } = useNowPlaying({
    fast: true,
    poll: !!propSpotifyId && syncMode,
  })
  const [followed, setFollowed] = useState<FollowedTrack | null>(null)
  // Only valid for the props it was derived from: callers that pass the
  // playing track themselves (NowPlayingBar) already move along.
  const follow = followed && followed.from === propSpotifyId ? followed : null

  const spotifyId = follow?.spotifyId ?? propSpotifyId
  const track     = follow?.track     ?? propTrack
  const artist    = follow?.artist    ?? propArtist
  const artists   = follow ? follow.artists : propArtists
  const imgUrl    = follow ? follow.imgUrl  : propImgUrl
  const lyrics    = follow ? ''             : propLyrics

  const playingItem = currentTrack?.item ?? null
  const lastPlayingId = useRef(playingItem?.id)
  useEffect(() => {
    const prev = lastPlayingId.current
    lastPlayingId.current = playingItem?.id
    if (!playingItem || !prev || prev === playingItem.id) return
    // Switching mid-sync would throw away the tapped timestamps.
    if (!spotifyId || prev !== spotifyId || syncMode) return
    setFollowed({
      from:      propSpotifyId,
      spotifyId: playingItem.id,
      track:     playingItem.name,
      artist:    playingItem.artists[0]?.name ?? '',
      artists:   playingItem.artists.map((a) => a.name),
      imgUrl:    playingItem.album.images[0]?.url ?? null,
    })
    // Keyed on the playing id only: a re-render must not re-run the switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playingItem?.id])

  // A song the viewer switched to (by following, or because the caller passes
  // the playing track) goes into the library, which also starts the lyrics
  // fetch. Same key as the song page, so opening it afterwards is instant.
  const openedWith = useRef(propSpotifyId)
  const switched = !!spotifyId && spotifyId !== openedWith.current
  const { data: ensured } = useQuery<SavedLyric>({
    queryKey: ['saved-lyrics-by-spotify', spotifyId],
    queryFn: async () => {
      const r = await api.get<SavedLyric>(`/saved-lyrics/by-spotify/${spotifyId}`)
      void queryClient.invalidateQueries({ queryKey: ['saved-lyrics'] })
      return r.data
    },
    enabled: switched,
    staleTime: 5 * 60_000,
    retry: false,
  })
  // The list carries the live fetchStatus; the ensure answer is a snapshot.
  const { data: bookmarks } = useQuery<SavedLyric[]>({
    queryKey: ['saved-lyrics'],
    queryFn: () => api.get<SavedLyric[]>('/saved-lyrics').then((r) => r.data),
    enabled: switched && !!ensured,
  })
  const fetchStatus: LyricsFetchStatus | undefined = switched
    ? (bookmarks?.find((b) => b.song?.spotifyId === spotifyId)?.song?.fetchStatus
      ?? ensured?.song?.fetchStatus)
    : undefined
  const fetching = fetchStatus === 'FETCHING'

  const close = () => onClose(spotifyId)

  // ── Settings ────────────────────────────────────────────────────────────
  const { s, set, reset } = useViewerSettings()

  // ── Local state ──────────────────────────────────────────────────────────
  const [showSettings,       setShowSettings]       = useState(false)
  const [showMobileSettings, setShowMobileSettings] = useState(false)
  const [fullscreen,         setFullscreen]          = useState(false)

  // Sync mode
  const [syncIndex,  setSyncIndex]  = useState(0)
  const [pendingTs,  setPendingTs]  = useState<{ id: string; timestampMs: number | null }[]>([])

  // Panel width (desktop)
  const panelWidthRef = useRef(loadPanelWidth())
  const [panelWidth,  setPanelWidth] = useState(panelWidthRef.current)

  const activeLineRef = useRef<HTMLDivElement | null>(null)
  const syncLineRef   = useRef<HTMLDivElement | null>(null)
  /** The scrolling area, and the lyrics block inside it. */
  const scrollRef     = useRef<HTMLDivElement | null>(null)
  const contentRef    = useRef<HTMLDivElement | null>(null)
  const { isPaused: scrollPaused, resume: resumeFollow } = useUserScrollPause(scrollRef)

  const player = usePlayer()
  const spotifyConnected = !!useSpotifyStatus().data?.connected
  // Reading along is minutes without touching the screen.
  useWakeLock(true)

  // ── Queries ───────────────────────────────────────────────────────────────

  const { data: songLyrics } = useQuery<SongLyrics | null>({
    queryKey: ['lyrics', spotifyId],
    queryFn:  () => api.get<SongLyrics | null | ''>(`/songs/${spotifyId}/lyrics`).then((r) => r.data || null),
    enabled:  !!spotifyId,
    staleTime: 60_000,
    // An LRCLib lookup usually lands within a second or two
    refetchInterval: fetching ? 2_000 : false,
  })

  // Pick up DONE/FAILED from the queue while nothing has arrived yet, and
  // fetch the lyrics once more on the flip — the poll above may have stopped
  // one tick before they landed (same as LyricsEditor).
  const hasLyrics = !!songLyrics
  useEffect(() => {
    if (!fetching || hasLyrics) return
    const id = setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: ['saved-lyrics'] })
    }, 8_000)
    return () => clearInterval(id)
  }, [fetching, hasLyrics, queryClient])
  const prevFetching = useRef(fetching)
  useEffect(() => {
    if (prevFetching.current && !fetching) {
      void queryClient.invalidateQueries({ queryKey: ['lyrics', spotifyId] })
    }
    prevFetching.current = fetching
  }, [fetching, spotifyId, queryClient])

  const saveTimestamps = useMutation({
    mutationFn: (lines: { id: string; timestampMs: number | null }[]) =>
      api.patch(`/songs/${spotifyId}/lyrics/timestamps`, { lines }).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['lyrics', spotifyId] })
      setSyncMode(false)
      setSyncIndex(0)
      setPendingTs([])
    },
  })

  // ── Derived values ────────────────────────────────────────────────────────

  const isMatchingTrack = !!spotifyId && currentTrack?.item?.id === spotifyId
  const isPlaying       = currentTrack?.is_playing ?? false
  useProgressTick(isMatchingTrack && isPlaying, 250)
  const progressMs      = interpolateProgress(currentTrack, dataUpdatedAt)
  const songDuration    = isMatchingTrack ? (currentTrack?.item?.duration_ms ?? 0) : 0

  const lines        = useMemo(() => songLyrics?.lines    ?? [], [songLyrics])
  const sections     = useMemo(() => songLyrics?.sections ?? [], [songLyrics])
  const nonEmptyLines = lines.filter((l) => l.text.trim())
  const hasTimestamps = nonEmptyLines.some((l) => l.timestampMs != null)

  const translation = useLyricsTranslation(
    spotifyId,
    s.showTranslation && !syncMode && nonEmptyLines.length > 0,
    songLyrics?.version,
  )

  /** Map lineNumber → section for fast lookup in render */
  const sectionByLine = useMemo(() => {
    const map = new Map<number, LyricsSection>()
    for (const sec of sections) map.set(sec.startLine, sec)
    return map
  }, [sections])

  /** Active karaoke line id */
  const activeLineId = useMemo(() => {
    if (!isMatchingTrack || !hasTimestamps) return null
    const timedLines = lines.filter((l) => l.timestampMs != null)
    if (!timedLines.length) return null
    let active = timedLines[0]
    for (const line of timedLines) {
      if (line.timestampMs! <= progressMs) active = line
      else break
    }
    return active.id
  }, [isMatchingTrack, hasTimestamps, progressMs, lines])

  // Auto-scroll active line into view — unless the user just scrolled away
  // to read ahead; then it waits a few seconds before taking over again.
  useEffect(() => {
    if (activeLineId && activeLineRef.current && !scrollPaused()) {
      activeLineRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [activeLineId, scrollPaused])

  // Sync mode: keep the line to tap next in the middle. Tapping through a long
  // text used to leave the current line somewhere below the fold.
  useEffect(() => {
    if (syncMode) syncLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [syncMode, syncIndex])

  // No timestamps: scroll along with the song position instead. Runs per
  // animation frame off the interpolated position, so it glides.
  const hasText = lines.length > 0 || !!(lyrics || songLyrics?.rawText)
  const followUntimed =
    s.autoScroll && isMatchingTrack && isPlaying && !hasTimestamps && !syncMode && hasText && songDuration > 0
  useEffect(() => {
    if (!followUntimed) return
    let raf = 0
    // Own float position: scrollTop itself is rounded to whole pixels.
    let pos = scrollRef.current?.scrollTop ?? 0
    const step = () => {
      const el = scrollRef.current
      const content = contentRef.current
      if (el && content) {
        const max = el.scrollHeight - el.clientHeight
        if (scrollPaused() || Math.abs(el.scrollTop - pos) > 2) {
          // The user (or a resize) moved it — carry on from where it is.
          pos = el.scrollTop
        }
        if (max > 0 && !scrollPaused()) {
          const fraction = progressToFraction(readProgressMs(queryClient), songDuration)
          // The part being sung sits a bit above the middle.
          const target = Math.max(0, Math.min(max,
            content.offsetTop + fraction * content.offsetHeight - el.clientHeight * 0.4))
          const diff = target - pos
          pos = Math.abs(diff) < 0.5 ? target : pos + diff * 0.06
          el.scrollTop = pos
        }
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [followUntimed, songDuration, queryClient, scrollPaused])

  // Lock body scroll
  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [])

  // ── Keyboard shortcuts ────────────────────────────────────────────────────

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (e.key === 'Escape') {
        if (showMobileSettings) { setShowMobileSettings(false); return }
        if (syncMode) { setSyncMode(false); setSyncIndex(0); setPendingTs([]); return }
        if (fullscreen) { setFullscreen(false); return }
        close()
      }
      if ((e.key === 'f' || e.key === 'F') && !syncMode) setFullscreen((v) => !v)
      if (syncMode && e.key === ' ') { e.preventDefault(); handleSyncTap() }
      if (!syncMode && isMatchingTrack) {
        // On a focused button the browser already turns Space into a click.
        if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); void player.toggle() }
        if (e.key === 'ArrowLeft')  { e.preventDefault(); jumpLine(-1) }
        if (e.key === 'ArrowRight') { e.preventDefault(); jumpLine(1) }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncMode, syncIndex, pendingTs, fullscreen, showMobileSettings, spotifyId, isMatchingTrack, activeLineId])

  // ── Resize handle (desktop) ───────────────────────────────────────────────

  const onResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = panelWidthRef.current
    const onMove = (me: MouseEvent) => {
      const newW = Math.max(380, Math.min(window.innerWidth - 32, startW + me.clientX - startX))
      panelWidthRef.current = newW
      setPanelWidth(newW)
    }
    const onUp = () => {
      savePanelWidth(panelWidthRef.current)
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }, [])

  // ── Play from a line ──────────────────────────────────────────────────────

  /**
   * Where a line starts: its timestamp, or — in a text without any timestamps
   * while this song is playing — an estimate from its place in the text.
   */
  function lineStartMs(line: { timestampMs?: number | null }, index: number): number | null {
    if (line.timestampMs != null) return line.timestampMs
    if (!hasTimestamps && songDuration > 0 && lines.length > 1) {
      return fractionToProgress(index / (lines.length - 1), songDuration)
    }
    return null
  }

  function playFromLine(ms: number) {
    if (!spotifyId) return
    // Dragging across text to select it is not a tap on the line.
    if (window.getSelection()?.toString()) return
    resumeFollow()
    void player.playFrom(spotifyId, ms)
  }

  /** Arrow keys: previous / next timestamped line. */
  function jumpLine(direction: -1 | 1) {
    const timed = lines.filter((l) => l.timestampMs != null && l.text.trim())
    if (!timed.length || !spotifyId) return
    const at = timed.findIndex((l) => l.id === activeLineId)
    const target = timed[Math.max(0, Math.min(timed.length - 1, at + direction))]
    resumeFollow()
    void player.playFrom(spotifyId, target.timestampMs!)
  }

  // ── Sync mode logic ───────────────────────────────────────────────────────

  function startSync() {
    setPendingTs(nonEmptyLines.map((l) => ({ id: l.id, timestampMs: l.timestampMs ?? null })))
    setSyncIndex(0)
    setSyncMode(true)
  }

  function handleSyncTap() {
    if (syncIndex >= nonEmptyLines.length) return
    const line = nonEmptyLines[syncIndex]
    // Read at tap time, not from the last render — up to a tick more precise.
    const tapMs = readProgressMs(queryClient)
    setPendingTs((prev) => {
      const next = [...prev]
      const idx  = next.findIndex((p) => p.id === line.id)
      if (idx >= 0) next[idx] = { id: line.id, timestampMs: tapMs }
      else next.push({ id: line.id, timestampMs: tapMs })
      return next
    })
    setSyncIndex((i) => i + 1)
  }

  function handleSyncSkip()  { setSyncIndex((i) => i + 1) }
  function handleSyncBack()  { setSyncIndex((i) => Math.max(0, i - 1)) }
  function handleSyncSave()  { saveTimestamps.mutate(pendingTs) }

  // ── Derived style ─────────────────────────────────────────────────────────

  const computed = computeViewerStyle(s)
  const {
    effectiveBg, effectiveText, borderColor, sheetBg,
    isOverlay, fontStack, lineHeight, letterSpacing,
    overlayPanelBg, overlayPanelText, overlayBorder,
  } = computed

  const displayArtist = artists?.join(', ') || artist

  const sheetTextColor = effectiveText || (isOverlay ? '#fff' : 'var(--color-foreground)')

  const sheetStyle: React.CSSProperties = {
    background: sheetBg,
    color:      sheetTextColor,
    fontFamily: fontStack,
  }

  const sheetBorderColor = s.bgMode === 'solid' ? borderColor : 'transparent'

  const sheetClass = fullscreen
    ? 'absolute inset-0 z-10 flex flex-col overflow-hidden'
    : 'relative z-10 w-full sm:mx-4 rounded-t-2xl sm:rounded-2xl border shadow-2xl flex flex-col overflow-hidden'

  const sheetDimensionStyle: React.CSSProperties = fullscreen
    ? {}
    : isDesktop
      ? { width: panelWidth, maxWidth: 'calc(100vw - 32px)', maxHeight: '88vh' }
      : { maxHeight: '88vh' }

  // Header button style — adapts to overlay/dark bg
  const headerBtnStyle: React.CSSProperties = {
    opacity: 0.45,
    color: isOverlay ? '#fff' : 'inherit',
  }

  // Settings panel bg (desktop inline panel)
  const settingsPanelStyle: React.CSSProperties = isOverlay
    ? { background: overlayPanelBg, borderColor: overlayBorder, color: overlayPanelText }
    : { background: effectiveBg || 'var(--color-surface)', borderColor }

  // Progress bar
  const progressPct  = songDuration > 0 ? (progressMs / songDuration) * 100 : 0

  const syncDone = syncMode && syncIndex >= nonEmptyLines.length

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/55"
        onClick={syncMode || showMobileSettings ? undefined : close}
      />

      {/* Sheet */}
      <div
        className={sheetClass}
        style={{ ...sheetStyle, borderColor: sheetBorderColor, ...sheetDimensionStyle }}
      >
        {/* ── Background image layer (cover / ambient) ── */}
        {s.bgMode !== 'solid' && imgUrl && (
          <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none" aria-hidden>
            <img
              src={imgUrl}
              alt=""
              className="w-full h-full object-cover"
              style={{
                filter: `blur(${s.bgMode === 'ambient' ? Math.max(s.bgBlur, 24) : s.bgBlur}px) saturate(110%)`,
                transform: 'scale(1.08)', // prevents blur edge artifacts
                opacity: s.bgMode === 'ambient' ? Math.min(0.6, s.bgDim + 0.1) : 1,
              }}
            />
            {s.bgMode === 'cover' && (
              <div className="absolute inset-0" style={{ background: `rgba(0,0,0,${s.bgDim})` }} />
            )}
          </div>
        )}

        {/* ── Resize handle — desktop only, not fullscreen ── */}
        {!fullscreen && (
          <div
            className="absolute top-0 right-0 bottom-0 w-3 cursor-col-resize select-none hidden sm:block z-20"
            onMouseDown={onResizeStart}
            title="Breite anpassen"
          >
            <div
              className="absolute right-0.5 top-1/2 -translate-y-1/2 w-0.5 h-10 rounded-full opacity-0 hover:opacity-100 transition-opacity duration-150"
              style={{ background: borderColor }}
            />
          </div>
        )}

        {/* ── All content — sits above the bg image layer ── */}
        <div className="relative z-10 flex flex-col flex-1 overflow-hidden">

          {/* Drag handle — mobile, not fullscreen */}
          {!fullscreen && (
            <div className="sm:hidden flex justify-center pt-3 pb-1 flex-shrink-0">
              <div className="w-8 h-1 rounded-full" style={{ background: borderColor + '66' }} />
            </div>
          )}

          {/* ── Header ── */}
          <div
            className="flex items-center gap-2.5 px-4 py-3 border-b flex-shrink-0"
            style={{ borderColor: isOverlay ? 'rgba(255,255,255,0.1)' : borderColor }}
          >
            {imgUrl && !isOverlay && (
              <img src={imgUrl} alt={track} className="w-8 h-8 rounded-lg object-cover flex-shrink-0" />
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold truncate leading-tight">{track}</p>
              <p className="text-xs truncate" style={{ opacity: 0.5 }}>{displayArtist}</p>
              {authorLabel && (
                <p className="text-[10px] truncate mt-0.5" style={{ opacity: 0.4 }}>{authorLabel}</p>
              )}
            </div>

            {/* Song page link */}
            {spotifyId && location.pathname !== `/songs/${spotifyId}` && (
              <Link
                to={`/songs/${spotifyId}`}
                onClick={() => onClose()}
                title="Song ansehen"
                aria-label="Song ansehen"
                /* Was desktop-only, but on a phone the fullscreen viewer covers
                   everything — this is the only way out to the song page. */
                className="flex flex-shrink-0 w-9 h-9 sm:w-7 sm:h-7 items-center justify-center rounded-lg hover:opacity-80 transition-opacity"
                style={headerBtnStyle}
              >
                <ArrowUpRight size={14} strokeWidth={1.75} />
              </Link>
            )}

            {/* Font size pill — header quick-access */}
            {!syncMode && (
              <div
                className="flex items-center flex-shrink-0 rounded-lg p-0.5"
                style={isOverlay
                  ? { background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.15)' }
                  : { background: 'var(--color-surface)', border: `1px solid ${borderColor}` }
                }
              >
                <button
                  onClick={() => set('fontSize', Math.max(VIEWER_FONT_MIN, +(s.fontSize - 0.1).toFixed(2)))}
                  disabled={s.fontSize <= VIEWER_FONT_MIN}
                  aria-label="Verkleinern"
                  className="w-7 h-7 flex items-center justify-center rounded-md text-xs font-bold disabled:opacity-25"
                  style={{ color: isOverlay ? '#fff' : 'inherit' }}
                >
                  A−
                </button>
                <button
                  onClick={() => set('fontSize', 1)}
                  className="px-1.5 h-7 flex items-center text-[11px] tabular-nums min-w-[36px] justify-center"
                  style={{ opacity: 0.55, color: isOverlay ? '#fff' : 'inherit' }}
                >
                  {Math.round(s.fontSize * 100)}%
                </button>
                <button
                  onClick={() => set('fontSize', Math.min(VIEWER_FONT_MAX, +(s.fontSize + (s.fontSize >= 2 ? 0.25 : 0.1)).toFixed(2)))}
                  disabled={s.fontSize >= VIEWER_FONT_MAX}
                  aria-label="Vergrößern"
                  className="w-7 h-7 flex items-center justify-center rounded-md text-xs font-bold disabled:opacity-25"
                  style={{ color: isOverlay ? '#fff' : 'inherit' }}
                >
                  A+
                </button>
              </div>
            )}

            {/* Sync mode button */}
            {!syncMode && spotifyId && nonEmptyLines.length > 0 && (
              <button
                onClick={startSync}
                aria-label="Sync-Modus"
                title="Timestamps synchronisieren"
                className="hidden sm:flex flex-shrink-0 w-7 h-7 items-center justify-center rounded-lg hover:opacity-80 transition-opacity"
                style={headerBtnStyle}
              >
                <Zap size={14} strokeWidth={1.75} />
              </button>
            )}

            {/* Settings — desktop */}
            {!syncMode && (
              <button
                onClick={() => setShowSettings((v) => !v)}
                aria-label="Einstellungen"
                className="hidden sm:flex flex-shrink-0 w-7 h-7 items-center justify-center rounded-lg hover:opacity-80 transition-opacity"
                style={{ ...headerBtnStyle, opacity: showSettings ? 0.9 : 0.45 }}
              >
                <SlidersHorizontal size={14} strokeWidth={1.75} />
              </button>
            )}

            {/* Settings — mobile */}
            {!syncMode && (
              <button
                onClick={() => setShowMobileSettings((v) => !v)}
                aria-label="Einstellungen"
                className="sm:hidden flex-shrink-0 w-7 h-7 flex items-center justify-center rounded-lg"
                style={{ ...headerBtnStyle, opacity: showMobileSettings ? 0.9 : 0.45 }}
              >
                <SlidersHorizontal size={14} strokeWidth={1.75} />
              </button>
            )}

            {/* Fullscreen toggle */}
            {!syncMode && (
              <button
                onClick={() => setFullscreen((v) => !v)}
                aria-label={fullscreen ? 'Vollbild verlassen' : 'Vollbild'}
                title={fullscreen ? 'Vollbild verlassen (F)' : 'Vollbild (F)'}
                className="hidden sm:flex flex-shrink-0 w-7 h-7 items-center justify-center rounded-lg hover:opacity-80 transition-opacity"
                style={{ ...headerBtnStyle, opacity: fullscreen ? 0.8 : 0.45 }}
              >
                {fullscreen ? <Minimize2 size={13} strokeWidth={1.75} /> : <Maximize2 size={13} strokeWidth={1.75} />}
              </button>
            )}

            {/* Close */}
            <button
              onClick={() => {
                if (syncMode) { setSyncMode(false); setSyncIndex(0); setPendingTs([]) }
                else close()
              }}
              aria-label="Schließen"
              className="flex-shrink-0 w-7 h-7 flex items-center justify-center rounded-lg hover:opacity-80 transition-opacity"
              style={headerBtnStyle}
            >
              <X size={15} strokeWidth={1.75} />
            </button>
          </div>

          {/* ── Karaoke progress bar ── */}
          {isMatchingTrack && !syncMode && songDuration > 0 && (
            <div
              className="flex-shrink-0 h-0.5"
              style={{ background: (isOverlay ? 'rgba(255,255,255,0.12)' : borderColor) + '44' }}
            >
              <div
                className="h-full transition-[width] duration-1000 ease-linear"
                style={{
                  width: `${progressPct}%`,
                  background: isOverlay ? 'rgba(255,255,255,0.6)' : (effectiveText || 'var(--color-accent)'),
                  opacity: 0.5,
                }}
              />
            </div>
          )}

          {/* ── Desktop settings panel ── */}
          {showSettings && !syncMode && (
            <div
              className="flex-shrink-0 px-4 py-4 border-b hidden sm:block"
              style={settingsPanelStyle}
            >
              <ViewerSettingsPanel
                s={s}
                set={set}
                reset={reset}
                imgUrl={imgUrl}
                isOverlay={isOverlay}
                borderColor={borderColor}
              />
            </div>
          )}

          {/* ── Translation status ── */}
          {s.showTranslation && !syncMode && (translation.isLoading || translation.error || translation.sameLanguage) && (
            <div
              className="flex-shrink-0 px-4 py-2 border-b flex items-center gap-2 text-[11px]"
              style={{ borderColor: isOverlay ? 'rgba(255,255,255,0.1)' : borderColor, opacity: 0.75 }}
            >
              {translation.isLoading ? (
                <>
                  <Loader2 size={11} className="animate-spin flex-shrink-0" />
                  Übersetzung wird erstellt…
                </>
              ) : translation.error ? (
                <>
                  <span className="flex-1 min-w-0 break-words">{translation.error}</span>
                  <button
                    onClick={translation.retry}
                    className="flex items-center gap-1 flex-shrink-0 underline underline-offset-2"
                  >
                    <RotateCcw size={10} strokeWidth={2} />
                    Nochmal
                  </button>
                </>
              ) : (
                <>Der Text ist schon auf {LANG_LABELS[translation.lang] ?? translation.lang} — nichts zu übersetzen.</>
              )}
            </div>
          )}

          {/* ── Sync mode banner ── */}
          {syncMode && !syncDone && (
            <div className="flex-shrink-0 px-4 py-2.5 border-b text-center" style={{ borderColor: isOverlay ? 'rgba(255,255,255,0.1)' : borderColor }}>
              <p className="text-xs font-medium" style={{ opacity: 0.7 }}>
                Tippe auf die Zeile, wenn sie gesungen wird — oder drücke{' '}
                <kbd
                  className="px-1 py-0.5 rounded text-[10px] font-mono"
                  style={{ background: isOverlay ? 'rgba(255,255,255,0.12)' : borderColor + '44' }}
                >
                  Leertaste
                </kbd>
              </p>
              <p className="text-[10px] mt-0.5" style={{ opacity: 0.4 }}>
                Zeile {syncIndex + 1} / {nonEmptyLines.length}
                {isPlaying && progressMs > 0 && (
                  <span className="ml-2">· {formatMs(progressMs)}</span>
                )}
              </p>
            </div>
          )}

          {/* ── Main lyrics content ── */}
          <div ref={scrollRef} className="flex-1 overflow-auto">
            {syncMode ? (
              // ─── Sync mode: tap-through ───────────────────────────────
              <div className="px-6 py-6 space-y-1">
                {syncDone ? (
                  <div className="flex flex-col items-center gap-4 py-12">
                    <p className="text-sm font-medium" style={{ opacity: 0.8 }}>
                      Alle Zeilen synchronisiert!
                    </p>
                    <div className="flex items-center gap-3">
                      <button
                        onClick={handleSyncSave}
                        disabled={saveTimestamps.isPending}
                        className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold"
                        style={{
                          background: isOverlay ? 'rgba(255,255,255,0.9)' : (effectiveText || 'var(--color-foreground)'),
                          color:      isOverlay ? '#000' : (effectiveBg || 'var(--color-surface)'),
                        }}
                      >
                        <Check size={14} strokeWidth={2.5} />
                        {saveTimestamps.isPending ? 'Speichern…' : 'Timestamps speichern'}
                      </button>
                      <button
                        onClick={() => { setSyncMode(false); setSyncIndex(0); setPendingTs([]) }}
                        className="text-xs"
                        style={{ opacity: 0.5 }}
                      >
                        Abbrechen
                      </button>
                    </div>
                  </div>
                ) : (
                  nonEmptyLines.map((line, idx) => {
                    const isCurrent = idx === syncIndex
                    const isDone    = idx < syncIndex
                    const ts        = pendingTs.find((p) => p.id === line.id)
                    return (
                      <div
                        key={line.id}
                        ref={isCurrent ? syncLineRef : null}
                        onClick={isCurrent ? handleSyncTap : undefined}
                        className={['rounded-lg px-3 py-2 transition-all', isCurrent ? 'cursor-pointer' : ''].join(' ')}
                        style={{
                          background:  isCurrent ? (isOverlay ? 'rgba(255,255,255,0.12)' : (effectiveText || 'var(--color-foreground)') + '15') : 'transparent',
                          opacity:     isDone ? 0.35 : isCurrent ? 1 : 0.6,
                          fontSize:    `${s.fontSize}rem`,
                          lineHeight,
                          fontWeight:  isCurrent ? Math.min(s.fontWeight + 100, 900) : s.fontWeight,
                          textAlign:   s.textAlign,
                          letterSpacing,
                        }}
                      >
                        <div className="flex items-center gap-2">
                          <span className="flex-1">{line.text}</span>
                          {ts?.timestampMs != null && (
                            <span className="text-[10px] tabular-nums flex-shrink-0" style={{ opacity: 0.4 }}>
                              {formatMs(ts.timestampMs)}
                            </span>
                          )}
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

            ) : spotifyId && lines.length > 0 ? (
              // ─── Karaoke / structured mode ─────────────────────────────
              <div
                ref={contentRef}
                className="px-6 py-6 space-y-0.5"
                style={{ textAlign: s.textAlign }}
              >
                {lines.map((line, lineIndex) => {
                  const isActive  = activeLineId === line.id
                  const isEmpty   = !line.text.trim()
                  const section   = sectionByLine.get(line.lineNumber)

                  if (isEmpty) return (
                    <div key={line.id}>
                      {s.showSections && section && (
                        <SectionLabel label={section.label} isOverlay={isOverlay} borderColor={borderColor} />
                      )}
                      <div className="h-4" />
                    </div>
                  )

                  const lineOpacity = activeLineId
                    ? isActive ? 1 : s.inactiveOpacity
                    : 1

                  const glowStyle = s.activeGlow && isActive
                    ? { textShadow: '0 0 24px currentColor, 0 0 8px currentColor' }
                    : {}

                  // Tap a line → the song plays from there.
                  const startMs = lineStartMs(line, lineIndex)
                  const translated = translation.lines?.[line.lineNumber - 1]

                  return (
                    <div key={line.id}>
                      {s.showSections && section && (
                        <SectionLabel label={section.label} isOverlay={isOverlay} borderColor={borderColor} />
                      )}
                      <div
                        ref={isActive ? activeLineRef : null}
                        onClick={startMs != null ? () => playFromLine(startMs) : undefined}
                        title={startMs != null
                          ? `Ab hier abspielen (${line.timestampMs == null ? 'ca. ' : ''}${formatMs(startMs)})`
                          : undefined}
                        className={[
                          'rounded-lg px-2 -mx-2 py-0.5 transition-all duration-300',
                          startMs != null ? 'cursor-pointer hover:bg-current/5 active:bg-current/10' : '',
                        ].join(' ')}
                        style={{
                          fontSize:     `${s.fontSize}rem`,
                          lineHeight,
                          fontWeight:   isActive ? Math.min(s.fontWeight + 100, 900) : s.fontWeight,
                          opacity:      lineOpacity,
                          letterSpacing,
                          ...glowStyle,
                        }}
                      >
                        {line.text}
                        {translated && (
                          <div
                            style={{
                              fontSize:   '0.72em',
                              lineHeight: 1.35,
                              fontWeight: 400,
                              opacity:    0.6,
                              textShadow: 'none',
                              paddingBottom: '0.35em',
                            }}
                          >
                            {translated}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>

            ) : (
              // ─── Plain text (fallback / reading mode) ──────────────────
              <div
                ref={contentRef}
                className="px-6 py-6 sm:px-8 sm:py-8"
                style={{ textAlign: s.textAlign }}
              >
                {(lyrics || songLyrics?.rawText) ? (
                  <p
                    className="whitespace-pre-wrap"
                    style={{
                      fontSize:     `${s.fontSize}rem`,
                      lineHeight,
                      fontWeight:   s.fontWeight,
                      letterSpacing,
                    }}
                  >
                    {lyrics || songLyrics?.rawText}
                  </p>
                ) : (
                  <p className="text-sm py-12 text-center" style={{ opacity: 0.4 }}>
                    {fetching
                      ? 'Lyrics werden gesucht…'
                      : fetchStatus === 'FAILED'
                        ? 'Keine Lyrics gefunden.'
                        : 'Noch keine Lyrics gespeichert.'}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* ── Player + translation bar ── */}
          {!syncMode && spotifyId && (spotifyConnected || nonEmptyLines.length > 0) && (
            <div
              className="flex-shrink-0 border-t flex items-center gap-2 px-3 py-1.5"
              style={{ borderColor: isOverlay ? 'rgba(255,255,255,0.1)' : borderColor }}
            >
              <span className="w-16 text-[11px] tabular-nums" style={{ opacity: 0.5 }}>
                {isMatchingTrack && songDuration > 0 && `${formatMs(progressMs)} / ${formatMs(songDuration)}`}
              </span>

              <div className="flex-1 flex justify-center">
                {!spotifyConnected ? null : isMatchingTrack ? (
                  <PlayerControls isPlaying={isPlaying} color={isOverlay ? '#fff' : 'inherit'} />
                ) : (
                  <button
                    onClick={() => { resumeFollow(); void player.playFrom(spotifyId, 0) }}
                    className="flex items-center gap-1.5 px-3 h-9 rounded-full text-xs font-medium hover:opacity-80 transition-opacity"
                    style={{ border: `1px solid ${isOverlay ? 'rgba(255,255,255,0.25)' : borderColor}` }}
                  >
                    <Play size={12} strokeWidth={2} fill="currentColor" />
                    Diesen Song abspielen
                  </button>
                )}
              </div>

              <div className="w-16 flex justify-end">
                {nonEmptyLines.length > 0 && (
                  <button
                    onClick={() => set('showTranslation', !s.showTranslation)}
                    aria-pressed={s.showTranslation}
                    aria-label="Übersetzung"
                    title={s.showTranslation
                      ? 'Übersetzung ausblenden'
                      : `Auf ${LANG_LABELS[s.translateTo] ?? s.translateTo} übersetzen`}
                    className="w-9 h-9 flex items-center justify-center rounded-full hover:opacity-80 transition-opacity"
                    style={{
                      opacity: s.showTranslation ? 1 : 0.5,
                      background: s.showTranslation
                        ? (isOverlay ? 'rgba(255,255,255,0.16)' : 'var(--color-surface-overlay)')
                        : 'transparent',
                    }}
                  >
                    <Languages size={15} strokeWidth={1.75} />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* ── Sync mode bottom controls ── */}
          {syncMode && !syncDone && (
            <div
              className="flex-shrink-0 border-t flex items-center gap-2 px-4 py-3"
              style={{ borderColor: isOverlay ? 'rgba(255,255,255,0.1)' : borderColor }}
            >
              <button
                onClick={handleSyncBack}
                disabled={syncIndex === 0}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs disabled:opacity-30"
                style={{ border: `1px solid ${isOverlay ? 'rgba(255,255,255,0.2)' : borderColor}` }}
              >
                <ChevronLeft size={12} strokeWidth={2} />
                Zurück
              </button>
              <button
                onClick={handleSyncTap}
                className="flex-1 py-2 rounded-xl text-sm font-semibold transition-opacity active:opacity-70"
                style={{
                  background: isOverlay ? 'rgba(255,255,255,0.9)' : (effectiveText || 'var(--color-foreground)'),
                  color:      isOverlay ? '#000' : (effectiveBg || 'var(--color-surface)'),
                }}
              >
                Jetzt ·&thinsp;{isPlaying && progressMs > 0 ? formatMs(progressMs) : '—'}
              </button>
              <button
                onClick={handleSyncSkip}
                className="flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs"
                style={{ border: `1px solid ${isOverlay ? 'rgba(255,255,255,0.2)' : borderColor}`, opacity: 0.6 }}
              >
                <SkipForward size={12} strokeWidth={2} />
                Skip
              </button>
            </div>
          )}

        </div>{/* end content wrapper */}

        {/* ── Mobile settings panel — slides up inside the sheet ── */}
        {showMobileSettings && !syncMode && (
          <>
            {/* Tap-outside to close */}
            <div
              className="sm:hidden absolute inset-0 z-20"
              onClick={() => setShowMobileSettings(false)}
            />
            <div
              className="sm:hidden absolute inset-x-0 bottom-0 z-30 border-t px-4 pt-3 pb-6 max-h-[65vh] overflow-auto"
              style={isOverlay
                ? { background: overlayPanelBg, borderColor: overlayBorder, color: overlayPanelText }
                : { background: effectiveBg || 'var(--color-surface)', borderColor }
              }
            >
              {/* Drag indicator */}
              <div className="flex justify-center mb-3">
                <div className="w-8 h-1 rounded-full" style={{ background: isOverlay ? 'rgba(255,255,255,0.2)' : borderColor }} />
              </div>
              <ViewerSettingsPanel
                s={s}
                set={set}
                reset={reset}
                imgUrl={imgUrl}
                isOverlay={isOverlay}
                borderColor={isOverlay ? 'rgba(255,255,255,0.2)' : borderColor}
              />
            </div>
          </>
        )}

      </div>{/* end sheet */}
    </div>
  )
}
