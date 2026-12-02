import { useCallback, useEffect, useRef } from 'react'

/** How long automatic scrolling stays out of the way after the user scrolled. */
const USER_SCROLL_PAUSE_MS = 4_000

/**
 * Tells automatic scrolling (karaoke, auto-scroll) when to hold still: for a
 * few seconds after the user scrolled by hand. Without it, reading ahead gets
 * yanked back on the next line change.
 *
 * `target` is the scroll container; omit it for the page itself.
 */
export function useUserScrollPause(target?: React.RefObject<HTMLElement | null>) {
  const pausedUntil = useRef(0)

  useEffect(() => {
    const el: HTMLElement | Window | null = target ? target.current : window
    if (!el) return
    const pause = () => { pausedUntil.current = Date.now() + USER_SCROLL_PAUSE_MS }
    // Only real input — programmatic scrolling fires `scroll`, not these.
    el.addEventListener('wheel', pause, { passive: true })
    el.addEventListener('touchmove', pause, { passive: true })
    el.addEventListener('keydown', pause as EventListener)
    return () => {
      el.removeEventListener('wheel', pause)
      el.removeEventListener('touchmove', pause)
      el.removeEventListener('keydown', pause as EventListener)
    }
  }, [target])

  const isPaused = useCallback(() => Date.now() < pausedUntil.current, [])
  const resume = useCallback(() => { pausedUntil.current = 0 }, [])
  return { isPaused, resume }
}

/**
 * Keeps the screen on while `active` (reading lyrics along with a song is
 * minutes without a touch). Re-acquired when the tab becomes visible again —
 * the browser drops the lock whenever it is hidden.
 */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    let cancelled = false

    const acquire = () => {
      if (document.visibilityState !== 'visible') return
      navigator.wakeLock
        .request('screen')
        .then((l) => {
          if (cancelled) void l.release()
          else lock = l
        })
        .catch(() => { /* low battery or not allowed — reading still works */ })
    }
    acquire()
    document.addEventListener('visibilitychange', acquire)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', acquire)
      void lock?.release()
    }
  }, [active])
}
