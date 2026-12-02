import { useCallback, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import api from '../services/api'
import type { SpotifyCurrentlyPlayingResponse } from '../types'
import { CURRENT_TRACK_KEY, readProgressMs } from './useNowPlaying'
import { useNotify } from '../stores/notificationStore'
import { describeError } from '../lib/errors'

type Track = SpotifyCurrentlyPlayingResponse | null

/**
 * Remote control for the user's Spotify player: play/pause, skip, seek, and
 * "play this song from here".
 *
 * Spotify only accepts these with Premium and an active device, and takes a
 * moment to report the new state — so the cached track is updated right away
 * and the real state is fetched shortly after.
 */
export function usePlayer() {
  const queryClient = useQueryClient()
  const notify = useNotify()
  const busy = useRef(false)

  const refreshSoon = useCallback(
    (...delays: number[]) => {
      for (const ms of delays) {
        setTimeout(() => {
          void queryClient.invalidateQueries({ queryKey: CURRENT_TRACK_KEY })
        }, ms)
      }
    },
    [queryClient],
  )

  /** Optimistic change to the cached track; `setQueryData` also restarts the interpolation clock. */
  const patch = useCallback(
    (change: (t: NonNullable<Track>) => NonNullable<Track>) => {
      const progress = readProgressMs(queryClient)
      queryClient.setQueryData<Track>(CURRENT_TRACK_KEY, (t) =>
        t ? change({ ...t, progress_ms: progress }) : t,
      )
    },
    [queryClient],
  )

  const send = useCallback(
    async (path: string, body?: object, optimistic?: () => void): Promise<boolean> => {
      if (busy.current) return false
      busy.current = true
      optimistic?.()
      try {
        await api.post(`/spotify/player/${path}`, body)
        // Spotify reports the new state with a short delay.
        refreshSoon(350, 1500)
        return true
      } catch (err) {
        const code = isAxiosError(err)
          ? (err.response?.data as { code?: string } | undefined)?.code
          : undefined
        if (code === 'SPOTIFY_NO_ACTIVE_DEVICE') {
          notify.info('Kein aktives Spotify-Gerät. Starte Spotify auf einem Gerät und versuch es nochmal.')
        } else if (code === 'SPOTIFY_PREMIUM_REQUIRED') {
          notify.info('Die Steuerung braucht Spotify Premium.')
        } else if (code !== 'SPOTIFY_PLAYER_REFUSED') {
          // PLAYER_REFUSED: Spotify was already in that state — just resync.
          notify.error(describeError(err, 'Spotify-Steuerung fehlgeschlagen'))
        }
        refreshSoon(0)
        return false
      } finally {
        busy.current = false
      }
    },
    [notify, refreshSoon],
  )

  const toggle = useCallback(() => {
    const playing = !!queryClient.getQueryData<Track>(CURRENT_TRACK_KEY)?.is_playing
    return send(playing ? 'pause' : 'play', undefined, () =>
      patch((t) => ({ ...t, is_playing: !playing })),
    )
  }, [patch, queryClient, send])

  const next = useCallback(() => send('next'), [send])
  const previous = useCallback(() => send('previous'), [send])

  /**
   * Plays `spotifyId` from `positionMs`: a seek when that track is the current
   * one, otherwise the player switches to it.
   */
  const playFrom = useCallback(
    async (spotifyId: string, positionMs: number) => {
      const current = queryClient.getQueryData<Track>(CURRENT_TRACK_KEY)
      const ms = Math.max(0, Math.round(positionMs))
      if (current?.item?.id === spotifyId) {
        if (busy.current) return false
        busy.current = true
        patch((t) => ({ ...t, progress_ms: ms }))
        try {
          await api.post(`/spotify/seek?positionMs=${ms}`)
          if (!current.is_playing) {
            busy.current = false
            return await send('play', undefined, () =>
              patch((t) => ({ ...t, is_playing: true, progress_ms: ms })),
            )
          }
          refreshSoon(350)
          return true
        } catch (err) {
          notify.error(describeError(err, 'Springen fehlgeschlagen'))
          refreshSoon(0)
          return false
        } finally {
          busy.current = false
        }
      }
      return send('play', { spotifyId, positionMs: ms })
    },
    [notify, patch, queryClient, refreshSoon, send],
  )

  return { toggle, next, previous, playFrom }
}
