// Comment pins on Markdown and PDF (as on HTML pages): "Comment" tool at the top right, a click on a spot
// opens the input; pins, thread, collecting and "Send all" as with designs. Markdown is rendered here ourselves,
// PDFs are drawn page by page by pdf.js (the Chromium viewer does not expose positions).
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { DRAFT_BOARD_ID, PAGE_PIN_BOARD, type ArtifactComment, type HubArtifact } from '@shared/api/hub'
import { friendlyError, invoke, useApi } from '../../lib/api'
import { Markdown } from '../Markdown'
import { Spinner } from '../ui'
import { useScrollZoom } from '../ScrollZoom'
import { CommentCard, CommentComposer, DraftsBar, PinDot, sendPinComment, useDesignComments, type SendTo } from './DesignComments'
import { useArtifactLock } from '../share/ArtifactRights'
import { t } from '@shared/i18n'

type PinPick = { x: number; y: number; anchor: string | null; target: string | null; sx: number; sy: number }
type Art = Pick<HubArtifact, 'id' | 'version' | 'title' | 'threadId'> & { projectId?: string }

/** Shared state: comments, mode, input and card. Provides the pins and the floating parts. */
function usePagePins(artifact: Art, remote = false) {
  const comments = useDesignComments(remote ? null : artifact.id)
  // "Read only" (permissions per artifact in a shared project): see pins, but don't comment
  const canComment = useArtifactLock(remote ? null : artifact.projectId, `design:${artifact.id}`) !== 'viewer' && !remote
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

  /** Pin at a spot in the content (left/top in px relative to the surrounding, relatively positioned element). */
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

/** Readable spot in the Markdown: kind of block and its beginning, e.g. paragraph "Costs are rising …" */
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
 * Markdown artifact rendered as in the chat, with comment pins. A spot is attached to the block (anchor "block:N", y from its
 * top edge) so it moves along with a different column width; x is a fraction of the column width (in thousandths).
 */
export function MarkdownWithPins({ artifact, text }: { artifact: Art; text: string }) {
  const pins = usePagePins(artifact)
  const box = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  // The column grows with the zoom and wraps to the area; positions on screen are divided by it
  const { z, bar } = useScrollZoom(artifact.id, root, scroller)
  const [tops, setTops] = useState<{ blocks: number[]; width: number }>({ blocks: [], width: 0 })
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => {
      const r = el.getBoundingClientRect()
      setTops({ blocks: blocksIn(el).map((b) => (b.getBoundingClientRect().top - r.top) / z), width: el.clientWidth })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [text, z])
  // Spot → px in the column (pins without a block anchor as before: px)
  const at = (anchor: string | null | undefined, x: number, y: number): [number, number] => {
    const i = blockIndex(anchor)
    if (i === null) return [x, y]
    return [(x / 1000) * tops.width, (tops.blocks[i] ?? 0) + y]
  }
  return (
    <div ref={root} className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto bg-surface">
        <div
          ref={box}
          style={{ zoom: z }}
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
            const x = Math.round(((e.clientX - r.left) / Math.max(1, r.width)) * 1000)
            if (i >= 0) pins.pick({ x, y: (e.clientY - inside!.getBoundingClientRect().top) / z, anchor: `block:${i}`, target: label, sx: e.clientX, sy: e.clientY })
            // between blocks: attach to the previous block (or to the start)
            else {
              const all = blocksIn(box.current)
              let k = -1
              all.forEach((b, n) => {
                if (b.getBoundingClientRect().top <= e.clientY) k = n
              })
              const top = k >= 0 ? all[k].getBoundingClientRect().top : r.top
              const prev = k >= 0 ? blockLabel(all[k].tagName, all[k].textContent ?? '') : null
              pins.pick({ x, y: (e.clientY - top) / z, anchor: k >= 0 ? `block:${k}` : null, target: prev ? t('after {block}', { block: prev }) : t('Beginning'), sx: e.clientX, sy: e.clientY })
            }
          }}
        >
          <Markdown text={text} />
          {pins.mine.map((c) => pins.dot(c, ...at(c.pin!.anchor, c.pin!.x, c.pin!.y)))}
          {pins.composer && pins.dot('neu', ...at(pins.composer.anchor, pins.composer.x, pins.composer.y))}
        </div>
      </div>
      {bar}
      {pins.floating}
    </div>
  )
}

const PAGE_GAP = 16
const MAX_PAGE_WIDTH = 900
const MAX_PAGE_PIXELS = 24_000_000

/** One PDF page: canvas at the column's width (crisp with devicePixelRatio). */
function PdfPage({ doc, n, width, root, children, onPick }: { doc: PDFDocumentProxy; n: number; width: number; root: HTMLElement | null; children: React.ReactNode; onPick?: (x: number, y: number, e: React.MouseEvent) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const [base, setBase] = useState<{ w: number; h: number } | null>(null)
  // From the page's own dimensions, so that a new width applies at once and nothing jumps while zooming
  const size = base && { h: (base.h * width) / base.w, scale: width / base.w }
  // Only draw once the page comes near the visible area (large PDFs would otherwise mean hundreds of MB of canvas);
  // pages scrolled far away release their canvas again
  const [near, setNear] = useState(false)
  const drawn = useRef(false)
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    // root = the scroll container, otherwise it clips earlier and the lead margin has no effect
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root, rootMargin: '1200px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [root])
  // Page dimensions already beforehand (for placeholders and pins)
  useEffect(() => {
    let cancelled = false
    doc
      .getPage(n)
      .then((page) => {
        if (cancelled) return
        const own = page.getViewport({ scale: 1 })
        setBase({ w: own.width, h: own.height })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [doc, n])
  useEffect(() => {
    const c = canvas.current
    if (!near) {
      if (c) {
        c.width = 0
        c.height = 0
      }
      drawn.current = false
      return
    }
    let cancelled = false
    let task: { cancel: () => void } | null = null
    const draw = async () => {
      const page = await doc.getPage(n)
      if (cancelled) return
      const own = page.getViewport({ scale: 1 })
      const scale = (width / own.width) * (window.devicePixelRatio || 1)
      // Very large pages: at most this many pixels per page, otherwise the memory runs out
      const vp = page.getViewport({ scale: Math.min(scale, Math.sqrt(MAX_PAGE_PIXELS / (own.width * own.height))) })
      // Draw aside and swap when done: until then the previous picture stays, stretched
      const next = document.createElement('canvas')
      next.width = Math.floor(vp.width)
      next.height = Math.floor(vp.height)
      const running = page.render({ canvas: next, viewport: vp })
      task = running
      await running.promise
      const shown = canvas.current
      if (cancelled || !shown) return
      shown.width = next.width
      shown.height = next.height
      shown.getContext('2d')?.drawImage(next, 0, 0)
      drawn.current = true
    }
    // While zooming not on every step
    const timer = setTimeout(() => void draw().catch(() => undefined), drawn.current ? 120 : 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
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
/** Pin on a PDF page: x/y in PDF points, converted here to px of the drawn page. */
function ScaledDot({ x, y, render }: { x: number; y: number; render: (left: number, top: number) => React.ReactNode }) {
  const scale = useContext(PdfScale)
  return <>{render(x * scale, y * scale)}</>
}

const pageOf = (anchor: string | null | undefined) => Number(/^page:(\d{1,5})$/.exec(anchor ?? '')?.[1] ?? 0)

/** PDF with comment pins: pages via pdf.js (worker from our own package, no scripts from the document). */
export function PdfWithPins({ artifact, remote = false }: { artifact: Art; /** On another computer: without comments */ remote?: boolean }) {
  const pins = usePagePins(artifact, remote)
  const root = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [column, setColumn] = useState({ page: 0, area: 0 })
  const { z, bar } = useScrollZoom(artifact.id, root, scroller, { fit: column.page ? column.area / column.page : 1 })
  const width = column.page * z

  useEffect(() => {
    let alive = true
    let task: { destroy: () => Promise<void> } | null = null
    setDoc(null)
    setErr(null)
    void (async () => {
      try {
        const [pdfjs, worker, data] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url'), invoke('hub.artifacts.pdfData', artifact.id, artifact.version)])
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default
        if (!alive) return
        // Helper files from our own build (electron.vite.config.ts): fonts, CMaps, color profiles, image decoders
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
    // rounded to 20 px and briefly debounced: dragging the column doesn't redraw every page on every pixel
    const apply = () => {
      const area = Math.max(200, Math.floor((el.clientWidth - 48) / 20) * 20)
      setColumn({ page: Math.min(MAX_PAGE_WIDTH, area), area })
    }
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
    <div ref={root} className="relative flex min-h-0 flex-1 flex-col">
      <div ref={scroller} className={`min-h-0 flex-1 overflow-auto bg-raised2 py-6 ${pins.on ? '[&_canvas]:cursor-crosshair' : ''}`}>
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
      {bar}
      {pins.floating}
    </div>
  )
}

/** Fetch the Markdown source of the current version and show it with pins. */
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
