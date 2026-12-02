import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { useSettingsStore } from '../stores/settingsStore'

/** How long after the last look at the feedback panel the reminder returns. */
const REMIND_AFTER_MS = 14 * 24 * 60 * 60_000
/** Not the first thing on screen after a page load. */
const SHOW_DELAY_MS = 4_000

const LINES = [
  'Psst. Hier kannst du meckern.',
  'Nervt was? Fehlt was? Sag an.',
  'Bugs melden ist auch Liebe.',
  'Dieser Knopf existiert übrigens noch.',
  'Wünsch dir was. Wird (vielleicht) gebaut.',
  'Lange nix von dir gehört. Alles gut?',
]

interface Props {
  className?: string
  /** The bubble was tapped — open the feedback picker. */
  onOpen: () => void
  onDismiss: () => void
  /** Lets the layout wiggle the button while the bubble is up. */
  onVisibleChange?: (visible: boolean) => void
}

/**
 * A speech bubble next to the feedback button for people who forgot it is
 * there. Shows once the settings are loaded from the server (so it follows the
 * person, not the browser) and the panel has not been opened for two weeks.
 */
export default function FeedbackNudge({ className = '', onOpen, onDismiss, onVisibleChange }: Props) {
  const synced = useSettingsStore((s) => s.synced)
  const seenAt = useSettingsStore((s) => s.hints.feedbackSeenAt)
  const [ready, setReady] = useState(false)
  const [line] = useState(() => LINES[Math.floor(Math.random() * LINES.length)])

  useEffect(() => {
    const id = setTimeout(() => setReady(true), SHOW_DELAY_MS)
    return () => clearTimeout(id)
  }, [])

  const visible = ready && synced && Date.now() - seenAt > REMIND_AFTER_MS

  useEffect(() => {
    onVisibleChange?.(visible)
    // The callback is a state setter — stable, and not worth re-running for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  if (!visible) return null

  return (
    <div className={`${className} h-12 flex items-center animate-[fade-in_0.3s_ease-out]`}>
      <div className="relative flex items-center gap-1 pl-3.5 pr-1 py-1 rounded-2xl bg-surface-raised border border-accent/40 shadow-xl max-w-[min(70vw,260px)]">
        <button onClick={onOpen} className="text-xs font-medium text-foreground text-left leading-snug py-1.5">
          {line}
        </button>
        <button
          onClick={onDismiss}
          aria-label="Hinweis schließen"
          className="w-8 h-8 flex-shrink-0 flex items-center justify-center rounded-full text-foreground-subtle hover:text-foreground transition-colors"
        >
          <X size={13} strokeWidth={2} />
        </button>
        {/* Tail pointing at the feedback button */}
        <span className="absolute -right-[5px] top-1/2 -translate-y-1/2 w-2.5 h-2.5 rotate-45 bg-surface-raised border-t border-r border-accent/40" />
      </div>
    </div>
  )
}
