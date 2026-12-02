import { Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { usePlayer } from '../hooks/usePlayer'

interface Props {
  isPlaying: boolean
  /** 'row' = previous / play / next, centred. 'compact' = play + next for the mobile bar. */
  variant?: 'row' | 'compact'
  className?: string
  /** Inline colour for surfaces that are not themed (the reading mode over a cover). */
  color?: string
}

/** Previous / play-pause / next for the user's Spotify player. */
export default function PlayerControls({ isPlaying, variant = 'row', className = '', color }: Props) {
  const { toggle, next, previous } = usePlayer()
  const style = color ? { color } : undefined

  const playPause = (
    <button
      onClick={() => void toggle()}
      aria-label={isPlaying ? 'Pause' : 'Abspielen'}
      title={isPlaying ? 'Pause' : 'Abspielen'}
      style={style}
      className={
        variant === 'compact'
          ? 'w-11 flex items-center justify-center text-foreground active:bg-surface-overlay transition-colors'
          : 'w-9 h-9 flex items-center justify-center rounded-full text-foreground hover:bg-surface-overlay active:scale-95 transition-all'
      }
    >
      {isPlaying
        ? <Pause size={variant === 'compact' ? 18 : 16} strokeWidth={2} fill="currentColor" />
        : <Play size={variant === 'compact' ? 18 : 16} strokeWidth={2} fill="currentColor" className="translate-x-px" />}
    </button>
  )

  if (variant === 'compact') {
    return (
      <div className={`flex items-stretch ${className}`}>
        {playPause}
        <button
          onClick={() => void next()}
          aria-label="Nächster Song"
          style={style}
          className="w-10 flex items-center justify-center text-foreground-muted active:bg-surface-overlay transition-colors"
        >
          <SkipForward size={16} strokeWidth={2} fill="currentColor" />
        </button>
      </div>
    )
  }

  const skipClass =
    'w-8 h-8 flex items-center justify-center rounded-full text-foreground-muted hover:text-foreground hover:bg-surface-overlay active:scale-95 transition-all'
  return (
    <div className={`flex items-center justify-center gap-1 ${className}`}>
      <button onClick={() => void previous()} aria-label="Vorheriger Song" title="Vorheriger Song" style={style} className={skipClass}>
        <SkipBack size={14} strokeWidth={2} fill="currentColor" />
      </button>
      {playPause}
      <button onClick={() => void next()} aria-label="Nächster Song" title="Nächster Song" style={style} className={skipClass}>
        <SkipForward size={14} strokeWidth={2} fill="currentColor" />
      </button>
    </div>
  )
}
