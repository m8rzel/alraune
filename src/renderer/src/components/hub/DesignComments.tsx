import { useEffect, useRef, useState } from 'react'
import { Check, RotateCcw, Send, X } from 'lucide-react'
import type { ArtifactComment, CommentPin } from '@shared/api/hub'
import { act, useApi } from '../../lib/api'
import { agoShort } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Button, IconButton, textareaCls } from '../ui'
import { Popover } from '../Menu'

/** Kommentare eines Designs; lädt nach, wenn sich im Projekt etwas ändert (z. B. eine Harness erledigt einen). */
export function useDesignComments(artifactId: string) {
  const res = useApi('hub.artifacts.comments', [artifactId], (e) => e.type === 'project.updated')
  const all = res.data ?? []
  // Nummern wie in Claude Design: in der Reihenfolge des Anlegens, nur Kommentare mit Pin
  const numbers = new Map<string, number>()
  all.filter((c) => c.pin).forEach((c, i) => numbers.set(c.id, i + 1))
  return { all, numbers, reload: res.reload }
}

/** Kommentar anlegen (geht sofort an den Thread des Designs bzw. den Projekt-Chat) */
export async function sendPinComment(artifactId: string, text: string, pin: CommentPin): Promise<ArtifactComment | null> {
  const c = await act('hub.artifacts.comment', artifactId, text, pin)
  if (!c) return null
  if (c.error) toast.error(`Gespeichert, aber nicht zugestellt: ${c.error}`)
  else toast.success(c.deliveredTo === 'thread' ? 'Kommentar an den Thread geschickt' : 'Kommentar in den Projekt-Chat geschickt')
  return c
}

/** Nummerierter Pin in fester Bildschirmgröße */
export function PinDot({ n, resolved, active, onClick, label }: { n: number; resolved: boolean; active: boolean; onClick: (e: React.MouseEvent) => void; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      data-pin={n}
      data-popover-layer
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={onClick}
      className={`flex h-6 min-w-6 -translate-x-1/2 -translate-y-full items-center justify-center rounded-full rounded-bl-none px-1.5 text-[11.5px] font-semibold tabular-nums shadow-[0_1px_4px_rgba(0,0,0,0.25)] ${
        resolved ? 'bg-raised2 text-muted' : 'bg-accent text-accent-fg'
      } ${active ? 'ring-2 ring-info' : ''}`}
    >
      {resolved ? <Check size={12} /> : n}
    </button>
  )
}

/** Schwebendes Feld an einer Bildschirmstelle – das Popover der App (Portal, Klick daneben und Esc schließen) */
function Floating({ x, y, children, onClose, label }: { x: number; y: number; children: React.ReactNode; onClose: () => void; label: string }) {
  return (
    <Popover anchor={{ point: { x: x + 12, y: y - 10 } }} placement="right-start" onClose={onClose} label={label} className="w-[300px] p-3">
      {children}
    </Popover>
  )
}

export function CommentComposer({ x, y, target, sendTo, onSend, onClose }: { x: number; y: number; target: string | null; sendTo: string; onSend: (text: string) => Promise<boolean>; onClose: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const f = requestAnimationFrame(() => ref.current?.focus())
    return () => cancelAnimationFrame(f)
  }, [])
  const send = async () => {
    if (!text.trim() || busy) return
    setBusy(true)
    const ok = await onSend(text)
    setBusy(false)
    if (ok) onClose()
  }
  return (
    <Floating x={x} y={y} onClose={onClose} label="Neuer Kommentar">
      <div className="mb-1.5 truncate text-[12px] text-muted" title={`Geht ${sendTo}`}>
        {target ?? 'Kommentar'} · geht {sendTo}
      </div>
      <textarea
        ref={ref}
        aria-label="Kommentar"
        rows={3}
        className={textareaCls}
        placeholder="Was soll sich hier ändern?"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          }
        }}
      />
      <div className="mt-2 flex items-center justify-end gap-2">
        <Button size="sm" onClick={onClose}>
          Abbrechen
        </Button>
        <Button size="sm" variant="primary" disabled={busy || !text.trim()} onClick={() => void send()}>
          <Send size={12} /> Senden
        </Button>
      </div>
    </Floating>
  )
}

export function CommentCard({ x, y, n, comment, boardName, onClose, onChanged }: { x: number; y: number; n: number; comment: ArtifactComment; boardName?: string; onClose: () => void; onChanged: () => void }) {
  const resolved = !!comment.resolvedAt
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    await fn()
    setBusy(false)
    onChanged()
  }
  return (
    <Floating x={x} y={y} onClose={onClose} label={`Kommentar ${n}`}>
      <div className="flex items-start gap-2">
        <span className={`mt-0.5 flex h-5 min-w-5 flex-none items-center justify-center rounded-full px-1 text-[11px] font-semibold ${resolved ? 'bg-raised2 text-muted' : 'bg-accent text-accent-fg'}`}>{n}</span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] whitespace-pre-wrap text-ink">{comment.body}</div>
          <div className="mt-1 text-[11.5px] text-muted">
            {boardName ? `${boardName} · ` : ''}v{comment.version} · {agoShort(comment.createdAt)}
            {comment.pin?.target ? ` · ${comment.pin.target}` : ''}
            {comment.error ? <span className="text-danger"> · nicht zugestellt</span> : null}
          </div>
          {resolved && (
            <div className="mt-2 rounded-md bg-hover px-2 py-1.5 text-[12px] text-text2">
              <span className="font-medium text-ok">Erledigt</span>
              {comment.resolution ? ` – ${comment.resolution}` : ''}
            </div>
          )}
        </div>
        <IconButton label="Schließen" className="h-6 w-6 flex-none text-muted" onClick={onClose}>
          <X size={13} />
        </IconButton>
      </div>
      <div className="mt-2.5 flex justify-end gap-2">
        {comment.error && (
          <Button size="sm" disabled={busy} onClick={() => void run(() => act('hub.artifacts.resendComment', comment.id))}>
            <Send size={12} /> Erneut senden
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={() => void run(() => act('hub.artifacts.resolveComment', comment.id, !resolved))}>
          {resolved ? <RotateCcw size={12} /> : <Check size={12} />} {resolved ? 'Wieder öffnen' : 'Erledigt'}
        </Button>
      </div>
    </Floating>
  )
}
