import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Inbox, Pencil, RotateCcw, Send, Trash2, X } from 'lucide-react'
import { DRAFT_BOARD_ID, PAGE_PIN_BOARD, type ArtifactComment, type CommentPin } from '@shared/api/hub'
import { act, friendlyError, invoke, useApi } from '../../lib/api'
import { agoShort } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Button, IconButton, textareaCls } from '../ui'
import { Popover } from '../Menu'
import { confirmDialog } from '../controls'

/** Wer schrieb: du, die Harness oder (geteiltes Projekt) ein anderes Mitglied mit E-Mail */
export function commentAuthorLabel(c: Pick<ArtifactComment, 'author' | 'own' | 'by'>): string {
  if (c.author === 'harness') return c.own ? 'Harness' : `Harness von ${c.by?.email ?? 'Mitglied'}`
  return c.own ? 'Du' : (c.by?.email ?? 'Mitglied')
}

/** Kommentar samt Antworten löschen (mit Rückfrage) */
async function deleteComment(c: ArtifactComment): Promise<boolean> {
  const ok = await confirmDialog(c.parentId ? 'Die Antwort wird für alle im Projekt gelöscht.' : 'Der Kommentar und seine Antworten werden für alle im Projekt gelöscht.', {
    title: c.parentId ? 'Antwort löschen?' : 'Kommentar löschen?',
    confirmLabel: 'Löschen',
    danger: true
  })
  if (!ok) return false
  try {
    await invoke('hub.artifacts.deleteComment', c.id)
    return true
  } catch (e) {
    toast.error(friendlyError(e))
    return false
  }
}

/** Kommentare eines Designs; lädt nach, wenn sich im Projekt etwas ändert (z. B. eine Harness erledigt einen). */
export function useDesignComments(artifactId: string) {
  const res = useApi('hub.artifacts.comments', [artifactId], (e) => e.type === 'project.updated')
  // Seiten-Pins eines alten Entwurfs gehören zu dessen einer Seite (auch nach dem Umwandeln)
  const all = useMemo(() => (res.data ?? []).map((c) => (c.pin?.board === PAGE_PIN_BOARD ? { ...c, pin: { ...c.pin, board: DRAFT_BOARD_ID } } : c)), [res.data])
  // Nummern wie in Claude Design: in der Reihenfolge des Anlegens, nur Kommentare mit Pin (Antworten nicht)
  const numbers = new Map<string, number>()
  all.filter((c) => c.pin && !c.parentId).forEach((c, i) => numbers.set(c.id, i + 1))
  const drafts = all.filter((c) => c.draft).length
  return { all, numbers, drafts, reload: res.reload }
}

/** Kommentar anlegen: sofort an den Thread des Designs bzw. den Projekt-Chat – oder gesammelt für „Alle senden“ */
export async function sendPinComment(artifactId: string, text: string, pin: CommentPin, draft = false): Promise<ArtifactComment | null> {
  const c = await act('hub.artifacts.comment', artifactId, text, pin, { draft })
  if (!c) return null
  if (c.draft) return c // die Leiste „N Kommentare gesammelt“ zeigt es
  if (c.error) toast.error(`Gespeichert, aber nicht zugestellt: ${c.error}`)
  else toast.success(c.deliveredTo === 'thread' ? 'Kommentar an den Thread geschickt' : 'Kommentar in den Projekt-Chat geschickt')
  return c
}

/** Nummerierter Pin in fester Bildschirmgröße */
/** dimmed: das Element, an dem der Pin hing, gibt es nicht mehr – Pin steht an der letzten bekannten Stelle */
export function PinDot({ n, resolved, active, onClick, label, draft = false, dimmed = false }: { n: number; resolved: boolean; active: boolean; onClick: (e: React.MouseEvent) => void; label: string; draft?: boolean; dimmed?: boolean }) {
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
        resolved ? 'bg-raised2 text-muted' : draft ? 'border border-dashed border-accent bg-pop text-accent' : 'bg-accent text-accent-fg'
      } ${active ? 'ring-2 ring-info' : ''} ${dimmed ? 'opacity-50' : ''}`}
      data-pin-detached={dimmed ? '' : undefined}
    >
      {resolved ? <Check size={12} /> : n}
    </button>
  )
}

/** Schwebendes Feld an einer Bildschirmstelle – das Popover der App (Portal, Klick daneben und Esc schließen) */
function Floating({ x, y, children, onClose, label }: { x: number; y: number; children: React.ReactNode; onClose: () => void; label: string }) {
  return (
    <Popover anchor={{ point: { x: x + 12, y: y - 10 } }} placement="right-start" onClose={onClose} label={label} className="w-[min(340px,calc(100vw-16px))] p-3">
      {/* React reicht Zeiger-Ereignisse aus dem Portal an die Leinwand weiter: dort finge der Auswahlrahmen den Zeiger
          ein (setPointerCapture) und Klicks auf Ändern, Löschen, Erledigt kämen nie an */}
      <div onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </Popover>
  )
}

export function CommentComposer({ x, y, target, sendTo, onSend, onClose }: { x: number; y: number; target: string | null; sendTo: string; onSend: (text: string, draft: boolean) => Promise<boolean>; onClose: () => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const f = requestAnimationFrame(() => ref.current?.focus())
    return () => cancelAnimationFrame(f)
  }, [])
  const send = async (draft = false) => {
    if (!text.trim() || busy) return
    setBusy(true)
    const ok = await onSend(text, draft)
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
            void send(e.metaKey || e.ctrlKey) // ⌘↩ sammelt
          }
        }}
      />
      {/* Abbrechen links, Sammeln und Senden rechts – alles innerhalb des Fensters, auch bei schmalem Platz */}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" className="whitespace-nowrap" onClick={onClose}>
          Abbrechen
        </Button>
        <span className="flex-1" />
        <Button size="sm" className="whitespace-nowrap" disabled={busy || !text.trim()} onClick={() => void send(true)} title="Erst sammeln, dann alle zusammen senden (⌘↩)">
          <Inbox size={12} /> Sammeln
        </Button>
        <Button size="sm" variant="primary" className="whitespace-nowrap" disabled={busy || !text.trim()} onClick={() => void send()}>
          <Send size={12} /> Senden
        </Button>
      </div>
    </Floating>
  )
}

export function CommentCard({
  x,
  y,
  n,
  comment,
  thread = [],
  boardName,
  readOnly = false,
  onClose,
  onChanged
}: {
  x: number
  y: number
  n: number
  comment: ArtifactComment
  /** Antworten im Faden, älteste zuerst */
  thread?: ArtifactComment[]
  boardName?: string
  /** „Nur lesen“ im geteilten Projekt: nicht antworten, nicht erledigen */
  readOnly?: boolean
  onClose: () => void
  onChanged: () => void
}) {
  const resolved = !!comment.resolvedAt
  const [busy, setBusy] = useState(false)
  const [reply, setReply] = useState('')
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const saveEdit = () =>
    editing &&
    editing.text.trim() &&
    void run(async () => {
      if (await act('hub.artifacts.editComment', editing.id, editing.text)) setEditing(null)
    })
  const editBox = (
    <div className="mt-1 flex flex-col gap-1.5">
      <textarea
        aria-label="Kommentar ändern"
        rows={2}
        autoFocus
        className={`${textareaCls} text-[12.5px]`}
        value={editing?.text ?? ''}
        onChange={(e) => setEditing((x) => (x ? { ...x, text: e.target.value } : x))}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            saveEdit()
          }
        }}
      />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
          Abbrechen
        </Button>
        <Button size="sm" variant="primary" disabled={busy || !editing?.text.trim()} onClick={saveEdit}>
          Speichern
        </Button>
      </div>
    </div>
  )
  /** Ändern/Löschen an einem Eintrag: nur eigene ändern, löschen auch Besitzer/Admin */
  const ownActions = (c: ArtifactComment) =>
    readOnly || c.draft ? null : (
      <span className="ml-1 inline-flex gap-0.5 align-middle">
        {c.own && c.author !== 'harness' && (
          <IconButton label="Ändern" className="h-5 w-5 text-muted" onClick={() => setEditing({ id: c.id, text: c.body })}>
            <Pencil size={11} />
          </IconButton>
        )}
        {c.canDelete && (
          <IconButton
            label="Löschen"
            className="h-5 w-5 text-muted"
            onClick={() =>
              void run(async () => {
                if ((await deleteComment(c)) && c.id === comment.id) onClose()
              })
            }
          >
            <Trash2 size={11} />
          </IconButton>
        )}
      </span>
    )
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
          {editing?.id === comment.id ? editBox : <div className="text-[13px] whitespace-pre-wrap text-ink">{comment.body}</div>}
          <div className="mt-1 text-[11.5px] text-muted">
            <span className="font-medium text-text2">{commentAuthorLabel(comment)}</span>
            {' · '}
            {boardName ? `${boardName} · ` : ''}v{comment.version} · {agoShort(comment.createdAt)}
            {comment.editedAt ? ' · geändert' : ''}
            {comment.pin?.target ? ` · ${comment.pin.target}` : ''}
            {comment.error ? <span className="text-danger"> · nicht zugestellt</span> : null}
            {ownActions(comment)}
          </div>
          {comment.draft && <div className="mt-1.5 text-[12px] text-accent">Gesammelt – noch nicht gesendet</div>}
          {thread.length > 0 && (
            <div className="mt-2 flex flex-col gap-1.5 border-l-2 border-line2 pl-2.5">
              {thread.map((r) => (
                <div key={r.id} className="text-[12.5px]">
                  <span className="font-medium text-ink">{commentAuthorLabel(r)}</span>
                  <span className="text-muted"> · {agoShort(r.createdAt)}{r.editedAt ? ' · geändert' : ''}{r.error ? ' · nicht zugestellt' : ''}</span>
                  {ownActions(r)}
                  {editing?.id === r.id ? editBox : <div className="whitespace-pre-wrap text-text2">{r.body}</div>}
                </div>
              ))}
            </div>
          )}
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
      {!comment.draft && !readOnly && (
        <textarea
          aria-label="Antworten"
          rows={1}
          className={`${textareaCls} mt-2.5 min-h-8 text-[12.5px]`}
          placeholder={resolved ? 'Antworten öffnet den Kommentar wieder …' : 'Antworten …'}
          value={reply}
          disabled={busy}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && reply.trim()) {
              e.preventDefault()
              void run(async () => {
                if (await act('hub.artifacts.replyComment', comment.id, reply)) setReply('')
              })
            }
          }}
        />
      )}
      <div className="mt-2.5 flex justify-end gap-2">
        {comment.draft ? (
          <Button size="sm" disabled={busy} onClick={() => void run(() => act('hub.artifacts.discardDraft', comment.id)).then(onClose)}>
            <Trash2 size={12} /> Verwerfen
          </Button>
        ) : null}
        {comment.error && (
          <Button size="sm" disabled={busy} onClick={() => void run(() => act('hub.artifacts.resendComment', comment.id))}>
            <Send size={12} /> Erneut senden
          </Button>
        )}
        {!comment.draft && !readOnly && (
          <Button size="sm" disabled={busy} onClick={() => void run(() => act('hub.artifacts.resolveComment', comment.id, !resolved))}>
            {resolved ? <RotateCcw size={12} /> : <Check size={12} />} {resolved ? 'Wieder öffnen' : 'Erledigt'}
          </Button>
        )}
      </div>
    </Floating>
  )
}

/** Leiste unten: gesammelte Kommentare gebündelt senden */
export function DraftsBar({ artifactId, count, sendTo, onSent }: { artifactId: string; count: number; sendTo: string; onSent: () => void }) {
  const [busy, setBusy] = useState(false)
  if (!count) return null
  return (
    <div className="pointer-events-auto flex items-center gap-3 rounded-full border border-line2 bg-pop py-1.5 pr-1.5 pl-4 text-[13px] text-ink shadow-[0_8px_24px_rgba(0,0,0,0.16)]">
      <span>
        {count === 1 ? '1 Kommentar gesammelt' : `${count} Kommentare gesammelt`}
      </span>
      <Button
        size="sm"
        variant="primary"
        disabled={busy}
        title={`Alle zusammen ${sendTo}`}
        onClick={async () => {
          setBusy(true)
          const r = await act('hub.artifacts.sendDrafts', artifactId)
          setBusy(false)
          const n = r?.sent ?? 0
          if (r?.error) toast.error(`Nicht zugestellt, bleibt gesammelt: ${r.error}`)
          else if (n) toast.success(`${n === 1 ? '1 Kommentar' : `${n} Kommentare`} zusammen ${sendTo} geschickt`)
          onSent()
        }}
      >
        <Send size={12} /> Alle senden
      </Button>
    </div>
  )
}
