// Simple HTML page with comment pins (as on design boards): "Comment" tool at the top right, a click on a spot
// opens the input; pins, thread, collecting and "Send all" as with designs. Otherwise the page stays usable.
import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { LayoutGrid, MessageSquarePlus, Pencil } from 'lucide-react'
import { DRAFT_BOARD_ID, PAGE_PIN_BOARD, type HubArtifact } from '@shared/api/hub'
import { CommentCard, CommentComposer, DraftsBar, sendPinComment, useDesignComments, type SendTo } from './DesignComments'
import { useArtifactRuntime } from './ArtifactRuntime'
import { ZoomFrame } from '../ZoomFrame'
import { t, tn } from '@shared/i18n'

type PageMsg =
  | { type: 'ready' }
  | { type: 'pin'; target: string | null; x: number; y: number; cx: number; cy: number }
  | { type: 'pinClick'; id: string; cx: number; cy: number }
  | { type: 'key'; key: string }
  | { type: 'scroll'; y: number }
  | { type: 'scrollReady' }

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
/** Validate messages from the page: the page's scripts can forge them, so only expected fields and types */
function cleanPageMsg(raw: unknown): PageMsg | null {
  const d = raw as Record<string, unknown> | null
  if (!d || typeof d !== 'object' || d.__ls !== 1 || typeof d.type !== 'string' || 'cmd' in d) return null
  if (d.type === 'ready' || d.type === 'scrollReady') return { type: d.type }
  if (d.type === 'scroll') return { type: 'scroll', y: Math.max(0, num(d.y)) }
  if (d.type === 'pin') return { type: 'pin', target: typeof d.target === 'string' ? d.target.slice(0, 160) || null : null, x: num(d.x), y: num(d.y), cx: num(d.cx), cy: num(d.cy) }
  if (d.type === 'pinClick' && typeof d.id === 'string') return { type: 'pinClick', id: d.id.slice(0, 64), cx: num(d.cx), cy: num(d.cy) }
  if (d.type === 'key' && typeof d.key === 'string') return { type: 'key', key: d.key.slice(0, 20) }
  return null
}

/**
 * Page at full width, scrollable within the frame – like an artifact in Claude. pins=false (page of a design): without
 * the comment tool, comments live on the canvas there. onCanvas: "Canvas" button for editing.
 */
export function PageWithPins({
  artifact,
  url,
  hasThread,
  pins: pinsOn = true,
  onCanvas,
  onEdit,
  scroll,
  canvasComments = 0
}: {
  artifact: Pick<HubArtifact, 'id' | 'version' | 'title'>
  url: string
  hasThread: boolean
  pins?: boolean
  onCanvas?: () => void
  /** "Edit" button: change texts right on the page */
  onEdit?: () => void
  /** Scroll position shared with in-place editing */
  scroll?: MutableRefObject<number>
  /** Open comments that only exist on the canvas (design with one page) */
  canvasComments?: number
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  /** Pins sit in the page and grow with it; only positions on screen need the scale */
  const zoom = useRef(1)
  const comments = useDesignComments(artifact.id)
  // Live page (manifest): bridge to the broker, consent, "Live" indicator
  const runtime = useArtifactRuntime(frame, artifact)
  const [on, setOn] = useState(false)
  const [composer, setComposer] = useState<{ x: number; y: number; sx: number; sy: number; target: string | null } | null>(null)
  const [card, setCard] = useState<{ id: string; sx: number; sy: number } | null>(null)
  const sendTo: SendTo = hasThread ? 'thread' : 'chat'
  const send = (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ ...m, __ls: 1 }, '*')

  // useDesignComments puts page pins on the draft page (DRAFT_BOARD_ID) so page and canvas show the same ones
  const mine = comments.all.filter((c) => (c.pin?.board === PAGE_PIN_BOARD || c.pin?.board === DRAFT_BOARD_ID) && !c.parentId)
  const pins = mine.map((c) => ({ id: c.id, n: comments.numbers.get(c.id) ?? 0, x: c.pin!.x, y: c.pin!.y, done: !!c.resolvedAt, draft: c.draft, active: card?.id === c.id }))
  if (composer) pins.push({ id: 'neu', n: comments.numbers.size + 1, x: composer.x, y: composer.y, done: false, draft: false, active: true })
  const pinKey = JSON.stringify(pins)
  const state = useRef({ pins, on })
  state.current = { pins, on }
  useEffect(() => send({ cmd: 'pins', pins }), [pinKey])
  useEffect(() => send({ cmd: 'mode', on }), [on])

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const d = cleanPageMsg(e.data)
      if (!d) return
      // Positions in the iframe → screen (for input and card)
      const r = frame.current.getBoundingClientRect()
      if (d.type === 'ready') {
        send({ cmd: 'mode', on: state.current.on })
        send({ cmd: 'pins', pins: state.current.pins })
      } else if (d.type === 'scrollReady') {
        if (scroll?.current) send({ cmd: 'scrollTo', y: scroll.current })
      } else if (d.type === 'scroll') {
        if (scroll) scroll.current = d.y
      } else if (d.type === 'pin') {
        if (!state.current.on) return // only in comment mode (otherwise a page script could open the input)
        setCard(null)
        setComposer({ x: d.x, y: d.y, sx: r.left + d.cx * zoom.current, sy: r.top + d.cy * zoom.current, target: d.target })
      } else if (d.type === 'pinClick') {
        setComposer(null)
        setCard((c) => (c?.id === d.id || d.id === 'neu' ? null : { id: d.id, sx: r.left + d.cx * zoom.current, sy: r.top + d.cy * zoom.current }))
      } else if (d.type === 'key' && d.key === 'Escape') {
        setComposer(null)
        setCard(null)
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])

  const current = card ? comments.all.find((c) => c.id === card.id) : undefined
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ZoomFrame
        id={artifact.id}
        frameRef={frame}
        zoomRef={zoom}
        key={artifact.version}
        title={artifact.title}
        src={`${url}?v=${artifact.version}${pinsOn ? '&ls-pins=1' : ''}${scroll ? '&ls-scroll=1' : ''}`}
      />
      <div className="absolute top-3 right-3 flex gap-2">
      {runtime.badge}
      {/* A live page keeps its connection to the data only as it is: changes go through the chat */}
      {onEdit && !runtime.info && (
        <button
          type="button"
          aria-label={t('Edit the page')}
          data-tip={t('Click texts and change them right on the page')}
          onClick={onEdit}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-line2 bg-pop px-2.5 text-[12.5px] text-ink shadow-[0_2px_8px_rgba(0,0,0,0.12)] hover:bg-hover"
        >
          <Pencil size={14} /> {t('Edit')}
        </button>
      )}
      {onCanvas && (
        <button
          type="button"
          aria-label={t('Edit on the canvas')}
          data-tip={t('Open on the canvas with tools, layers and playback')}
          onClick={onCanvas}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-line2 bg-pop px-2.5 text-[12.5px] text-ink shadow-[0_2px_8px_rgba(0,0,0,0.12)] hover:bg-hover"
        >
          <LayoutGrid size={14} /> {t('Canvas')}
          {canvasComments > 0 && <span className="rounded-full bg-accent px-1.5 text-[11px] text-accent-fg" aria-label={tn(canvasComments, '{count} open comment', '{count} open comments')}>{canvasComments}</span>}
        </button>
      )}
      {pinsOn && (
      <button
        type="button"
        aria-label={t('Comment', undefined, 'noun')}
        aria-pressed={on}
        data-tip={on ? t('Stop commenting (Esc)') : t('Comment on a spot on the page')}
        onClick={() => {
          setOn((v) => !v)
          setComposer(null)
        }}
        className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] shadow-[0_2px_8px_rgba(0,0,0,0.12)] ${
          on ? 'border-accent bg-accent text-accent-fg' : 'border-line2 bg-pop text-ink hover:bg-hover'
        }`}
      >
        <MessageSquarePlus size={14} /> {on ? t('Click a spot') : t('Comment', undefined, 'noun')}
      </button>
      )}
      </div>
      {runtime.overlay}
      {comments.drafts > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-16 z-30 flex justify-center">
          <DraftsBar artifactId={artifact.id} count={comments.drafts} sendTo={sendTo} onSent={comments.reload} />
        </div>
      )}
      {composer && (
        <CommentComposer
          x={composer.sx}
          y={composer.sy}
          target={composer.target ? `${t('Page')} · ${composer.target}` : t('Page')}
          sendTo={sendTo}
          onSend={async (text, draft) => {
            const c = await sendPinComment(artifact.id, text, { board: PAGE_PIN_BOARD, x: composer.x, y: composer.y, anchor: null, target: composer.target }, draft)
            if (c) comments.reload()
            return !!c
          }}
          onClose={() => setComposer(null)}
        />
      )}
      {card && current && (
        <CommentCard
          x={card.sx}
          y={card.sy}
          n={comments.numbers.get(card.id) ?? 0}
          comment={current}
          thread={comments.all.filter((c) => c.parentId === card.id)}
          boardName={t('Page')}
          onChanged={comments.reload}
          onClose={() => setCard(null)}
        />
      )}
    </div>
  )
}
