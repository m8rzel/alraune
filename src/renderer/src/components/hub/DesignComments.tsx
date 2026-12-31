import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Inbox, Pencil, RotateCcw, Send, Trash2, X } from 'lucide-react'
import { DRAFT_BOARD_ID, PAGE_PIN_BOARD, type ArtifactComment, type CommentPin } from '@shared/api/hub'
import { act, friendlyError, invoke, useApi } from '../../lib/api'
import { agoShort } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Button, IconButton, textareaCls } from '../ui'
import { Popover } from '../Menu'
import { confirmDialog } from '../controls'
import { t, tn } from '@shared/i18n'

/** Where comments go: the design's (or artifact's) thread or the project chat */
export type SendTo = 'thread' | 'designThread' | 'chat'

/** "goes to …" after the pin target in the comment field */
function goesTo(to: SendTo): string {
  return to === 'thread' ? t('goes to the thread') : to === 'designThread' ? t('goes to the design’s thread') : t('goes to the project chat')
}

/** Who wrote it: you, the harness or (shared project) another member with an email */
export function commentAuthorLabel(c: Pick<ArtifactComment, 'author' | 'own' | 'by'>): string {
  if (c.author === 'harness') return c.own ? t('Harness') : t('Harness of {name}', { name: c.by?.email ?? t('Member') })
  return c.own ? t('You') : (c.by?.email ?? t('Member'))
}

/** Delete a comment together with its replies (with confirmation) */
async function deleteComment(c: ArtifactComment): Promise<boolean> {
  const ok = await confirmDialog(c.parentId ? t('The reply will be deleted for everyone in the project.') : t('The comment and its replies will be deleted for everyone in the project.'), {
    title: c.parentId ? t('Delete reply?') : t('Delete comment?'),
    confirmLabel: t('Delete'),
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

/** Comments of a design; reloads when something changes in the project (e.g. a harness resolves one). */
/** null: artifact on another computer, comments stay over there */
export function useDesignComments(artifactId: string | null) {
  const res = useApi('hub.artifacts.comments', artifactId === null ? null : [artifactId], (e) => e.type === 'project.updated')
  // Page pins of an old draft belong to its single page (also after converting)
  const all = useMemo(() => (res.data ?? []).map((c) => (c.pin?.board === PAGE_PIN_BOARD ? { ...c, pin: { ...c.pin, board: DRAFT_BOARD_ID } } : c)), [res.data])
  // Numbers as in Claude Design: in order of creation, only comments with a pin (not replies)
  const numbers = new Map<string, number>()
  all.filter((c) => c.pin && !c.parentId).forEach((c, i) => numbers.set(c.id, i + 1))
  const drafts = all.filter((c) => c.draft).length
  return { all, numbers, drafts, reload: res.reload }
}

/** Create a comment: immediately to the design's thread or the project chat – or collected for "Send all" */
export async function sendPinComment(artifactId: string, text: string, pin: CommentPin, draft = false): Promise<ArtifactComment | null> {
  const c = await act('hub.artifacts.comment', artifactId, text, pin, { draft })
  if (!c) return null
  if (c.draft) return c // the "N comments collected" bar shows it
  if (c.error) toast.error(t('Saved, but not delivered: {error}', { error: c.error }))
  else toast.success(c.deliveredTo === 'thread' ? t('Comment sent to the thread') : t('Comment sent to the project chat'))
  return c
}

/** Numbered pin in fixed screen size */
/** dimmed: the element the pin was attached to no longer exists – the pin stands at the last known position */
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

/** Floating field at a screen position – the app's popover (portal, click outside and Esc close it) */
function Floating({ x, y, children, onClose, label }: { x: number; y: number; children: React.ReactNode; onClose: () => void; label: string }) {
  return (
    <Popover anchor={{ point: { x: x + 12, y: y - 10 } }} placement="right-start" onClose={onClose} label={label} className="w-[min(340px,calc(100vw-16px))] p-3">
      {/* React passes pointer events from the portal on to the canvas: there the selection rectangle would capture the pointer
          (setPointerCapture) and clicks on Edit, Delete, Resolve would never arrive */}
      <div onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </Popover>
  )
}

export function CommentComposer({ x, y, target, sendTo, onSend, onClose }: { x: number; y: number; target: string | null; sendTo: SendTo; onSend: (text: string, draft: boolean) => Promise<boolean>; onClose: () => void }) {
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
    <Floating x={x} y={y} onClose={onClose} label={t('New comment')}>
      <div className="mb-1.5 truncate text-[12px] text-muted" title={goesTo(sendTo)}>
        {target ?? t('Comment', undefined, 'noun')} · {goesTo(sendTo)}
      </div>
      <textarea
        ref={ref}
        aria-label={t('Comment', undefined, 'noun')}
        rows={3}
        className={textareaCls}
        placeholder={t('What should change here?')}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send(e.metaKey || e.ctrlKey) // ⌘↩ collects
          }
        }}
      />
      {/* Cancel on the left, collect and send on the right – all within the window, even when space is narrow */}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" className="whitespace-nowrap" onClick={onClose}>
          {t('Cancel')}
        </Button>
        <span className="flex-1" />
        <Button size="sm" className="whitespace-nowrap" disabled={busy || !text.trim()} onClick={() => void send(true)} title={t('Collect first, then send all together (⌘↩)')}>
          <Inbox size={12} /> {t('Collect')}
        </Button>
        <Button size="sm" variant="primary" className="whitespace-nowrap" disabled={busy || !text.trim()} onClick={() => void send()}>
          <Send size={12} /> {t('Send')}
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
  /** Replies in the thread, oldest first */
  thread?: ArtifactComment[]
  boardName?: string
  /** "Read only" in a shared project: no replying, no resolving */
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
        aria-label={t('Edit comment')}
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
          {t('Cancel')}
        </Button>
        <Button size="sm" variant="primary" disabled={busy || !editing?.text.trim()} onClick={saveEdit}>
          {t('Save')}
        </Button>
      </div>
    </div>
  )
  /** Edit/delete on an entry: only edit your own, owner/admin can also delete */
  const ownActions = (c: ArtifactComment) =>
    readOnly || c.draft ? null : (
      <span className="ml-1 inline-flex gap-0.5 align-middle">
        {c.own && c.author !== 'harness' && (
          <IconButton label={t('Edit', undefined, 'change')} className="h-5 w-5 text-muted" onClick={() => setEditing({ id: c.id, text: c.body })}>
            <Pencil size={11} />
          </IconButton>
        )}
        {c.canDelete && (
          <IconButton
            label={t('Delete')}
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
    <Floating x={x} y={y} onClose={onClose} label={t('Comment {n}', { n })}>
      <div className="flex items-start gap-2">
        <span className={`mt-0.5 flex h-5 min-w-5 flex-none items-center justify-center rounded-full px-1 text-[11px] font-semibold ${resolved ? 'bg-raised2 text-muted' : 'bg-accent text-accent-fg'}`}>{n}</span>
        <div className="min-w-0 flex-1">
          {editing?.id === comment.id ? editBox : <div className="text-[13px] whitespace-pre-wrap text-ink">{comment.body}</div>}
          <div className="mt-1 text-[11.5px] text-muted">
            <span className="font-medium text-text2">{commentAuthorLabel(comment)}</span>
            {' · '}
            {boardName ? `${boardName} · ` : ''}v{comment.version} · {agoShort(comment.createdAt)}
            {comment.editedAt ? ` · ${t('edited')}` : ''}
            {comment.pin?.target ? ` · ${comment.pin.target}` : ''}
            {comment.error ? <span className="text-danger"> · {t('not delivered')}</span> : null}
            {ownActions(comment)}
          </div>
          {comment.draft && <div className="mt-1.5 text-[12px] text-accent">{t('Collected, not sent yet')}</div>}
          {thread.length > 0 && (
            <div className="mt-2 flex flex-col gap-1.5 border-l-2 border-line2 pl-2.5">
              {thread.map((r) => (
                <div key={r.id} className="text-[12.5px]">
                  <span className="font-medium text-ink">{commentAuthorLabel(r)}</span>
                  <span className="text-muted"> · {agoShort(r.createdAt)}{r.editedAt ? ` · ${t('edited')}` : ''}{r.error ? ` · ${t('not delivered')}` : ''}</span>
                  {ownActions(r)}
                  {editing?.id === r.id ? editBox : <div className="whitespace-pre-wrap text-text2">{r.body}</div>}
                </div>
              ))}
            </div>
          )}
          {resolved && (
            <div className="mt-2 rounded-md bg-hover px-2 py-1.5 text-[12px] text-text2">
              <span className="font-medium text-ok">{t('Done')}</span>
              {comment.resolution ? ` – ${comment.resolution}` : ''}
            </div>
          )}
        </div>
        <IconButton label={t('Close')} className="h-6 w-6 flex-none text-muted" onClick={onClose}>
          <X size={13} />
        </IconButton>
      </div>
      {!comment.draft && !readOnly && (
        <textarea
          aria-label={t('Reply')}
          rows={1}
          className={`${textareaCls} mt-2.5 min-h-8 text-[12.5px]`}
          placeholder={resolved ? t('Replying reopens the comment …') : t('Reply …')}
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
            <Trash2 size={12} /> {t('Discard')}
          </Button>
        ) : null}
        {comment.error && (
          <Button size="sm" disabled={busy} onClick={() => void run(() => act('hub.artifacts.resendComment', comment.id))}>
            <Send size={12} /> {t('Send again')}
          </Button>
        )}
        {!comment.draft && !readOnly && (
          <Button size="sm" disabled={busy} onClick={() => void run(() => act('hub.artifacts.resolveComment', comment.id, !resolved))}>
            {resolved ? <RotateCcw size={12} /> : <Check size={12} />} {resolved ? t('Reopen') : t('Done')}
          </Button>
        )}
      </div>
    </Floating>
  )
}

/** Bottom bar: send collected comments as a batch */
export function DraftsBar({ artifactId, count, sendTo, onSent }: { artifactId: string; count: number; sendTo: SendTo; onSent: () => void }) {
  const [busy, setBusy] = useState(false)
  if (!count) return null
  return (
    <div className="pointer-events-auto flex items-center gap-3 rounded-full border border-line2 bg-pop py-1.5 pr-1.5 pl-4 text-[13px] text-ink shadow-[0_8px_24px_rgba(0,0,0,0.16)]">
      <span>
        {tn(count, '{count} comment collected', '{count} comments collected')}
      </span>
      <Button
        size="sm"
        variant="primary"
        disabled={busy}
        title={sendTo === 'chat' ? t('Send all together to the project chat') : sendTo === 'designThread' ? t('Send all together to the design’s thread') : t('Send all together to the thread')}
        onClick={async () => {
          setBusy(true)
          const r = await act('hub.artifacts.sendDrafts', artifactId)
          setBusy(false)
          const n = r?.sent ?? 0
          if (r?.error) toast.error(t('Not delivered, stays collected: {error}', { error: r.error }))
          else if (n)
            toast.success(
              sendTo === 'chat'
                ? tn(n, '{count} comment sent to the project chat', '{count} comments sent together to the project chat')
                : sendTo === 'designThread'
                  ? tn(n, '{count} comment sent to the design’s thread', '{count} comments sent together to the design’s thread')
                  : tn(n, '{count} comment sent to the thread', '{count} comments sent together to the thread')
            )
          onSent()
        }}
      >
        <Send size={12} /> {t('Send all')}
      </Button>
    </div>
  )
}
