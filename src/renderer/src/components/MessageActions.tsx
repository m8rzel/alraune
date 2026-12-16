// Beim Darüberfahren: „Nachrichtenaktionen“ (Kopieren, Bearbeiten, Erneut senden) und bei Nutzernachrichten
// „Reaktion hinzufügen“ mit Zähler. Reaktionen werden nur lokal gespeichert.
import { useRef, useState, type ReactNode } from 'react'
import { Check, Copy, Pencil, RotateCcw, SmilePlus } from 'lucide-react'
import { cx } from '../lib/format'
import { PREF, usePref, type ReactionMap } from '../lib/prefs'
import { toast } from '../lib/toast'
import { Popover } from './Menu'

const EMOJIS = ['👍', '❤️', '😂', '🎉', '🤔', '👀', '🙏', '🔥']

function ActionBtn({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button aria-label={label} title={label} onClick={onClick} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink">
      {children}
    </button>
  )
}

export function useReactions(messageId: string) {
  const [map, setMap] = usePref<ReactionMap>(PREF.reactions, {})
  const mine = map[messageId] ?? {}
  const add = (emoji: string) => setMap((m) => ({ ...m, [messageId]: { ...(m[messageId] ?? {}), [emoji]: ((m[messageId] ?? {})[emoji] ?? 0) + 1 } }))
  const remove = (emoji: string) =>
    setMap((m) => {
      const cur = { ...(m[messageId] ?? {}) }
      const n = (cur[emoji] ?? 0) - 1
      if (n <= 0) delete cur[emoji]
      else cur[emoji] = n
      const next = { ...m }
      if (Object.keys(cur).length) next[messageId] = cur
      else delete next[messageId]
      return next
    })
  return { reactions: mine, add, remove }
}

function ReactionPicker({ onPick }: { onPick: (e: string) => void }) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button ref={ref} aria-label="Reaktion hinzufügen" title="Reaktion hinzufügen" onClick={() => setOpen((v) => !v)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink">
        <SmilePlus size={14} />
      </button>
      {open && ref.current && (
        <Popover anchor={{ rect: ref.current.getBoundingClientRect() }} onClose={() => setOpen(false)} ignoreRefs={[ref]} placement="top-end" label="Reaktion wählen" className="flex gap-0.5 p-1">
          {EMOJIS.map((e) => (
            <button
              key={e}
              aria-label={`Reaktion ${e}`}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-[17px] hover:bg-hover"
              onClick={() => {
                onPick(e)
                setOpen(false)
              }}
            >
              {e}
            </button>
          ))}
        </Popover>
      )}
    </>
  )
}

/** Hülle um eine Nachricht mit Aktionen beim Darüberfahren. */
export function MessageShell({
  id,
  text,
  align,
  onEdit,
  onRetry,
  reactions,
  children
}: {
  id: string
  text: string
  align: 'start' | 'end'
  onEdit?: () => void
  onRetry?: () => void
  /** Reaktionen anbieten (Nutzernachrichten). */
  reactions?: boolean
  children: ReactNode
}) {
  const [copied, setCopied] = useState(false)
  const r = useReactions(id)
  const entries = Object.entries(r.reactions)
  const copy = () => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1400)
      },
      () => toast.error('Kopieren nicht möglich')
    )
  }
  return (
    <div className={cx('group/msg flex flex-col gap-1', align === 'end' ? 'items-end' : 'items-stretch')}>
      {children}
      {reactions && entries.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {entries.map(([emoji, count]) => (
            <button
              key={emoji}
              title="Klicken entfernt eine Reaktion"
              aria-label={`Reaktion ${emoji}, ${count}`}
              onClick={() => r.remove(emoji)}
              className="flex h-6 items-center gap-1 rounded-full border border-line2 bg-raised px-2 text-[12px] hover:border-line3"
            >
              <span>{emoji}</span>
              <span className="text-text2">{count}</span>
            </button>
          ))}
        </div>
      )}
      <div role="toolbar" aria-label="Nachrichtenaktionen" className={cx('flex h-7 items-center gap-0.5 opacity-0 transition-opacity group-hover/msg:opacity-100 focus-within:opacity-100', align === 'end' && 'self-end')}>
        <ActionBtn label={copied ? 'Kopiert' : 'Kopieren'} onClick={copy}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </ActionBtn>
        {onEdit && (
          <ActionBtn label="Bearbeiten" onClick={onEdit}>
            <Pencil size={14} />
          </ActionBtn>
        )}
        {onRetry && (
          <ActionBtn label="Erneut senden" onClick={onRetry}>
            <RotateCcw size={14} />
          </ActionBtn>
        )}
        {reactions && <ReactionPicker onPick={r.add} />}
      </div>
    </div>
  )
}
