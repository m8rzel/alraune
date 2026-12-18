// Einfache HTML-Seite mit Kommentar-Pins (wie auf Design-Boards): Werkzeug „Kommentar“ oben rechts, Klick auf eine Stelle
// öffnet die Eingabe; Pins, Faden, Sammeln und „Alle senden“ wie bei Designs. Die Seite bleibt sonst bedienbar.
import { useEffect, useRef, useState } from 'react'
import { LayoutTemplate, MessageSquarePlus } from 'lucide-react'
import { friendlyError, invoke } from '../../lib/api'
import { toast } from '../../lib/toast'
import { PAGE_PIN_BOARD, type HubArtifact } from '@shared/api/hub'
import { CommentCard, CommentComposer, DraftsBar, sendPinComment, useDesignComments } from './DesignComments'

type PageMsg =
  | { type: 'ready' }
  | { type: 'pin'; target: string | null; x: number; y: number; cx: number; cy: number }
  | { type: 'pinClick'; id: string; cx: number; cy: number }
  | { type: 'key'; key: string }

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
/** Nachrichten der Seite prüfen: Skripte der Seite können sie fälschen, also nur erwartete Felder und Typen */
function cleanPageMsg(raw: unknown): PageMsg | null {
  const d = raw as Record<string, unknown> | null
  if (!d || typeof d !== 'object' || d.__ls !== 1 || typeof d.type !== 'string' || 'cmd' in d) return null
  if (d.type === 'ready') return { type: 'ready' }
  if (d.type === 'pin') return { type: 'pin', target: typeof d.target === 'string' ? d.target.slice(0, 160) || null : null, x: num(d.x), y: num(d.y), cx: num(d.cx), cy: num(d.cy) }
  if (d.type === 'pinClick' && typeof d.id === 'string') return { type: 'pinClick', id: d.id.slice(0, 64), cx: num(d.cx), cy: num(d.cy) }
  if (d.type === 'key' && typeof d.key === 'string') return { type: 'key', key: d.key.slice(0, 20) }
  return null
}

export function PageWithPins({ artifact, url, onConverted }: { artifact: Pick<HubArtifact, 'id' | 'version' | 'title' | 'threadId'>; url: string; onConverted?: (a: HubArtifact) => void }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const comments = useDesignComments(artifact.id)
  const [on, setOn] = useState(false)
  const [converting, setConverting] = useState(false)
  const [composer, setComposer] = useState<{ x: number; y: number; sx: number; sy: number; target: string | null } | null>(null)
  const [card, setCard] = useState<{ id: string; sx: number; sy: number } | null>(null)
  const sendTo = artifact.threadId ? 'an den Thread' : 'in den Projekt-Chat'
  const send = (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ ...m, __ls: 1 }, '*')

  const mine = comments.all.filter((c) => c.pin?.board === PAGE_PIN_BOARD && !c.parentId)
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
      // Stellen im iframe → Bildschirm (für Eingabe und Karte)
      const r = frame.current.getBoundingClientRect()
      if (d.type === 'ready') {
        send({ cmd: 'mode', on: state.current.on })
        send({ cmd: 'pins', pins: state.current.pins })
      } else if (d.type === 'pin') {
        if (!state.current.on) return // nur im Kommentar-Modus (sonst könnte ein Seitenskript die Eingabe öffnen)
        setCard(null)
        setComposer({ x: d.x, y: d.y, sx: r.left + d.cx, sy: r.top + d.cy, target: d.target })
      } else if (d.type === 'pinClick') {
        setComposer(null)
        setCard((c) => (c?.id === d.id || d.id === 'neu' ? null : { id: d.id, sx: r.left + d.cx, sy: r.top + d.cy }))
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
      <iframe
        ref={frame}
        key={artifact.version}
        title={artifact.title}
        src={`${url}?v=${artifact.version}&ls-pins=1`}
        sandbox="allow-scripts"
        className="h-full w-full flex-1 border-0 bg-white"
      />
      <div className="absolute top-3 right-3 flex gap-2">
      <button
        type="button"
        aria-label="In Design umwandeln"
        data-tip="Als Design mit einer Seite öffnen: Leinwand, Werkzeuge, Abspielen (neue Version, der Entwurf bleibt im Verlauf)"
        disabled={converting}
        onClick={() => {
          setConverting(true)
          invoke('hub.design.convert', artifact.id).then(
            (a) => {
              setConverting(false)
              toast.success(`„${artifact.title}“ ist jetzt ein Design`)
              onConverted?.(a)
            },
            (e) => {
              setConverting(false)
              toast.error(friendlyError(e))
            }
          )
        }}
        className="flex h-8 items-center gap-1.5 rounded-lg border border-line2 bg-pop px-2.5 text-[12.5px] text-ink shadow-[0_2px_8px_rgba(0,0,0,0.12)] hover:bg-hover disabled:opacity-60"
      >
        <LayoutTemplate size={14} /> {converting ? 'Wandelt um …' : 'In Design umwandeln'}
      </button>
      <button
        type="button"
        aria-label="Kommentar"
        aria-pressed={on}
        data-tip={on ? 'Kommentieren beenden (Esc)' : 'An eine Stelle der Seite kommentieren'}
        onClick={() => {
          setOn((v) => !v)
          setComposer(null)
        }}
        className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] shadow-[0_2px_8px_rgba(0,0,0,0.12)] ${
          on ? 'border-accent bg-accent text-accent-fg' : 'border-line2 bg-pop text-ink hover:bg-hover'
        }`}
      >
        <MessageSquarePlus size={14} /> {on ? 'Klick auf eine Stelle' : 'Kommentar'}
      </button>
      </div>
      {comments.drafts > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-16 z-30 flex justify-center">
          <DraftsBar artifactId={artifact.id} count={comments.drafts} sendTo={sendTo} onSent={comments.reload} />
        </div>
      )}
      {composer && (
        <CommentComposer
          x={composer.sx}
          y={composer.sy}
          target={composer.target ? `Seite · ${composer.target}` : 'Seite'}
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
          boardName="Seite"
          onChanged={comments.reload}
          onClose={() => setCard(null)}
        />
      )}
    </div>
  )
}
