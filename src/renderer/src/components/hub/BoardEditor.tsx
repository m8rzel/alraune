import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  MousePointer2,
  Redo2,
  Square,
  Rows3,
  Columns3,
  LayoutGrid,
  Trash2,
  Type,
  Undo2,
  MessageSquarePlus,
  MessagesSquare,
  Shapes,
  AlignHorizontalJustifyStart,
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  StretchHorizontal,
  SlidersHorizontal
} from 'lucide-react'
import type { ArtifactComment, DesignBoard, DesignChange, DesignView } from '@shared/api/hub'
import { CommentCard, CommentComposer, type SendTo } from './DesignComments'
import { friendlyError, invoke } from '../../lib/api'
import { toast } from '../../lib/toast'
import { MenuButton } from '../Menu'
import { Select } from '../controls'
import { Button, IconButton } from '../ui'
import { FormatBar, type Caret, type ElementRect } from './FormatBar'
import { captureSelection, resolveSelection, type SavedSelection } from './boardSelection'
import { t } from '@shared/i18n'

type Tool = 'select' | 'text' | 'box' | 'comment'
const MULTI_ID = '*multi'
/** Further shapes that are inserted right into the selected element (otherwise into the page) */
const SHAPES: { kind: string; label: string }[] = [
  { kind: 'ellipse', label: 'Circle' },
  { kind: 'line', label: 'Line' },
  { kind: 'button', label: 'Button' },
  { kind: 'image', label: 'Image placeholder' },
  { kind: 'frame', label: 'Frame (auto layout)' },
  { kind: 'note', label: 'Note' }
]
type Zoom = 'fit' | 0.5 | 1
export type EditorSlots = { toolbar: HTMLElement; stage: HTMLElement; layers: HTMLElement; panel: HTMLElement }
type TreeNode = { id: string; tag: string; text: string; cls: string; depth: number; leaf: boolean; generated: boolean; auto: boolean }
type Info = {
  id: string
  tag: string
  label: string
  isBody: boolean
  generated: boolean
  /** One text, possibly with bold words and links in it: can be typed into */
  textual: boolean
  text: string | null
  src: string | null
  /** Links only: target (empty = none) */
  href: string | null
  styles: Record<string, string>
  inline: string
}
type Msg =
  | { type: 'ready' }
  | { type: 'tree'; nodes: TreeNode[] }
  | { type: 'select'; info: Info | null }
  | { type: 'changed'; html: string | null }
  | { type: 'html'; nonce: string; html: string }
  | { type: 'history'; canUndo: boolean; canRedo: boolean }
  | { type: 'tool'; tool: Tool }
  | { type: 'key'; key: string }
  | { type: 'code'; id: string; html: string | null }
  | { type: 'vars'; vars: { name: string; value: string }[] }
  | { type: 'error'; message: string }
  | { type: 'pin'; anchor: string | null; target: string | null; x: number; y: number; cx: number; cy: number }
  | { type: 'pinClick'; id: string; cx: number; cy: number }
  | { type: 'multi'; ids: string[] }
  | { type: 'editing'; on: boolean }
  | { type: 'rect'; rect: ElementRect | null }
  | { type: 'caret'; state: Caret | null }
  | { type: 'scripted'; id: string; text: string; html: string }
  | { type: 'scroll'; y: number }

const TOOLS: Tool[] = ['select', 'text', 'box', 'comment']
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: unknown, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '')
/** Validate messages from the board: the board's scripts can forge them, so only expected fields and types. */
function cleanMsg(raw: unknown): Msg | null {
  const d = raw as Record<string, unknown> | null
  if (!d || typeof d !== 'object' || d.__ls !== 1 || typeof d.type !== 'string' || 'cmd' in d) return null
  switch (d.type) {
    case 'ready':
      return { type: d.type }
    case 'changed':
      return { type: 'changed', html: typeof d.html === 'string' && d.html.length < 8_000_000 ? d.html : null }
    case 'tree':
      if (!Array.isArray(d.nodes)) return null
      return {
        type: 'tree',
        nodes: d.nodes.slice(0, 1500).map((n: any) => ({
          id: str(n?.id, 64), tag: str(n?.tag, 32), text: str(n?.text, 80), cls: str(n?.cls, 64),
          depth: Math.min(60, Math.max(0, Number(n?.depth) || 0)), leaf: !!n?.leaf, generated: !!n?.generated, auto: !!n?.auto
        }))
      }
    case 'select': {
      const i = d.info as any
      if (!i) return { type: 'select', info: null }
      const styles: Record<string, string> = {}
      for (const [k, v] of Object.entries(i.styles ?? {})) if (typeof v === 'string') styles[k] = v.slice(0, 200)
      return {
        type: 'select',
        info: {
          id: str(i.id, 64), tag: str(i.tag, 32), label: str(i.label, 120), isBody: !!i.isBody, generated: !!i.generated, textual: !!i.textual,
          text: typeof i.text === 'string' ? i.text.slice(0, 20000) : null, src: typeof i.src === 'string' ? i.src.slice(0, 4000) : null,
          href: typeof i.href === 'string' ? i.href.slice(0, 2000) : null,
          styles, inline: str(i.inline)
        }
      }
    }
    case 'html':
      return typeof d.html === 'string' && typeof d.nonce === 'string' ? { type: 'html', nonce: d.nonce, html: d.html } : null
    case 'history':
      return { type: 'history', canUndo: !!d.canUndo, canRedo: !!d.canRedo }
    case 'tool':
      return TOOLS.includes(d.tool as Tool) ? { type: 'tool', tool: d.tool as Tool } : null
    case 'key':
      return { type: 'key', key: str(d.key, 20) }
    case 'code':
      return { type: 'code', id: str(d.id, 64), html: typeof d.html === 'string' ? d.html : null }
    case 'vars':
      return Array.isArray(d.vars) ? { type: 'vars', vars: d.vars.slice(0, 200).map((v: any) => ({ name: str(v?.name, 82), value: str(v?.value, 200) })).filter((v) => v.name.startsWith('--')) } : null
    case 'error':
      return { type: 'error', message: str(d.message, 160) }
    case 'pin':
      return { type: 'pin', anchor: str(d.anchor, 64) || null, target: str(d.target, 160) || null, x: num(d.x), y: num(d.y), cx: num(d.cx), cy: num(d.cy) }
    case 'pinClick':
      return { type: 'pinClick', id: str(d.id, 64), cx: num(d.cx), cy: num(d.cy) }
    case 'multi':
      return Array.isArray(d.ids) ? { type: 'multi', ids: d.ids.slice(0, 200).map((x) => str(x, 64)).filter(Boolean) } : null
    case 'editing':
      return { type: 'editing', on: !!d.on }
    case 'rect': {
      const r = d.rect as Record<string, unknown> | null
      return { type: 'rect', rect: r && typeof r === 'object' ? { x: num(r.x), y: num(r.y), w: num(r.w), h: num(r.h) } : null }
    }
    case 'caret': {
      const c = d.state as Record<string, unknown> | null
      return { type: 'caret', state: c && typeof c === 'object' ? { range: !!c.range, plain: !!c.plain, bold: !!c.bold, italic: !!c.italic, href: typeof c.href === 'string' ? c.href.slice(0, 2000) : null } : null }
    }
    case 'scripted':
      return { type: 'scripted', id: str(d.id, 64), text: str(d.text, 200), html: str(d.html, 2000) }
    case 'scroll':
      return { type: 'scroll', y: Math.max(0, num(d.y)) }
  }
  return null
}

// English names; translated where shown (tagName)
const TAG_NAMES: Record<string, string> = {
  h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading',
  p: 'Text', span: 'Text', strong: 'Text', em: 'Text', small: 'Text', label: 'Caption', a: 'Link', button: 'Button',
  img: 'Image', svg: 'Graphic', input: 'Input field', textarea: 'Input field', select: 'Dropdown', ul: 'List', ol: 'List',
  li: 'List item', header: 'Header', footer: 'Footer', nav: 'Navigation', main: 'Main area', section: 'Section',
  article: 'Article', aside: 'Sidebar', form: 'Form', table: 'Table', div: 'Frame', body: 'Page'
}
const tagName = (tag: string) => (TAG_NAMES[tag] ? t(TAG_NAMES[tag], undefined, 'html element') : tag)
const layerName = (n: { tag: string; text: string; cls: string; leaf: boolean }) =>
  n.leaf && n.text ? n.text : `${tagName(n.tag)}${n.cls ? ` · ${n.cls}` : ''}`

/** rgb()/rgba() from getComputedStyle → #rrggbb (opacity 0 → empty). */
function cssColorToHex(c: string): string {
  const m = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+))?\s*\)/.exec(c)
  if (!m) return c.startsWith('#') ? c : ''
  if (m[4] !== undefined && Number(m[4]) === 0) return ''
  return `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('')}`
}
const px = (v: string | undefined) => (v ? String(Math.round(parseFloat(v) * 10) / 10) : '')

/**
 * A board opened large: click elements, layers on the left, properties on the right – changes land in the
 * board's source and are saved after a one-second pause (one editing pass = one version).
 */
export function BoardEditor({
  artifactId,
  view,
  board,
  boardsPanel,
  leading,
  trailing,
  onBack,
  backLabel,
  guard,
  onSaved,
  comments,
  numbers,
  showResolved,
  sendTo,
  onComment,
  onCommentsChanged,
  onAskChat,
  slots,
  panelTab,
  boardProps,
  startAt,
  allBoards,
  page
}: {
  artifactId: string
  view: DesignView
  board: DesignBoard
  /** List of all boards for the second tab on the left */
  boardsPanel: ReactNode
  leading: ReactNode
  trailing: ReactNode
  onBack: () => void
  backLabel: string
  /** Called by the viewer before it switches the board or closes the editor */
  guard: MutableRefObject<((then: () => void) => void) | null>
  onSaved: (v: DesignView) => void
  comments: ArtifactComment[]
  numbers: Map<string, number>
  showResolved: boolean
  sendTo: SendTo
  onComment: (x: number, y: number, text: string, anchor: string | null, target: string | null, draft: boolean) => Promise<boolean>
  onCommentsChanged: () => void
  /** Selection as context into the chat (the design's thread or the project chat) */
  onAskChat: (el: { id: string; label: string; html: string | null }) => void
  /** Editing layer on the canvas: toolbar, board, layers and sidebar go into these slots */
  slots?: EditorSlots | null
  /** Tab of the canvas sidebar (only with slots) */
  panelTab?: 'props' | 'code' | 'vars'
  /** Properties of the board while no element is selected (only with slots) */
  boardProps?: ReactNode
  /** Position of the double click in the board: select the element there right away */
  startAt?: { x: number; y: number } | null
  /** All boards of the design (link targets) */
  allBoards?: { id: string; name: string }[]
  /** Page view: the page stays as wide as it is, one click on a text types. Holds the shared scroll position */
  page?: MutableRefObject<number>
}) {
  const readOnly = !view.current
  const frame = useRef<HTMLIFrameElement>(null)
  const [session, setSession] = useState(0)
  const [tree, setTree] = useState<TreeNode[]>([])
  const [sel, setSel] = useState<Info | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const [hist, setHist] = useState({ canUndo: false, canRedo: false })
  const [tool, setTool] = useState<Tool>('select')
  const [zoom, setZoom] = useState<Zoom>('fit')
  const [tab, setTab] = useState<'layers' | 'boards'>('layers')
  const [panel, setPanel] = useState<'props' | 'code' | 'vars'>('props')
  /** Page view: properties are only there on request */
  const [showPanel, setShowPanel] = useState(false)
  const [typing, setTyping] = useState(false)
  const [caret, setCaret] = useState<Caret | null>(null)
  /** Position of the selected element in the board; read by the format bar on every frame */
  const elRect = useRef<ElementRect | null>(null)
  /** Multi-selection (shift-click); empty = at most one element */
  const [multi, setMulti] = useState<string[]>([])
  const [code, setCode] = useState<{ id: string; html: string | null } | null>(null)
  const [vars, setVars] = useState<{ name: string; value: string }[] | null>(null)
  const [state, setState] = useState<'saved' | 'dirty' | 'saving' | 'conflict'>('saved')
  const [composer, setComposer] = useState<{ x: number; y: number; sx: number; sy: number; anchor: string | null; target: string | null } | null>(null)
  const [card, setCard] = useState<{ id: string; sx: number; sy: number } | null>(null)
  /** After closing a comment field, keep focus in the editor (otherwise Esc would close the whole page) */
  const rootEl = useRef<HTMLDivElement>(null)
  const refocus = () => requestAnimationFrame(() => rootEl.current?.focus())
  const base = useRef(view.version)
  const own = useRef(new Set<number>())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nonce = useRef<string | null>(null)
  const stateRef = useRef(state)
  stateRef.current = state
  /** Text is being typed in the board (not yet applied): don't reload meanwhile, otherwise the input would be lost */
  const editingText = useRef(false)
  /** Selection that is restored after the next reload */
  const restoreSel = useRef<SavedSelection | null>(null)
  /** Layer list last reported by the board (immediately, not only after the next render) */
  const treeRef = useRef<TreeNode[]>([])
  const selRef = useRef<string | null>(null)
  selRef.current = sel?.id ?? null
  const multiNow = useRef<string[]>([])
  multiNow.current = multi
  /** Reload the board (foreign or merged state); the selection comes back afterwards if it still exists */
  const reload = () => {
    restoreSel.current = captureSelection(treeRef.current, selRef.current, multiNow.current)
    setSession((s) => s + 1)
  }
  const versionRef = useRef(view.version)
  versionRef.current = view.version

  // Fixed source per session: our own saves don't reload the board (selection and undo stay)
  const src = useMemo(
    () =>
      readOnly
        ? `leitstand-artifact://${artifactId}/@v${view.version}/boards/${board.id}.html`
        : `leitstand-artifact://${artifactId}/boards/${board.id}.html?ls-edit=1&s=${Date.now().toString(36)}`,
    [artifactId, board.id, session, readOnly, readOnly ? view.version : 0]
  )
  useEffect(() => {
    base.current = view.version
    setSel(null)
    setMulti([])
    setTree([])
    treeRef.current = []
    editingText.current = false
    elRect.current = null
    setTyping(false)
    setCaret(null)
    setState('saved')
  }, [board.id, session])
  // Different board: a remembered selection belongs to the previous one
  useEffect(() => {
    restoreSel.current = null
  }, [board.id])

  // Foreign version (sync, harness): reload if there is no pending change of our own. With a pending change the state stays
  // in the editor; on save, main merges both versions (baseVersion) and the editor reloads afterwards
  useEffect(() => {
    if (readOnly || view.version === base.current || own.current.has(view.version)) return
    if (stateRef.current === 'saved' && !editingText.current) reload()
  }, [view.version])
  /** Text the content in the editor is based on, while a merged state has not been reloaded yet */
  const baseHtml = useRef<string | null>(null)
  useEffect(() => {
    baseHtml.current = null
  }, [board.id, session])
  const htmlChange = (html: string): DesignChange => ({
    setHtml: [{ id: board.id, html, ...(baseHtml.current !== null ? { baseHtml: baseHtml.current } : {}) }],
    baseVersion: base.current,
    amend: true
  })
  /** Saved: was merged with a concurrent change, bring the shared state into the board */
  const afterMerge = (v: DesignView, sent: string) => {
    if (!v.merge?.rebased.includes(board.id)) {
      baseHtml.current = null
      return
    }
    // Work continued in the meantime (also: text is being typed): don't reload (that would lose the input), on the
    // next save start from what was sent
    if (stateRef.current === 'dirty' || editingText.current) baseHtml.current = sent
    else reload()
  }

  const startRef = useRef(startAt ?? null)
  const send = (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ __ls: 1, ...m }, '*')

  // Save in progress: the save on teardown queues behind it so it builds on the new state
  const inflight = useRef<Promise<unknown> | null>(null)
  const save = (html: string) => {
    const p = saveInner(html)
    inflight.current = p
    void p.finally(() => inflight.current === p && (inflight.current = null))
    return p
  }
  const saveInner = async (html: string) => {
    setState('saving')
    try {
      const v = await invoke('hub.design.change', artifactId, htmlChange(html), t('Board “{name}” edited', { name: board.name }))
      own.current.add(v.version)
      base.current = v.version
      afterMerge(v, html)
      setState((s) => (s === 'saving' ? 'saved' : s))
      onSaved(v)
      if (nonce.current === null) afterSave.current?.() // only if no newer request is still in flight
    } catch (e) {
      const msg = friendlyError(e)
      // Safeguard: changeDesign now merges outdated states; "changed in the meantime" only comes from
      // an older main process or an unexpected error while merging
      if (/inzwischen geändert|changed in the meantime/.test(msg)) setState('conflict')
      else {
        setState('dirty')
        toast.error(msg)
      }
      afterSave.current?.()
    }
  }
  const lastSave = useRef(0)
  const flush = () => {
    lastSave.current = Date.now()
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    nonce.current = Math.random().toString(36).slice(2)
    send({ cmd: 'serialize', nonce: nonce.current })
  }
  // Last known state: if the editor is torn down without leave() (view switched, window closed), it still goes out this way
  const lastHtml = useRef<string | null>(null)
  const saveNow = useRef<() => void>(() => undefined)
  saveNow.current = () => {
    if (readOnly || stateRef.current !== 'dirty' || !lastHtml.current) return
    const html = lastHtml.current
    lastHtml.current = null
    stateRef.current = 'saving'
    const run = () => invoke('hub.design.change', artifactId, htmlChange(html), t('Board “{name}” edited', { name: board.name }))
    void (inflight.current ?? Promise.resolve())
      .catch(() => undefined)
      .then(run)
      .then((v) => {
        // If the page stays after all (beforeunload cancelled), the version counts as our own – no false conflict
        own.current.add(v.version)
        base.current = v.version
        stateRef.current = 'saved'
      })
      .catch((e) => toast.error(t('Last change to “{name}” not saved: {error}', { name: board.name, error: friendlyError(e) })))
  }
  useEffect(() => {
    const onUnload = () => saveNow.current()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      saveNow.current()
    }
  }, [])
  // Leaving: first fetch and save pending changes, then continue (wait at most 3 s)
  const afterSave = useRef<(() => void) | null>(null)
  // If a leave is already running (e.g. several clicks next to the board), only the most recently requested target counts
  const leaving = useRef<(() => void) | null>(null)
  const leave = (then: () => void) => {
    if (leaving.current) {
      leaving.current = then
      return
    }
    if (stateRef.current === 'conflict') toast.error(t('Last changes not saved because of a conflict'))
    // Words typed a moment ago may not have been reported yet
    if (readOnly || stateRef.current === 'conflict' || (stateRef.current !== 'dirty' && stateRef.current !== 'saving' && !editingText.current)) return then()
    leaving.current = then
    let done = false
    const go = () => {
      if (done) return
      done = true
      afterSave.current = null
      const next = leaving.current
      leaving.current = null
      next?.()
    }
    afterSave.current = go
    if (stateRef.current === 'dirty' || editingText.current) flush()
    setTimeout(() => {
      if (!done) toast.error(t('The last change to the board couldn’t be saved in time'))
      go()
    }, 3000)
  }
  useEffect(() => {
    guard.current = leave
    return () => {
      if (guard.current === leave) guard.current = null
    }
  })

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return
      const d = cleanMsg(e.data)
      if (!d) return
      switch (d.type) {
        case 'tree':
          treeRef.current = Array.isArray(d.nodes) ? d.nodes : []
          setTree(treeRef.current)
          break
        case 'editing':
          editingText.current = d.on
          setTyping(d.on)
          // Typing ended without a change: load a foreign version that arrived in the meantime now
          if (!d.on && !readOnly && stateRef.current === 'saved' && versionRef.current !== base.current && !own.current.has(versionRef.current)) reload()
          break
        case 'select':
          setSel(d.info)
          break
        case 'rect':
          elRect.current = d.rect
          break
        case 'caret':
          setCaret(d.state)
          break
        case 'scroll':
          if (page) page.current = d.y
          break
        case 'scripted':
          if (!readOnly)
            toast.withAction(t('A script of the page sets this text, so it can’t be typed over here.'), t('Change in chat'), () =>
              onAskChatRef.current({ id: d.id, label: d.text ? `“${d.text.slice(0, 60)}”` : d.id, html: d.html })
            )
          break
        case 'multi':
          setMulti(d.ids)
          break
        case 'history':
          setHist({ canUndo: !!d.canUndo, canRedo: !!d.canRedo })
          break
        case 'tool':
          setTool(d.tool)
          break
        case 'changed': {
          if (readOnly || stateRef.current === 'conflict') break
          lastHtml.current = d.html
          setState('dirty')
          if (timer.current) clearTimeout(timer.current)
          // 1 s after the last change, but at most every 2 s (even with continuous fire from the board)
          const wait = Math.max(1000, lastSave.current + 2000 - Date.now())
          timer.current = setTimeout(flush, Math.min(wait, 2000))
          break
        }
        case 'html':
          if (d.nonce !== nonce.current || typeof d.html !== 'string') break
          nonce.current = null
          void save(d.html)
          break
        case 'key':
          onKey(d.key)
          break
        case 'code':
          setCode({ id: d.id, html: d.html })
          if (askFor.current && askFor.current.id === d.id) {
            const el = askFor.current
            askFor.current = null
            onAskChatRef.current({ id: el.id === MULTI_ID ? multiRef.current.join(', ') : el.id, label: el.label, html: d.html })
          }
          break
        case 'vars':
          setVars(Array.isArray(d.vars) ? d.vars : [])
          break
        case 'error':
          toast.error(String(d.message))
          break
        case 'ready':
          // Freshly loaded (the layer list came right before): restore the remembered selection, as far as it still exists
          if (restoreSel.current) {
            const ids = resolveSelection(treeRef.current, restoreSel.current)
            restoreSel.current = null
            if (ids.length) send({ cmd: 'selectMany', ids })
          }
          if (panelRef.current === 'vars') send({ cmd: 'getVars' })
          if (page) {
            send({ cmd: 'direct', on: true })
            if (page.current) send({ cmd: 'scrollTo', y: page.current })
          }
          if (startRef.current) {
            frame.current?.focus() // without focus in the frame there is no caret
            send({ cmd: 'selectAt', x: startRef.current.x, y: startRef.current.y })
            startRef.current = null
          }
          sendPins()
          break
        case 'pin': {
          if (readOnly) break
          const s = toScreen(d.cx, d.cy)
          setCard(null)
          setComposer({ x: Math.round(d.x), y: Math.round(d.y), sx: s.x, sy: s.y, anchor: d.anchor, target: d.target })
          break
        }
        case 'pinClick': {
          const s = toScreen(d.cx, d.cy)
          setComposer(null)
          setCard((c) => (c?.id === d.id ? null : { id: d.id, sx: s.x, sy: s.y }))
          refocus()
          break
        }
      }
    }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  })

  /** Position in the iframe (window coordinates of the board) → screen */
  const toScreen = (cx: number, cy: number) => {
    const r = frame.current?.getBoundingClientRect()
    const k = r && board.width && !page ? r.width / board.width : 1
    return { x: (r?.left ?? 0) + cx * k, y: (r?.top ?? 0) + cy * k }
  }
  const pins = comments
    .filter((c) => c.pin?.board === board.id && (showResolved || !c.resolvedAt))
    .map((c) => ({ id: c.id, n: numbers.get(c.id) ?? 0, x: c.pin!.x, y: c.pin!.y, done: !!c.resolvedAt, active: card?.id === c.id }))
  if (composer) pins.push({ id: 'neu', n: numbers.size + 1, x: composer.x, y: composer.y, done: false, active: true })
  const pinKey = JSON.stringify(pins)
  const sendPins = () => send({ cmd: 'pins', pins })
  useEffect(sendPins, [pinKey])

  // "Discuss in chat": first get the element's source, then hand it over
  const askFor = useRef<{ id: string; label: string } | null>(null)
  const onAskChatRef = useRef(onAskChat)
  onAskChatRef.current = onAskChat
  const multiRef = useRef(multi)
  multiRef.current = multi
  const askChat = () => {
    if (multi.length > 1) {
      askFor.current = { id: MULTI_ID, label: t('{count} elements', { count: multi.length }) }
      return send({ cmd: 'codeMany', ids: multi })
    }
    if (!sel) return
    askFor.current = { id: sel.id, label: sel.label }
    send({ cmd: 'getCode', id: sel.id })
  }

  const panelNow = slots ? (panelTab ?? 'props') : panel
  const panelRef = useRef(panelNow)
  panelRef.current = panelNow
  useEffect(() => {
    if (panelNow === 'code' && sel) send({ cmd: 'getCode', id: sel.id })
    if (panelNow === 'vars') send({ cmd: 'getVars' })
  }, [panelNow, sel?.id])

  const pickTool = (t: Tool) => {
    setTool(t)
    send({ cmd: 'tool', tool: t })
  }
  const onKey = (key: string) => {
    if (key === 'Escape') {
      if (card || composer) {
        setCard(null)
        setComposer(null)
        return refocus()
      }
      return leave(onBack)
    }
    const k = key.toLowerCase()
    if (k === 'v') pickTool('select')
    else if (k === 't' && !readOnly) pickTool('text')
    else if (k === 'r' && !readOnly) pickTool('box')
    else if (k === 'c' && !readOnly) pickTool('comment')
  }

  // Fit the board to the available width
  const stage = useRef<HTMLDivElement>(null)
  const [stageW, setStageW] = useState(0)
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => setStageW(el.clientWidth))
    ro.observe(el)
    setStageW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  // Narrow (content panel next to the chat): the board gets the room, layers and properties only on request
  const [rootW, setRootW] = useState(0)
  useEffect(() => {
    const el = rootEl.current
    if (!el || page || slots) return
    const ro = new ResizeObserver(() => setRootW(el.clientWidth))
    ro.observe(el)
    setRootW(el.clientWidth)
    return () => ro.disconnect()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const narrow = rootW > 0 && rootW < 900
  const scale = zoom === 'fit' ? Math.min(1, Math.max(0.1, (stageW - 48) / board.width)) : zoom

  const tbtn = (active: boolean) =>
    `flex h-7 w-7 items-center justify-center rounded-md disabled:opacity-40 ${active ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink'}`
  const status = { saved: t('Saved'), dirty: t('Unsaved'), saving: t('Saving …'), conflict: t('Conflict') }[state]

  const onRootKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input,textarea,select,[role=listbox],[contenteditable=true]')) return
    if (e.key === 'Escape') {
      e.preventDefault() // back to the canvas instead of closing the page (open comment fields first)
      e.stopPropagation()
      onKey('Escape')
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      send({ cmd: e.shiftKey ? 'redo' : 'undo' })
    } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !slots) onKey(e.key)
  }

  const tools = !readOnly && (
    <>
      <button type="button" aria-label={t('Select')} aria-pressed={tool === 'select'} data-tip={t('Select (V)')} className={tbtn(tool === 'select')} onClick={() => pickTool('select')}>
        <MousePointer2 size={14} />
      </button>
      <button type="button" aria-label={t('Insert text')} aria-pressed={tool === 'text'} data-tip={t('Text (T), into the clicked element')} className={tbtn(tool === 'text')} onClick={() => pickTool('text')}>
        <Type size={14} />
      </button>
      <button type="button" aria-label={t('Insert rectangle')} aria-pressed={tool === 'box'} data-tip={t('Rectangle (R), into the clicked element')} className={tbtn(tool === 'box')} onClick={() => pickTool('box')}>
        <Square size={14} />
      </button>
      <MenuButton
        label={t('More shapes')}
        width={200}
        className={tbtn(false)}
        items={SHAPES.map((x) => ({ id: x.kind, label: t(x.label), onSelect: () => send({ cmd: 'insert', kind: x.kind, id: sel && !sel.generated ? sel.id : undefined }) }))}
      >
        <Shapes size={14} />
      </MenuButton>
      <button type="button" aria-label={t('Comment', undefined, 'noun')} aria-pressed={tool === 'comment'} data-tip={t('Comment (C), on the clicked element')} className={tbtn(tool === 'comment')} onClick={() => pickTool('comment')}>
        <MessageSquarePlus size={14} />
      </button>
      <div className="mx-1 h-4 w-px bg-line-soft" />
      <button type="button" aria-label={t('Undo')} data-tip={t('Undo (⌘Z)')} disabled={!hist.canUndo} className={tbtn(false)} onClick={() => send({ cmd: 'undo' })}>
        <Undo2 size={14} />
      </button>
      <button type="button" aria-label={t('Redo')} data-tip={t('Redo (⇧⌘Z)')} disabled={!hist.canRedo} className={tbtn(false)} onClick={() => send({ cmd: 'redo' })}>
        <Redo2 size={14} />
      </button>
    </>
  )
  const statusEl = <span className={`text-[12px] ${state === 'conflict' ? 'text-danger' : 'text-faint'}`}>{readOnly ? t('v{version}, view only', { version: view.version }) : status}</span>
  const conflictBar = state === 'conflict' && (
    <div className="flex flex-none items-center gap-3 border-b border-line-soft bg-danger-bg px-3 py-2 text-[12.5px] text-danger">
      <span className="flex-1">{t('The board was changed differently in the meantime (e.g. by a harness). Your last changes are not saved.')}</span>
      <Button size="sm" onClick={() => setSession((s) => s + 1)}>
        {t('Reload')}
      </Button>
    </div>
  )
  /** Sandboxed: own scheme, without allow-same-origin; the editor talks only via postMessage */
  const iframe = (w: number, h: number, k: number) => (
    <iframe ref={frame} key={src} title={board.name} src={src} sandbox="allow-scripts" className="origin-top-left border-0 bg-white" style={{ width: w, height: h, transform: k === 1 ? undefined : `scale(${k})` }} />
  )
  /** Pictures are part of the HTML: one too many would make every further save fail, so check first */
  const replaceImage = async (id: string, value: string) => {
    const now = lastHtml.current ?? (await invoke('hub.design.boardHtml', artifactId, board.id).catch(() => ''))
    if (now.length + value.length > 1_900_000) return void toast.error(t('No room left for this image: a page may have at most 2 MB in total.'))
    send({ cmd: 'src', id, value })
  }
  const frameScale = () => {
    const r = frame.current?.getBoundingClientRect()
    return r && board.width && !page ? r.width / board.width : 1
  }
  const overlays = (
    <>
      {!readOnly && tool === 'select' && !composer && !card && multi.length < 2 && sel && !sel.isBody && !sel.generated && (
        <FormatBar
          info={sel}
          typing={typing}
          caret={caret}
          frame={frame}
          rect={elRect}
          scale={frameScale}
          color={cssColorToHex(sel.styles.color ?? '')}
          swatches={SWATCHES}
          onStyle={(styles) => send({ cmd: 'style', id: sel.id, styles })}
          onFormat={(what, value) => send({ cmd: 'format', what, value })}
          onHref={(value) => send({ cmd: 'href', id: sel.id, value })}
          onSrc={(value) => void replaceImage(sel.id, value)}
          onAction={(cmd) => send({ cmd, id: sel.id })}
          onAskChat={askChat}
        />
      )}
      {composer && (
        <CommentComposer
          x={composer.sx}
          y={composer.sy}
          target={composer.target ? `${board.name} · ${composer.target}` : board.name}
          sendTo={sendTo}
          onSend={(text, draft) => onComment(composer.x, composer.y, text, composer.anchor, composer.target, draft)}
          onClose={() => {
            setComposer(null)
            refocus()
          }}
        />
      )}
      {card && comments.find((c) => c.id === card.id) && (
        <CommentCard x={card.sx} y={card.sy} n={numbers.get(card.id) ?? 0} comment={comments.find((c) => c.id === card.id)!} thread={comments.filter((c) => c.parentId === card.id)} boardName={board.name} onChanged={onCommentsChanged} onClose={() => { setCard(null); refocus() }} />
      )}
    </>
  )
  const layers = <Layers tree={tree} selected={sel?.id ?? null} hover={hover} readOnly={readOnly} onHover={(id) => { setHover(id); send({ cmd: 'hover', id }) }} onSelect={(id) => send({ cmd: 'select', id })} />
  const elementChosen = multi.length > 1 || (!!sel && !sel.isBody && !sel.generated)
  const panelBody = (
    <>
      {panelNow === 'props' && !readOnly && elementChosen && (
        <AlignRow
          count={multi.length > 1 ? multi.length : 1}
          onAlign={(how) => send({ cmd: 'align', how, ids: multi.length > 1 ? multi : [sel!.id] })}
          onDelete={multi.length > 1 ? () => send({ cmd: 'deleteMany', ids: multi }) : undefined}
        />
      )}
      {panelNow === 'props' && slots && !elementChosen && boardProps}
      {panelNow === 'props' && multi.length <= 1 && (!slots || elementChosen) && (
        <Properties
          key={sel?.id ?? ''}
          info={sel}
          onStyle={(styles) => sel && send({ cmd: 'style', id: sel.id, styles })}
          onText={(value) => sel && send({ cmd: 'text', id: sel.id, value })}
          onSrc={(value) => sel && send({ cmd: 'src', id: sel.id, value })}
          onHref={(value) => sel && send({ cmd: 'href', id: sel.id, value })}
          boards={(allBoards ?? []).filter((b) => b.id !== board.id)}
          prototype={!!board.interactive}
          onAction={(cmd, extra) => sel && send({ cmd, id: sel.id, ...extra })}
        />
      )}
      {panelNow === 'code' && (
        <CodePanel
          key={`${sel?.id ?? ''}:${code?.html ?? ''}`}
          info={sel}
          code={code && sel && code.id === sel.id ? code.html : undefined}
          onApply={(html) => sel && send({ cmd: 'setCode', id: sel.id, html })}
        />
      )}
      {panelNow === 'vars' && <VarsPanel vars={vars} onSet={(name, value) => send({ cmd: 'setVar', name, value })} />}
      {sel && !sel.isBody && (
        <div className="mt-auto flex-none border-t border-line-soft p-2">
          <Button size="sm" className="w-full justify-center" onClick={askChat} title={t('Attaches the element with its HTML to the chat')}>
            <MessagesSquare size={14} /> {t('Discuss in chat')}
          </Button>
        </div>
      )}
    </>
  )

  // Editing layer on the canvas: the same parts, distributed over toolbar, board, layers and sidebar
  if (slots)
    return (
      <>
        {createPortal(
          <div className="flex items-center gap-1" onKeyDown={onRootKey}>
            <span className="max-w-[160px] truncate px-1 text-[12.5px] font-medium text-ink" title={board.name}>
              {board.name}
            </span>
            {tools}
            <span className="ml-1">{statusEl}</span>
            <Button size="sm" variant="ghost" onClick={() => leave(onBack)} title={t('Stop editing (Esc)')}>
              {t('Done', undefined, 'finish')}
            </Button>
            {overlays}
          </div>,
          slots.toolbar
        )}
        {createPortal(
          <div ref={rootEl} tabIndex={-1} className="relative h-full w-full outline-none" onKeyDown={onRootKey}>
            {iframe(board.width, board.height, 1)}
            {conflictBar && <div className="absolute inset-x-0 top-0">{conflictBar}</div>}
          </div>,
          slots.stage
        )}
        {createPortal(<div onKeyDown={onRootKey}>{layers}</div>, slots.layers)}
        {createPortal(<div className="flex min-h-0 flex-1 flex-col" onKeyDown={onRootKey}>{panelBody}</div>, slots.panel)}
      </>
    )

  const panelToggle = (
    <button type="button" aria-label={t('Properties')} aria-pressed={showPanel} data-tip={t('Properties')} className={tbtn(showPanel)} onClick={() => setShowPanel((v) => !v)}>
      <SlidersHorizontal size={14} />
    </button>
  )

  // Page view: nothing moves, only a slim bar on top; properties open on the right on request
  if (page)
    return (
      <div ref={rootEl} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 outline-none" onKeyDown={onRootKey}>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="@container flex h-10 flex-none items-center gap-1 border-b border-line-soft px-2">
            {tools}
            <span className="ml-2 min-w-0 flex-1 truncate text-[12.5px] text-muted">
              <span className="hidden @[680px]:inline">{t('Click a text and type.')}</span>
            </span>
            <span className="flex-none px-1">{statusEl}</span>
            {panelToggle}
            <Button size="sm" variant="primary" onClick={() => leave(onBack)} title={t('Stop editing (Esc)')}>
              {t('Done', undefined, 'finish')}
            </Button>
          </div>
          {conflictBar}
          <iframe ref={frame} key={src} title={board.name} src={src} sandbox="allow-scripts" className="min-h-0 w-full flex-1 border-0 bg-white" />
          {overlays}
        </div>
        {showPanel && (
          <aside className="flex w-[264px] flex-none flex-col border-l border-line-soft" aria-label={t('Properties')}>
            {panelBody}
          </aside>
        )}
      </div>
    )

  return (
    <div ref={rootEl} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 outline-none" onKeyDown={onRootKey}>
      {!narrow && <aside className="flex w-[216px] flex-none flex-col border-r border-line-soft" aria-label={t('Layers and boards')}>
        <div className="flex h-9 flex-none items-center gap-1 px-2" role="tablist">
          {(['layers', 'boards'] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`h-7 rounded-md px-2 text-[12.5px] ${tab === id ? 'bg-hover font-medium text-ink' : 'text-muted hover:text-ink'}`}
            >
              {id === 'layers' ? t('Layers') : t('Boards')}
            </button>
          ))}
        </div>
        {tab === 'boards' ? boardsPanel : layers}
      </aside>}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-9 flex-none items-center gap-1 border-b border-line-soft px-2">
          {leading}
          <button type="button" onClick={() => leave(onBack)} className="flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink">
            <ArrowLeft size={13} /> {backLabel}
          </button>
          <span className="truncate px-1 text-[13px] font-medium text-ink">{board.name}</span>
          {tools && (
            <>
              <div className="mx-1 h-4 w-px bg-line-soft" />
              {tools}
            </>
          )}
          <span className="ml-auto truncate">{statusEl}</span>
          <MenuButton
            label={t('Zoom')}
            placement="bottom-end"
            width={170}
            className="flex h-7 flex-none items-center gap-1 rounded-md px-2 text-[12.5px] whitespace-nowrap text-muted tabular-nums hover:bg-hover hover:text-ink"
            items={[
              { id: 'fit', label: t('Fit'), checked: zoom === 'fit', onSelect: () => setZoom('fit') },
              { id: '50', label: '50 %', checked: zoom === 0.5, onSelect: () => setZoom(0.5) },
              { id: '100', label: '100 %', checked: zoom === 1, onSelect: () => setZoom(1) }
            ]}
          >
            {Math.round(scale * 100)} % <ChevronDown size={12} />
          </MenuButton>
          {narrow && !readOnly && panelToggle}
          {trailing}
        </div>
        {conflictBar}
        <div ref={stage} className="min-h-0 flex-1 overflow-auto bg-raised p-6">
          <div className="mx-auto overflow-hidden rounded-md bg-white shadow-[0_1px_6px_rgba(0,0,0,0.12)]" style={{ width: board.width * scale, height: board.height * scale }}>
            {iframe(board.width, board.height, scale)}
          </div>
        </div>
        {overlays}
      </div>
      {!readOnly && (!narrow || showPanel) && (
        <aside className="flex w-[264px] flex-none flex-col border-l border-line-soft" aria-label={t('Properties')}>
          <div className="flex h-9 flex-none items-center gap-0.5 border-b border-line-soft px-1.5" role="tablist">
            {(
              [
                ['props', 'Properties'],
                ['code', 'Code'],
                ['vars', 'Tweaks']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={panel === id}
                onClick={() => setPanel(id)}
                className={`h-7 rounded-md px-2 text-[12.5px] ${panel === id ? 'bg-hover font-medium text-ink' : 'text-muted hover:text-ink'}`}
              >
                {t(label)}
              </button>
            ))}
          </div>
          {panelBody}
        </aside>
      )}
    </div>
  )
}

function Layers({
  tree,
  selected,
  hover,
  readOnly,
  onHover,
  onSelect
}: {
  tree: TreeNode[]
  selected: string | null
  hover: string | null
  readOnly: boolean
  onHover: (id: string | null) => void
  onSelect: (id: string) => void
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (selected) list.current?.querySelector(`[data-layer="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  if (readOnly) return <p className="px-3 py-2 text-[12.5px] text-muted">{t('Older versions are view only; layers are available in the current version.')}</p>
  if (!tree.length) return <p className="px-3 py-2 text-[12.5px] text-muted">{t('Loading …')}</p>
  const rows: ReactNode[] = []
  let hideBelow = Infinity
  tree.forEach((n, i) => {
    if (n.depth > hideBelow) return
    hideBelow = Infinity
    const hasKids = tree[i + 1]?.depth > n.depth
    const isClosed = closed.has(n.id)
    if (hasKids && isClosed) hideBelow = n.depth
    rows.push(
      <div
        key={n.id}
        data-layer={n.id}
        className={`flex h-7 cursor-default items-center gap-0.5 rounded-md pr-2 text-[12.5px] ${n.id === selected ? 'bg-info/15 text-ink' : n.id === hover ? 'bg-hover text-ink' : 'text-text2 hover:bg-hover'} ${n.generated ? 'italic text-faint' : ''}`}
        style={{ paddingLeft: 4 + n.depth * 12 }}
        title={n.generated ? t('Created by a script of the board, not editable') : undefined}
        onMouseEnter={() => onHover(n.id)}
        onMouseLeave={() => onHover(null)}
        onClick={() => onSelect(n.id)}
      >
        <button
          type="button"
          aria-label={isClosed ? t('Expand', undefined, 'tree') : t('Collapse')}
          className={`flex h-5 w-4 flex-none items-center justify-center text-faint ${hasKids ? '' : 'invisible'}`}
          onClick={(e) => {
            e.stopPropagation()
            setClosed((s) => {
              const next = new Set(s)
              if (next.has(n.id)) next.delete(n.id)
              else next.add(n.id)
              return next
            })
          }}
        >
          {isClosed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        </button>
        <span className="truncate">{layerName(n)}</span>
      </div>
    )
  })
  return (
    <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3" role="tree" aria-label={t('Layers')}>
      {rows}
    </div>
  )
}

// ---------- Properties ----------

const SWATCHES = ['#1f1e1d', '#55534e', '#8b8983', '#d4d2cc', '#ffffff', '#c96a4a', '#d8a24a', '#4f9d69', '#3f7fd8', '#7e5ad8', '#d65a7a', '#f4f3ef']

function Properties({
  info,
  boards,
  prototype,
  onStyle,
  onText,
  onSrc,
  onHref,
  onAction
}: {
  info: Info | null
  /** Other boards of the design: target for links (when playing, the prototype jumps there) */
  boards: { id: string; name: string }[]
  /** Board is "Prototype": only then do links jump when playing */
  prototype: boolean
  onStyle: (s: Record<string, string>) => void
  onText: (v: string) => void
  onSrc: (v: string) => void
  onHref: (v: string) => void
  onAction: (cmd: 'duplicate' | 'delete' | 'order', extra?: Record<string, unknown>) => void
}) {
  const textTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const appliedText = useRef(info?.text ?? null)
  // Typed right in the board: the field shows it, unless it is being typed in here
  const textField = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = textField.current
    if (!el || info?.text == null || document.activeElement === el) return
    el.value = info.text
    appliedText.current = info.text
  }, [info?.text])
  const applyText = (v: string) => {
    if (textTimer.current) clearTimeout(textTimer.current)
    textTimer.current = null
    if (v === appliedText.current) return
    appliedText.current = v
    onText(v)
  }
  const s = info?.styles ?? {}
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {!info ? (
        <p className="px-4 py-3 text-[12.5px] leading-relaxed text-muted">
          {t('Click an element in the board or choose one in the layers on the left. Double-click (or a second click) edits text directly, Delete removes, Esc selects the surrounding element.')}
        </p>
      ) : (
        <>
          <div className="flex h-9 flex-none items-center gap-2 border-b border-line-soft px-3">
            <span className="truncate text-[13px] font-medium text-ink">{tagName(info.tag)}</span>
            <span className="rounded bg-hover px-1.5 text-[11px] text-muted">{info.tag}</span>
          </div>
          {info.generated ? (
            <p className="px-4 py-3 text-[12.5px] text-muted">{t('A script of the board creates this element when loading. You can change it through the harness (comment or chat).')}</p>
          ) : (
            <div className="flex flex-col gap-4 px-3 py-3">
              {info.text !== null && (
                <Section title={t('Text')}>
                  <textarea
                    ref={textField}
                    aria-label={t('Text')}
                    defaultValue={info.text}
                    rows={3}
                    onChange={(e) => {
                      // apply shortly after typing, not only when leaving the field – otherwise something gets lost when clicking away
                      const v = e.currentTarget.value
                      if (textTimer.current) clearTimeout(textTimer.current)
                      textTimer.current = setTimeout(() => applyText(v), 400)
                    }}
                    onBlur={(e) => applyText(e.currentTarget.value)}
                    className="w-full resize-y rounded-md border border-line2 bg-surface px-2 py-1.5 text-[12.5px] text-ink outline-none focus:border-line3"
                  />
                </Section>
              )}
              {info.href !== null && (
                <Section title={t('Link')}>
                  <Select
                    label={t('Target')}
                    size="sm"
                    value={boardOfHref(info.href, boards) ?? (info.href ? '*url' : '')}
                    onChange={(v) => v !== '*url' && onHref(v ? `${v}.html` : '')}
                    options={[
                      { value: '', label: t('No target') },
                      ...boards.map((b) => ({ value: b.id, label: t('Board “{name}”', { name: b.name }) })),
                      ...(info.href && !boardOfHref(info.href, boards) ? [{ value: '*url', label: t('Address (below)') }] : [])
                    ]}
                  />
                  <TextProp label={t('Address')} value={info.href} onCommit={onHref} hint={t('Board file (e.g. checkout.html) or https://…')} />
                  {!prototype && boardOfHref(info.href, boards) && (
                    <p className="m-0 text-[11.5px] leading-snug text-muted">{t('When playing, the link only jumps if this board is a prototype: switch “Prototype (clickable)” in the board’s properties (board without a selected element).')}</p>
                  )}
                </Section>
              )}
              {info.src !== null && (
                <Section title={t('Image')}>
                  <TextProp label={t('Address')} value={info.src} onCommit={onSrc} />
                </Section>
              )}
              {!info.isBody && (
                <Section title={t('Font')}>
                  <div className="grid grid-cols-2 gap-2">
                    <NumProp label={t('Size')} unit="px" value={px(s.fontSize)} onCommit={(v) => onStyle({ fontSize: v ? `${v}px` : '' })} />
                    <Select
                      label={t('Weight')}
                      size="sm"
                      value={String(Math.round(Number(s.fontWeight) / 100) * 100 || 400)}
                      onChange={(v) => onStyle({ fontWeight: v })}
                      options={['300', '400', '500', '600', '700', '800'].map((w) => ({ value: w, label: t({ '300': 'Light', '400': 'Regular', '500': 'Medium', '600': 'Semibold', '700': 'Bold', '800': 'Extra bold' }[w]!) }))}
                    />
                  </div>
                  <Segmented
                    label={t('Alignment')}
                    value={s.textAlign === 'start' ? 'left' : s.textAlign === 'end' ? 'right' : s.textAlign}
                    onChange={(v) => onStyle({ textAlign: v })}
                    options={[
                      { value: 'left', label: t('Left'), icon: <AlignLeft size={13} /> },
                      { value: 'center', label: t('Center'), icon: <AlignCenter size={13} /> },
                      { value: 'right', label: t('Right'), icon: <AlignRight size={13} /> },
                      { value: 'justify', label: t('Justify'), icon: <AlignJustify size={13} /> }
                    ]}
                  />
                  <ColorProp label={t('Color')} value={cssColorToHex(s.color)} onCommit={(v) => onStyle({ color: v })} />
                </Section>
              )}
              {!info.isBody && !info.text && (
                <Section title={t('Layout')}>
                  <Segmented
                    label={t('Arrangement')}
                    value={s.display === 'flex' || s.display === 'inline-flex' ? (s.flexDirection?.startsWith('column') ? 'column' : 'row') : s.display === 'grid' ? 'grid' : 'block'}
                    onChange={(v) => onStyle(v === 'block' ? { display: 'block', flexDirection: '' } : v === 'grid' ? { display: 'grid', flexDirection: '' } : { display: 'flex', flexDirection: v })}
                    options={[
                      { value: 'block', label: t('Stacked (block)'), icon: <Square size={13} /> },
                      { value: 'column', label: t('Column'), icon: <Rows3 size={13} /> },
                      { value: 'row', label: t('Row'), icon: <Columns3 size={13} /> },
                      { value: 'grid', label: t('Grid'), icon: <LayoutGrid size={13} /> }
                    ]}
                  />
                  {(s.display === 'flex' || s.display === 'inline-flex' || s.display === 'grid') && (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <Select
                          label={t('Distribute')}
                          size="sm"
                          value={s.justifyContent === 'normal' ? 'flex-start' : s.justifyContent}
                          onChange={(v) => onStyle({ justifyContent: v })}
                          options={JUSTIFY.map((o) => ({ ...o, label: t(o.label) }))}
                        />
                        <Select
                          label={t('Align')}
                          size="sm"
                          value={s.alignItems === 'normal' ? 'stretch' : s.alignItems}
                          onChange={(v) => onStyle({ alignItems: v })}
                          options={ALIGN_ITEMS.map((o) => ({ ...o, label: t(o.label) }))}
                        />
                      </div>
                      <NumProp label={t('Gap')} unit="px" value={px(s.gap)} onCommit={(v) => onStyle({ gap: v ? `${v}px` : '' })} />
                    </>
                  )}
                </Section>
              )}
              <Section title={t('Appearance')}>
                <ColorProp label={t('Background')} value={cssColorToHex(s.backgroundColor)} onCommit={(v) => onStyle({ backgroundColor: v })} allowEmpty />
                {!info.isBody && (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <NumProp label={t('Radius')} unit="px" value={px(s.borderRadius)} onCommit={(v) => onStyle({ borderRadius: v ? `${v}px` : '' })} />
                      <NumProp label={t('Opacity')} unit="%" value={String(Math.round(Number(s.opacity ?? 1) * 100))} max={100} onCommit={(v) => onStyle({ opacity: v === '' || v === '100' ? '' : String(Number(v) / 100) })} />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <NumProp
                        label={t('Border')}
                        unit="px"
                        value={s.borderStyle && s.borderStyle !== 'none' ? px(s.borderWidth) : '0'}
                        onCommit={(v) => onStyle(v && v !== '0' ? { borderWidth: `${v}px`, borderStyle: 'solid' } : { borderWidth: '', borderStyle: '' })}
                      />
                      <ColorProp label={t('Border color')} value={cssColorToHex(s.borderColor)} onCommit={(v) => onStyle({ borderColor: v })} allowEmpty />
                    </div>
                  </>
                )}
              </Section>
              {!info.isBody && (
                <Section title={t('Size and spacing')}>
                  <div className="grid grid-cols-2 gap-2">
                    <TextProp label={t('Width')} value={s.width} onCommit={(v) => onStyle({ width: v })} hint={t('e.g. 320px, 100%, auto')} />
                    <TextProp label={t('Height')} value={s.height} onCommit={(v) => onStyle({ height: v })} hint={t('e.g. 48px, auto')} />
                  </div>
                  <TextProp label={t('Padding')} value={s.padding} onCommit={(v) => onStyle({ padding: v })} hint={t('e.g. 16px or 8px 16px')} />
                  <TextProp label={t('Margin')} value={s.margin} onCommit={(v) => onStyle({ margin: v })} hint={t('e.g. 0 auto')} />
                </Section>
              )}
              {!info.isBody && (
                <div className="flex flex-wrap gap-1 border-t border-line-soft pt-3">
                  <IconButton label={t('Move forward (earlier in the flow)')} onClick={() => onAction('order', { dir: -1 })}>
                    <ArrowUp size={14} />
                  </IconButton>
                  <IconButton label={t('Move back (later in the flow)')} onClick={() => onAction('order', { dir: 1 })}>
                    <ArrowDown size={14} />
                  </IconButton>
                  <IconButton label={t('Duplicate (⌘D)')} onClick={() => onAction('duplicate')}>
                    <Copy size={14} />
                  </IconButton>
                  <IconButton label={t('Delete (Del)')} className="ml-auto hover:text-danger" onClick={() => onAction('delete')}>
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

const JUSTIFY = [
  { value: 'flex-start', label: 'At the start' },
  { value: 'center', label: 'Centered' },
  { value: 'flex-end', label: 'At the end' },
  { value: 'space-between', label: 'Spread out' }
]
const ALIGN_ITEMS = [
  { value: 'stretch', label: 'Stretched' },
  { value: 'flex-start', label: 'Top/left' },
  { value: 'center', label: 'Centered' },
  { value: 'flex-end', label: 'Bottom/right' }
]
/** Link to a board of this design → board ID; the same forms as when playing (kasse.html, ./kasse.html, boards/kasse.html, #board-kasse) */
function boardOfHref(href: string, boards: { id: string }[]): string | null {
  const h = href.trim()
  const m = /^#board-([a-z0-9][a-z0-9-]*)$/.exec(h) ?? /^(?:\.{0,2}\/)*(?:boards\/)?([a-z0-9][a-z0-9-]*)\.html(?:[#?].*)?$/.exec(h)
  return m && boards.some((b) => b.id === m[1]) ? m[1] : null
}

function CodePanel({ info, code, onApply }: { info: Info | null; code: string | null | undefined; onApply: (html: string) => void }) {
  const [v, setV] = useState(code ?? '')
  if (!info) return <p className="px-4 py-3 text-[12.5px] text-muted">{t('Choose an element to see its HTML from the board’s source.')}</p>
  if (code === undefined) return <p className="px-4 py-3 text-[12.5px] text-muted">{t('Loading …')}</p>
  if (code === null) return <p className="px-4 py-3 text-[12.5px] text-muted">{t('A script creates this element when loading; it isn’t in the source.')}</p>
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <p className="text-[11.5px] text-muted">{info.isBody ? t('Content of the whole page (body).') : t('Exactly one element; please keep the IDs (data-ls-id).')}</p>
      <textarea
        aria-label={t('HTML of the element')}
        spellCheck={false}
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            onApply(v)
          }
        }}
        className="min-h-[220px] flex-1 resize-none rounded-md border border-line2 bg-surface p-2 font-mono text-[11.5px] leading-relaxed text-ink outline-none focus:border-line3"
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={v === code} onClick={() => setV(code)}>
          {t('Reset')}
        </Button>
        <Button size="sm" variant="primary" disabled={v === code || !v.trim()} onClick={() => onApply(v)}>
          {t('Apply')}
        </Button>
      </div>
    </div>
  )
}

const isColor = (v: string) => /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i.test(v.trim())

function VarsPanel({ vars, onSet }: { vars: { name: string; value: string }[] | null; onSet: (name: string, value: string) => void }) {
  if (!vars) return <p className="px-4 py-3 text-[12.5px] text-muted">{t('Loading …')}</p>
  if (!vars.length)
    return (
      <p className="px-4 py-3 text-[12.5px] leading-relaxed text-muted">
        {t('This board has no CSS variables. Ask the harness to define colors, font sizes and spacing as variables in :root; then you can adjust them here for the whole board.')}
      </p>
    )
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <p className="text-[11.5px] text-muted">{t('Variables from :root; a change affects the whole board.')}</p>
      {vars.map((x) =>
        isColor(x.value) ? (
          <ColorProp key={x.name} label={x.name} value={cssColorToHex(x.value) || x.value} onCommit={(v) => onSet(x.name, v)} />
        ) : (
          <TextProp key={x.name} label={x.name} value={x.value} onCommit={(v) => onSet(x.name, v)} />
        )
      )}
    </div>
  )
}

/** Align within the parent element; with multi-selection for all (one undo step) */
function AlignRow({ count, onAlign, onDelete }: { count: number; onAlign: (how: 'left' | 'center' | 'right' | 'stretch') => void; onDelete?: () => void }) {
  const opts = [
    { how: 'left', label: t('Align left'), icon: <AlignHorizontalJustifyStart size={14} /> },
    { how: 'center', label: t('Align center'), icon: <AlignHorizontalJustifyCenter size={14} /> },
    { how: 'right', label: t('Align right'), icon: <AlignHorizontalJustifyEnd size={14} /> },
    { how: 'stretch', label: t('Full width'), icon: <StretchHorizontal size={14} /> }
  ] as const
  return (
    <div className="flex flex-none flex-col gap-2 border-b border-line-soft px-3 py-3">
      {count > 1 && <div className="text-[13px] font-medium text-ink">{t('{count} elements selected', { count })}</div>}
      <div className="flex items-center gap-1">
        <span className="mr-auto text-[11px] font-medium tracking-wide text-faint uppercase">{t('Align')}</span>
        {opts.map((o) => (
          <IconButton key={o.how} label={o.label} className="h-7 w-7 text-muted" onClick={() => onAlign(o.how)}>
            {o.icon}
          </IconButton>
        ))}
      </div>
      {onDelete && (
        <Button size="sm" className="justify-center" onClick={onDelete}>
          <Trash2 size={13} /> {t('Delete all')}
        </Button>
      )}
      {count > 1 && <div className="text-[12px] text-muted">{t('Shift-click adds or removes, Esc clears the multiple selection.')}</div>}
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-[11px] font-medium tracking-wide text-faint uppercase">{title}</h3>
      {children}
    </section>
  )
}

const fieldCls = 'h-7 w-full min-w-0 rounded-md border border-line2 bg-surface px-2 text-[12.5px] text-ink outline-none focus:border-line3'

function TextProp({ label, value, onCommit, hint }: { label: string; value: string; onCommit: (v: string) => void; hint?: string }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const commit = () => v.trim() !== value && onCommit(v.trim())
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-[11.5px] text-muted">{label}</span>
      <input
        className={fieldCls}
        value={v}
        placeholder={hint}
        data-tip={hint}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
    </label>
  )
}

/** Number field without a native number input: arrow keys count (with shift in steps of ten). */
function NumProp({ label, unit, value, onCommit, max }: { label: string; unit: string; value: string; onCommit: (v: string) => void; max?: number }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const clean = (x: string) => {
    if (!x.trim()) return ''
    const n = Number(x.replace(',', '.'))
    if (!Number.isFinite(n)) return value
    return String(Math.max(0, max === undefined ? n : Math.min(max, n)))
  }
  const commit = (x: string) => {
    const c = clean(x)
    setV(c)
    if (c !== value) onCommit(c)
  }
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-[11.5px] text-muted">{label}</span>
      <span className="relative">
        <input
          className={`${fieldCls} pr-7 tabular-nums`}
          inputMode="decimal"
          value={v}
          onChange={(e) => setV(e.target.value)}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              const n = (Number(v) || 0) + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : 1)
              commit(String(n))
            }
          }}
        />
        <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-[11px] text-faint">{unit}</span>
      </span>
    </label>
  )
}

function Segmented({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string; icon: ReactNode }[] }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex h-7 rounded-md border border-line2 bg-surface p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          aria-label={o.label}
          data-tip={o.label}
          onClick={() => onChange(o.value)}
          className={`flex flex-1 items-center justify-center rounded ${value === o.value ? 'bg-hover text-ink' : 'text-muted hover:text-ink'}`}
        >
          {o.icon}
        </button>
      ))}
    </div>
  )
}

/** Color without a native color input: field with hex value, preview and palette. */
function ColorProp({ label, value, onCommit, allowEmpty }: { label: string; value: string; onCommit: (v: string) => void; allowEmpty?: boolean }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const commit = (x: string) => {
    const val = x.trim()
    if (val && !/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(val) && !/^[a-z]+$/i.test(val)) return setV(value)
    setV(val)
    if (val !== value) onCommit(val)
  }
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11.5px] text-muted">{label}</span>
      <div className="flex gap-1.5">
        <MenuButton
          label={t('{label}: palette', { label })}
          width={196}
          className="h-7 w-7 flex-none rounded-md border border-line2"
          items={[
            {
              kind: 'custom',
              id: 'palette',
              render: (close) => (
                <div className="grid grid-cols-6 gap-1.5 p-2">
                  {SWATCHES.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={c}
                      className="h-6 w-6 rounded border border-line2"
                      style={{ background: c }}
                      onClick={() => {
                        commit(c)
                        close()
                      }}
                    />
                  ))}
                  {allowEmpty && (
                    <button
                      type="button"
                      className="col-span-6 mt-1 h-6 rounded text-[12px] text-muted hover:bg-hover"
                      onClick={() => {
                        commit('')
                        close()
                      }}
                    >
                      {t('None', undefined, 'color')}
                    </button>
                  )}
                </div>
              )
            }
          ]}
        >
          <span className="block h-full w-full rounded-[5px]" style={{ background: v || 'repeating-conic-gradient(var(--c-line) 0 25%, transparent 0 50%) 0 0 / 8px 8px' }} />
        </MenuButton>
        <input
          aria-label={label}
          className={`${fieldCls} font-mono`}
          value={v}
          placeholder={allowEmpty ? t('none', undefined, 'color') : '#000000'}
          onChange={(e) => setV(e.target.value)}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </div>
    </div>
  )
}
