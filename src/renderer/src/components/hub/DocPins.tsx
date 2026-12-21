// Kommentar-Pins auf Markdown und PDF (wie auf HTML-Seiten): Werkzeug „Kommentar“ oben rechts, Klick auf eine Stelle
// öffnet die Eingabe; Pins, Faden, Sammeln und „Alle senden“ wie bei Designs. Markdown wird hier selbst gerendert,
// PDFs zeichnet pdf.js Seite für Seite (der Chromium-Betrachter gibt keine Stellen heraus).
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { DRAFT_BOARD_ID, PAGE_PIN_BOARD, type ArtifactComment, type HubArtifact } from '@shared/api/hub'
import { friendlyError, invoke, useApi } from '../../lib/api'
import { Markdown } from '../Markdown'
import { Spinner } from '../ui'
import { CommentCard, CommentComposer, DraftsBar, PinDot, sendPinComment, useDesignComments, type SendTo } from './DesignComments'
import { useArtifactLock } from '../share/ArtifactRights'
import { t } from '@shared/i18n'

type PinPick = { x: number; y: number; anchor: string | null; target: string | null; sx: number; sy: number }
type Art = Pick<HubArtifact, 'id' | 'version' | 'title' | 'threadId'> & { projectId?: string }

/** Gemeinsamer Zustand: Kommentare, Modus, Eingabe und Karte. Liefert die Pins und die schwebenden Teile. */
function usePagePins(artifact: Art) {
  const comments = useDesignComments(artifact.id)
  // „Nur lesen“ (Rechte je Artefakt im geteilten Projekt): Pins sehen, aber nicht kommentieren
  const canComment = useArtifactLock(artifact.projectId, `design:${artifact.id}`) !== 'viewer'
  const [on, setOn] = useState(false)
  const [composer, setComposer] = useState<PinPick | null>(null)
  const [card, setCard] = useState<{ id: string; sx: number; sy: number } | null>(null)
  const sendTo: SendTo = artifact.threadId ? 'thread' : 'chat'
  const mine: ArtifactComment[] = comments.all.filter((c) => c.pin && !c.parentId && c.pin.board === DRAFT_BOARD_ID)

  useEffect(() => {
    if (!on) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || composer || card) return
      setOn(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [on, composer, card])

  const pick = (p: PinPick) => {
    setCard(null)
    setComposer(p)
  }

  /** Pin an einer Stelle des Inhalts (left/top in px relativ zum umgebenden, relativ positionierten Element). */
  const dot = (c: ArtifactComment | 'neu', left: number, top: number) => {
    if (c === 'neu')
      return (
        <div key="neu" className="absolute z-10" style={{ left, top }}>
          <PinDot n={comments.numbers.size + 1} resolved={false} active label={t('New comment')} onClick={() => setComposer(null)} />
        </div>
      )
    const n = comments.numbers.get(c.id) ?? 0
    return (
      <div key={c.id} className="absolute z-10" style={{ left, top }}>
        <PinDot
          n={n}
          resolved={!!c.resolvedAt}
          draft={c.draft}
          active={card?.id === c.id}
          label={t('Comment {n}', { n })}
          onClick={(e) => {
            e.stopPropagation()
            setComposer(null)
            setCard((k) => (k?.id === c.id ? null : { id: c.id, sx: e.clientX, sy: e.clientY }))
          }}
        />
      </div>
    )
  }

  const current = card ? comments.all.find((c) => c.id === card.id) : undefined
  const floating = (
    <>
      <div className={`absolute top-3 right-5 z-20 ${canComment ? '' : 'hidden'}`}>
        <button
          type="button"
          aria-label={t('Comment', undefined, 'noun')}
          aria-pressed={on}
          data-tip={on ? t('Stop commenting (Esc)') : t('Comment on a spot')}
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
          target={composer.target ?? t('Spot')}
          sendTo={sendTo}
          onSend={async (text, draft) => {
            const c = await sendPinComment(artifact.id, text, { board: PAGE_PIN_BOARD, x: composer.x, y: composer.y, anchor: composer.anchor, target: composer.target }, draft)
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
          boardName={t('Spot')}
          readOnly={!canComment}
          onChanged={comments.reload}
          onClose={() => setCard(null)}
        />
      )}
    </>
  )
  return { on, mine, composer, pick, dot, floating }
}

const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,pre,blockquote,td,th,img'
// English labels; translated where shown (blockLabel)
const LABELS: Record<string, string> = { H1: 'Heading', H2: 'Heading', H3: 'Heading', H4: 'Heading', H5: 'Heading', H6: 'Heading', P: 'Paragraph', LI: 'List item', PRE: 'Code', BLOCKQUOTE: 'Quote', TD: 'Cell', TH: 'Column header', IMG: 'Image' }

/** Lesbare Stelle im Markdown: Art des Blocks und sein Anfang, z. B. Absatz „Die Kosten steigen …“ */
export function blockLabel(tag: string, text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const short = flat.length > 60 ? `${flat.slice(0, 60)} …` : flat
  const kind = t(LABELS[tag] ?? 'Text')
  return short ? t('{kind} “{text}”', { kind, text: short }) : kind
}

const blocksIn = (box: HTMLElement) => [...box.querySelectorAll(BLOCKS)].filter((el) => !el.closest('[data-pin]')) as HTMLElement[]
const blockIndex = (anchor: string | null | undefined) => {
  const m = /^block:(\d{1,5})$/.exec(anchor ?? '')
  return m ? Number(m[1]) : null
}

/**
 * Markdown-Artefakt gerendert wie im Chat, mit Kommentar-Pins. Eine Stelle hängt am Block (Anker „block:N“, y ab dessen
 * Oberkante), damit sie bei anderer Spaltenbreite mitwandert; x ist ein Anteil der Spaltenbreite (in Tausendsteln).
 */
export function MarkdownWithPins({ artifact, text }: { artifact: Art; text: string }) {
  const pins = usePagePins(artifact)
  const box = useRef<HTMLDivElement>(null)
  const [tops, setTops] = useState<{ blocks: number[]; width: number }>({ blocks: [], width: 0 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setTops({ blocks: blocksIn(el).map((b) => b.getBoundingClientRect().top - r.top), width: el.clientWidth })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text])
  // Stelle → px in der Spalte (Pins ohne Block-Anker wie früher: px)
  const at = (anchor: string | null | undefined, x: number, y: number): [number, number] => {
    const i = blockIndex(anchor)
    if (i === null) return [x, y]
    return [(x / 1000) * tops.width, (tops.blocks[i] ?? 0) + y]
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto bg-surface">
        <div
          ref={box}
          className={`relative mx-auto max-w-[48rem] px-8 py-6 ${pins.on ? 'cursor-crosshair [&_*]:cursor-crosshair' : ''}`}
          onClickCapture={(e) => {
            if (!pins.on || !box.current) return
            if ((e.target as HTMLElement).closest('[data-pin]')) return
            e.preventDefault()
            e.stopPropagation()
            const r = box.current.getBoundingClientRect()
            const el = (e.target as HTMLElement).closest(BLOCKS) as HTMLElement | null
            const inside = el && box.current.contains(el) ? el : null
            const label = inside ? blockLabel(inside.tagName, inside.tagName === 'IMG' ? (inside.getAttribute('alt') ?? '') : (inside.textContent ?? '')) : null
            const i = inside ? blocksIn(box.current).indexOf(inside) : -1
            const x = Math.round(((e.clientX - r.left) / Math.max(1, box.current.clientWidth)) * 1000)
            if (i >= 0) pins.pick({ x, y: e.clientY - inside!.getBoundingClientRect().top, anchor: `block:${i}`, target: label, sx: e.clientX, sy: e.clientY })
            // zwischen den Blöcken: am vorigen Block festmachen (oder am Anfang)
            else {
              const all = blocksIn(box.current)
              let k = -1
              all.forEach((b, n) => {
                if (b.getBoundingClientRect().top <= e.clientY) k = n
              })
              const top = k >= 0 ? all[k].getBoundingClientRect().top : r.top
              const prev = k >= 0 ? blockLabel(all[k].tagName, all[k].textContent ?? '') : null
              pins.pick({ x, y: e.clientY - top, anchor: k >= 0 ? `block:${k}` : null, target: prev ? t('after {block}', { block: prev }) : t('Beginning'), sx: e.clientX, sy: e.clientY })
            }
          }}
        >
          <Markdown text={text} />
          {pins.mine.map((c) => pins.dot(c, ...at(c.pin!.anchor, c.pin!.x, c.pin!.y)))}
          {pins.composer && pins.dot('neu', ...at(pins.composer.anchor, pins.composer.x, pins.composer.y))}
        </div>
      </div>
      {pins.floating}
    </div>
  )
}

const PAGE_GAP = 16
const MAX_PAGE_WIDTH = 900

/** Eine PDF-Seite: Leinwand in Breite der Spalte (gestochen scharf mit devicePixelRatio). */
function PdfPage({ doc, n, width, root, children, onPick }: { doc: PDFDocumentProxy; n: number; width: number; root: HTMLElement | null; children: React.ReactNode; onPick?: (x: number, y: number, e: React.MouseEvent) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number; scale: number } | null>(null)
  // Erst zeichnen, wenn die Seite in die Nähe des sichtbaren Bereichs kommt (große PDFs sonst Hunderte MB Leinwand);
  // weit weg gescrollte Seiten geben die Leinwand wieder frei
  const [near, setNear] = useState(false)
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    // root = der Scroll-Container, sonst schneidet er vorher ab und der Vorlauf wirkt nicht
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root, rootMargin: '1200px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [root])
  // Maße der Seite schon vorher (für Platzhalter und Pins)
  useEffect(() => {
    let cancelled = false
    doc
      .getPage(n)
      .then((page) => {
        if (cancelled) return
        const base = page.getViewport({ scale: 1 })
        const scale = width / base.width
        setSize({ w: width, h: base.height * scale, scale })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [doc, n, width])
  useEffect(() => {
    const c = canvas.current
    if (!near) {
      if (c) {
        c.width = 0
        c.height = 0
      }
      return
    }
    let cancelled = false
    let task: { cancel: () => void } | null = null
    doc
      .getPage(n)
      .then((page) => {
      if (cancelled || !canvas.current) return
      const base = page.getViewport({ scale: 1 })
      const scale = width / base.width
      const ratio = window.devicePixelRatio || 1
      const vp = page.getViewport({ scale: scale * ratio })
      canvas.current.width = Math.floor(vp.width)
      canvas.current.height = Math.floor(vp.height)
      const t = page.render({ canvas: canvas.current, viewport: vp })
      task = t
      t.promise.catch(() => undefined)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [doc, n, width, near])
  return (
    <div
      ref={wrap}
      data-pdf-page={n}
      className="relative mx-auto bg-white shadow-[0_1px_4px_rgba(0,0,0,0.18)]"
      style={{ width, height: size?.h ?? width * 1.3, marginBottom: PAGE_GAP }}
      onClickCapture={(e) => {
        if (!onPick || !size || (e.target as HTMLElement).closest('[data-pin]')) return
        const r = e.currentTarget.getBoundingClientRect()
        onPick((e.clientX - r.left) / size.scale, (e.clientY - r.top) / size.scale, e)
      }}
    >
      <canvas ref={canvas} className="block h-full w-full" />
      {size && children && <PdfScale.Provider value={size.scale}>{children}</PdfScale.Provider>}
    </div>
  )
}

const PdfScale = createContext(1)
/** Pin einer PDF-Seite: x/y in PDF-Punkten, hier in px der gezeichneten Seite umgerechnet. */
function ScaledDot({ x, y, render }: { x: number; y: number; render: (left: number, top: number) => React.ReactNode }) {
  const scale = useContext(PdfScale)
  return <>{render(x * scale, y * scale)}</>
}

const pageOf = (anchor: string | null | undefined) => Number(/^page:(\d{1,5})$/.exec(anchor ?? '')?.[1] ?? 0)

/** PDF mit Kommentar-Pins: Seiten über pdf.js (Worker aus dem eigenen Paket, keine Skripte des Dokuments). */
export function PdfWithPins({ artifact }: { artifact: Art }) {
  const pins = usePagePins(artifact)
  const scroller = useRef<HTMLDivElement>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    let alive = true
    let task: { destroy: () => Promise<void> } | null = null
    setDoc(null)
    setErr(null)
    void (async () => {
      try {
        const [pdfjs, worker, data] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'), invoke('hub.artifacts.pdfData', artifact.id)])
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default
        if (!alive) return
        // Hilfsdateien aus dem eigenen Build (electron.vite.config.ts): Schriften, CMaps, Farbprofile, Bild-Decoder
        const assets = new URL('pdfjs/', document.baseURI).href
        const t = pdfjs.getDocument({
          data,
          enableXfa: false,
          cMapUrl: `${assets}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${assets}standard_fonts/`,
          wasmUrl: `${assets}wasm/`,
          iccUrl: `${assets}iccs/`
        })
        task = t
        const loaded = await t.promise
        if (alive) setDoc(loaded)
      } catch (e) {
        if (alive) setErr(friendlyError(e))
      }
    })()
    return () => {
      alive = false
      void task?.destroy()
    }
  }, [artifact.id, artifact.version])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let timer: ReturnType<typeof setTimeout> | undefined
    // auf 20 px gerundet und kurz entprellt: Ziehen an der Spalte zeichnet nicht jede Seite bei jedem Pixel neu
    const apply = () => setWidth(Math.min(MAX_PAGE_WIDTH, Math.max(200, Math.floor((el.clientWidth - 48) / 20) * 20)))
    const ro = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(apply, 120)
    })
    apply()
    ro.observe(el)
    return () => {
      clearTimeout(timer)
      ro.disconnect()
    }
  }, [])

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className={`min-h-0 flex-1 overflow-y-auto bg-raised2 py-6 ${pins.on ? '[&_canvas]:cursor-crosshair' : ''}`}>
        {err && <div className="m-auto p-6 text-center text-[13px] text-muted">{err}</div>}
        {!err && !doc && (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        )}
        {doc &&
          width > 0 &&
          Array.from({ length: doc.numPages }, (_, i) => i + 1).map((n) => (
            <PdfPage
              key={n}
              doc={doc}
              n={n}
              width={width}
              root={scroller.current}
              onPick={pins.on ? (x, y, e) => pins.pick({ x, y, anchor: `page:${n}`, target: t('Page {n}', { n }), sx: e.clientX, sy: e.clientY }) : undefined}
            >
              {pins.mine.filter((c) => pageOf(c.pin!.anchor) === n).map((c) => <ScaledDot key={c.id} x={c.pin!.x} y={c.pin!.y} render={(l, t) => pins.dot(c, l, t)} />)}
              {pins.composer && pageOf(pins.composer.anchor) === n && <ScaledDot x={pins.composer.x} y={pins.composer.y} render={(l, t) => pins.dot('neu', l, t)} />}
            </PdfPage>
          ))}
      </div>
      {pins.floating}
    </div>
  )
}

/** Markdown-Quelltext der aktuellen Version holen und mit Pins zeigen. */
export function CurrentMarkdown({ artifact }: { artifact: Art }) {
  const { data, error } = useApi('hub.artifacts.versionPreview', [artifact.id, artifact.version])
  if (error) return <div className="m-auto text-[13px] text-muted">{error}</div>
  if (!data)
    return (
      <div className="m-auto">
        <Spinner />
      </div>
    )
  if (data.markdown === undefined) return <iframe title={artifact.title} srcDoc={data.html ?? ''} sandbox="" className="h-full w-full flex-1 border-0 bg-white" />
  return <MarkdownWithPins artifact={artifact} text={data.markdown} />
}
