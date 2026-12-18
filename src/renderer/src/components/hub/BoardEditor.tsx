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
  StretchHorizontal
} from 'lucide-react'
import type { ArtifactComment, DesignBoard, DesignChange, DesignView } from '@shared/api/hub'
import { CommentCard, CommentComposer } from './DesignComments'
import { friendlyError, invoke } from '../../lib/api'
import { toast } from '../../lib/toast'
import { MenuButton } from '../Menu'
import { Select } from '../controls'
import { Button, IconButton } from '../ui'
import { captureSelection, resolveSelection, type SavedSelection } from './boardSelection'

type Tool = 'select' | 'text' | 'box' | 'comment'
const MULTI_ID = '*multi'
/** Weitere Formen, die sofort ins gewählte Element (sonst in die Seite) eingefügt werden */
const SHAPES: { kind: string; label: string }[] = [
  { kind: 'ellipse', label: 'Kreis' },
  { kind: 'line', label: 'Linie' },
  { kind: 'button', label: 'Knopf' },
  { kind: 'image', label: 'Bild-Platzhalter' },
  { kind: 'frame', label: 'Rahmen (Auto-Layout)' },
  { kind: 'note', label: 'Notiz' }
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
  text: string | null
  src: string | null
  /** Nur bei Links: Ziel (leer = keins) */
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

const TOOLS: Tool[] = ['select', 'text', 'box', 'comment']
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: unknown, max = 4000) => (typeof v === 'string' ? v.slice(0, max) : '')
/** Nachrichten aus dem Board prüfen: Skripte des Boards können sie fälschen, also nur erwartete Felder und Typen. */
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
          id: str(i.id, 64), tag: str(i.tag, 32), label: str(i.label, 120), isBody: !!i.isBody, generated: !!i.generated,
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
  }
  return null
}

const TAG_NAMES: Record<string, string> = {
  h1: 'Überschrift', h2: 'Überschrift', h3: 'Überschrift', h4: 'Überschrift', h5: 'Überschrift', h6: 'Überschrift',
  p: 'Text', span: 'Text', strong: 'Text', em: 'Text', small: 'Text', label: 'Beschriftung', a: 'Link', button: 'Knopf',
  img: 'Bild', svg: 'Grafik', input: 'Eingabefeld', textarea: 'Eingabefeld', select: 'Auswahl', ul: 'Liste', ol: 'Liste',
  li: 'Listenpunkt', header: 'Kopf', footer: 'Fuß', nav: 'Navigation', main: 'Hauptbereich', section: 'Abschnitt',
  article: 'Artikel', aside: 'Seitenleiste', form: 'Formular', table: 'Tabelle', div: 'Rahmen', body: 'Seite'
}
const layerName = (n: { tag: string; text: string; cls: string; leaf: boolean }) =>
  n.leaf && n.text ? n.text : `${TAG_NAMES[n.tag] ?? n.tag}${n.cls ? ` · ${n.cls}` : ''}`

/** rgb()/rgba() aus getComputedStyle → #rrggbb (Deckkraft 0 → leer). */
function cssColorToHex(c: string): string {
  const m = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+))?\s*\)/.exec(c)
  if (!m) return c.startsWith('#') ? c : ''
  if (m[4] !== undefined && Number(m[4]) === 0) return ''
  return `#${[m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('')}`
}
const px = (v: string | undefined) => (v ? String(Math.round(parseFloat(v) * 10) / 10) : '')

/**
 * Ein Board groß geöffnet: Elemente anklicken, Ebenen links, Eigenschaften rechts – Änderungen landen im
 * Quelltext des Boards und werden nach einer Sekunde Pause gespeichert (ein Bearbeitungsgang = eine Version).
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
  allBoards
}: {
  artifactId: string
  view: DesignView
  board: DesignBoard
  /** Liste aller Boards für den zweiten Reiter links */
  boardsPanel: ReactNode
  leading: ReactNode
  trailing: ReactNode
  onBack: () => void
  backLabel: string
  /** Vom Viewer aufgerufen, bevor er das Board wechselt oder den Editor schließt */
  guard: MutableRefObject<((then: () => void) => void) | null>
  onSaved: (v: DesignView) => void
  comments: ArtifactComment[]
  numbers: Map<string, number>
  showResolved: boolean
  sendTo: string
  onComment: (x: number, y: number, text: string, anchor: string | null, target: string | null, draft: boolean) => Promise<boolean>
  onCommentsChanged: () => void
  /** Auswahl als Kontext in den Chat (Thread des Designs bzw. Projekt-Chat) */
  onAskChat: (el: { id: string; label: string; html: string | null }) => void
  /** Bearbeitungsebene auf der Leinwand: Leiste, Board, Ebenen und Seitenleiste kommen in diese Stellen */
  slots?: EditorSlots | null
  /** Reiter der Seitenleiste der Leinwand (nur mit slots) */
  panelTab?: 'props' | 'code' | 'vars'
  /** Eigenschaften des Boards, solange kein Element gewählt ist (nur mit slots) */
  boardProps?: ReactNode
  /** Stelle des Doppelklicks im Board: das Element dort gleich wählen */
  startAt?: { x: number; y: number } | null
  /** Alle Boards des Designs (Link-Ziele) */
  allBoards?: { id: string; name: string }[]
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
  /** Mehrfachauswahl (Umschalt-Klick); leer = höchstens ein Element */
  const [multi, setMulti] = useState<string[]>([])
  const [code, setCode] = useState<{ id: string; html: string | null } | null>(null)
  const [vars, setVars] = useState<{ name: string; value: string }[] | null>(null)
  const [state, setState] = useState<'saved' | 'dirty' | 'saving' | 'conflict'>('saved')
  const [composer, setComposer] = useState<{ x: number; y: number; sx: number; sy: number; anchor: string | null; target: string | null } | null>(null)
  const [card, setCard] = useState<{ id: string; sx: number; sy: number } | null>(null)
  /** Nach dem Schließen eines Kommentar-Felds den Fokus im Editor halten (sonst schlösse Esc die ganze Seite) */
  const rootEl = useRef<HTMLDivElement>(null)
  const refocus = () => requestAnimationFrame(() => rootEl.current?.focus())
  const base = useRef(view.version)
  const own = useRef(new Set<number>())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const nonce = useRef<string | null>(null)
  const stateRef = useRef(state)
  stateRef.current = state
  /** Text wird gerade im Board getippt (noch nicht übernommen): solange nicht neu laden, sonst ginge die Eingabe verloren */
  const editingText = useRef(false)
  /** Auswahl, die nach dem nächsten Neuladen wiederhergestellt wird */
  const restoreSel = useRef<SavedSelection | null>(null)
  /** Zuletzt aus dem Board gemeldete Ebenen-Liste (sofort, nicht erst nach dem nächsten Rendern) */
  const treeRef = useRef<TreeNode[]>([])
  const selRef = useRef<string | null>(null)
  selRef.current = sel?.id ?? null
  const multiNow = useRef<string[]>([])
  multiNow.current = multi
  /** Board neu laden (fremder oder zusammengeführter Stand); die Auswahl kommt danach wieder, wenn es sie noch gibt */
  const reload = () => {
    restoreSel.current = captureSelection(treeRef.current, selRef.current, multiNow.current)
    setSession((s) => s + 1)
  }
  const versionRef = useRef(view.version)
  versionRef.current = view.version

  // Feste Quelle je Sitzung: eigene Speicherungen laden das Board nicht neu (Auswahl und Rückgängig bleiben)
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
    setState('saved')
  }, [board.id, session])
  // Anderes Board: eine gemerkte Auswahl gehört zum vorigen
  useEffect(() => {
    restoreSel.current = null
  }, [board.id])

  // Fremde Version (Abgleich, Harness): ohne eigene offene Änderung neu laden. Mit offener Änderung bleibt der Stand
  // im Editor; beim Speichern führt main beide Fassungen zusammen (baseVersion) und der Editor lädt danach neu
  useEffect(() => {
    if (readOnly || view.version === base.current || own.current.has(view.version)) return
    if (stateRef.current === 'saved' && !editingText.current) reload()
  }, [view.version])
  /** Text, von dem der Inhalt im Editor ausgeht, solange ein zusammengeführter Stand noch nicht neu geladen ist */
  const baseHtml = useRef<string | null>(null)
  useEffect(() => {
    baseHtml.current = null
  }, [board.id, session])
  const htmlChange = (html: string): DesignChange => ({
    setHtml: [{ id: board.id, html, ...(baseHtml.current !== null ? { baseHtml: baseHtml.current } : {}) }],
    baseVersion: base.current,
    amend: true
  })
  /** Gespeichert: wurde mit einer gleichzeitigen Änderung zusammengeführt, den gemeinsamen Stand ins Board holen */
  const afterMerge = (v: DesignView, sent: string) => {
    if (!v.merge?.rebased.includes(board.id)) {
      baseHtml.current = null
      return
    }
    // Inzwischen weitergearbeitet (auch: Text wird gerade getippt): nicht neu laden (das verlöre die Eingabe), beim
    // nächsten Speichern vom Gesendeten aus
    if (stateRef.current === 'dirty' || editingText.current) baseHtml.current = sent
    else reload()
  }

  const startRef = useRef(startAt ?? null)
  const send = (m: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ __ls: 1, ...m }, '*')

  // Laufendes Speichern: das Sichern beim Abbau hängt sich dahinter, damit es auf dem neuen Stand aufsetzt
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
      const v = await invoke('hub.design.change', artifactId, htmlChange(html), `Board „${board.name}“ bearbeitet`)
      own.current.add(v.version)
      base.current = v.version
      afterMerge(v, html)
      setState((s) => (s === 'saving' ? 'saved' : s))
      onSaved(v)
      if (nonce.current === null) afterSave.current?.() // nur, wenn keine neuere Abfrage mehr unterwegs ist
    } catch (e) {
      const msg = friendlyError(e)
      // Absicherung: changeDesign führt veraltete Stände inzwischen zusammen; „inzwischen geändert“ kommt nur noch von
      // einem älteren Hauptprozess oder einem unerwarteten Fehler beim Zusammenführen
      if (/inzwischen geändert/.test(msg)) setState('conflict')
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
  // Letzter bekannter Stand: wird der Editor ohne leave() abgebaut (Ansicht gewechselt, Fenster zu), geht er so noch raus
  const lastHtml = useRef<string | null>(null)
  const saveNow = useRef<() => void>(() => undefined)
  saveNow.current = () => {
    if (readOnly || stateRef.current !== 'dirty' || !lastHtml.current) return
    const html = lastHtml.current
    lastHtml.current = null
    stateRef.current = 'saving'
    const run = () => invoke('hub.design.change', artifactId, htmlChange(html), `Board „${board.name}“ bearbeitet`)
    void (inflight.current ?? Promise.resolve())
      .catch(() => undefined)
      .then(run)
      .then((v) => {
        // Bleibt die Seite doch stehen (beforeunload abgebrochen), gilt die Version als eigene – kein Schein-Konflikt
        own.current.add(v.version)
        base.current = v.version
        stateRef.current = 'saved'
      })
      .catch((e) => toast.error(`Letzte Änderung an „${board.name}“ nicht gespeichert: ${friendlyError(e)}`))
  }
  useEffect(() => {
    const onUnload = () => saveNow.current()
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('beforeunload', onUnload)
      saveNow.current()
    }
  }, [])
  // Verlassen: ausstehende Änderungen erst holen und speichern, dann weiter (höchstens 3 s warten)
  const afterSave = useRef<(() => void) | null>(null)
  // Läuft schon ein Verlassen (z. B. mehrere Klicks neben das Board), gilt nur das zuletzt gewünschte Ziel
  const leaving = useRef<(() => void) | null>(null)
  const leave = (then: () => void) => {
    if (leaving.current) {
      leaving.current = then
      return
    }
    if (stateRef.current === 'conflict') toast.error('Letzte Änderungen wegen eines Konflikts nicht gespeichert')
    if (readOnly || (stateRef.current !== 'dirty' && stateRef.current !== 'saving')) return then()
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
    if (stateRef.current === 'dirty') flush()
    setTimeout(() => {
      if (!done) toast.error('Letzte Änderung am Board ließ sich nicht rechtzeitig speichern')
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
          // Tippen beendet ohne Änderung: eine inzwischen eingetroffene fremde Version jetzt laden
          if (!d.on && !readOnly && stateRef.current === 'saved' && versionRef.current !== base.current && !own.current.has(versionRef.current)) reload()
          break
        case 'select':
          setSel(d.info)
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
          // 1 s nach der letzten Änderung, aber höchstens alle 2 s (auch bei Dauerfeuer aus dem Board)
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
          // Frisch geladen (die Ebenen-Liste kam direkt davor): gemerkte Auswahl wiederherstellen, soweit es sie noch gibt
          if (restoreSel.current) {
            const ids = resolveSelection(treeRef.current, restoreSel.current)
            restoreSel.current = null
            if (ids.length) send({ cmd: 'selectMany', ids })
          }
          if (panelRef.current === 'vars') send({ cmd: 'getVars' })
          if (startRef.current) {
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

  /** Stelle im iframe (Fensterkoordinaten des Boards) → Bildschirm */
  const toScreen = (cx: number, cy: number) => {
    const r = frame.current?.getBoundingClientRect()
    const k = r && board.width ? r.width / board.width : 1
    return { x: (r?.left ?? 0) + cx * k, y: (r?.top ?? 0) + cy * k }
  }
  const pins = comments
    .filter((c) => c.pin?.board === board.id && (showResolved || !c.resolvedAt))
    .map((c) => ({ id: c.id, n: numbers.get(c.id) ?? 0, x: c.pin!.x, y: c.pin!.y, done: !!c.resolvedAt, active: card?.id === c.id }))
  if (composer) pins.push({ id: 'neu', n: numbers.size + 1, x: composer.x, y: composer.y, done: false, active: true })
  const pinKey = JSON.stringify(pins)
  const sendPins = () => send({ cmd: 'pins', pins })
  useEffect(sendPins, [pinKey])

  // „Im Chat besprechen“: erst den Quelltext des Elements holen, dann übergeben
  const askFor = useRef<{ id: string; label: string } | null>(null)
  const onAskChatRef = useRef(onAskChat)
  onAskChatRef.current = onAskChat
  const multiRef = useRef(multi)
  multiRef.current = multi
  const askChat = () => {
    if (multi.length > 1) {
      askFor.current = { id: MULTI_ID, label: `${multi.length} Elemente` }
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

  // Board auf die verfügbare Breite einpassen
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
  const scale = zoom === 'fit' ? Math.min(1, Math.max(0.1, (stageW - 48) / board.width)) : zoom

  const tbtn = (active: boolean) =>
    `flex h-7 w-7 items-center justify-center rounded-md disabled:opacity-40 ${active ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink'}`
  const status = { saved: 'Gespeichert', dirty: 'Ungespeichert', saving: 'Speichert …', conflict: 'Konflikt' }[state]

  const onRootKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input,textarea,select,[role=listbox],[contenteditable=true]')) return
    if (e.key === 'Escape') {
      e.preventDefault() // zurück zur Leinwand statt die Seite zu schließen (offene Kommentar-Felder zuerst)
      e.stopPropagation()
      onKey('Escape')
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault()
      send({ cmd: e.shiftKey ? 'redo' : 'undo' })
    } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !slots) onKey(e.key)
  }

  const tools = !readOnly && (
    <>
      <button type="button" aria-label="Auswählen" aria-pressed={tool === 'select'} data-tip="Auswählen (V)" className={tbtn(tool === 'select')} onClick={() => pickTool('select')}>
        <MousePointer2 size={14} />
      </button>
      <button type="button" aria-label="Text einfügen" aria-pressed={tool === 'text'} data-tip="Text (T) – ins angeklickte Element" className={tbtn(tool === 'text')} onClick={() => pickTool('text')}>
        <Type size={14} />
      </button>
      <button type="button" aria-label="Rechteck einfügen" aria-pressed={tool === 'box'} data-tip="Rechteck (R) – ins angeklickte Element" className={tbtn(tool === 'box')} onClick={() => pickTool('box')}>
        <Square size={14} />
      </button>
      <MenuButton
        label="Weitere Formen"
        width={200}
        className={tbtn(false)}
        items={SHAPES.map((x) => ({ id: x.kind, label: x.label, onSelect: () => send({ cmd: 'insert', kind: x.kind, id: sel && !sel.generated ? sel.id : undefined }) }))}
      >
        <Shapes size={14} />
      </MenuButton>
      <button type="button" aria-label="Kommentar" aria-pressed={tool === 'comment'} data-tip="Kommentar (C) – ans angeklickte Element" className={tbtn(tool === 'comment')} onClick={() => pickTool('comment')}>
        <MessageSquarePlus size={14} />
      </button>
      <div className="mx-1 h-4 w-px bg-line-soft" />
      <button type="button" aria-label="Rückgängig" data-tip="Rückgängig (⌘Z)" disabled={!hist.canUndo} className={tbtn(false)} onClick={() => send({ cmd: 'undo' })}>
        <Undo2 size={14} />
      </button>
      <button type="button" aria-label="Wiederholen" data-tip="Wiederholen (⇧⌘Z)" disabled={!hist.canRedo} className={tbtn(false)} onClick={() => send({ cmd: 'redo' })}>
        <Redo2 size={14} />
      </button>
    </>
  )
  const statusEl = <span className={`text-[12px] ${state === 'conflict' ? 'text-danger' : 'text-faint'}`}>{readOnly ? `v${view.version}, nur ansehen` : status}</span>
  const conflictBar = state === 'conflict' && (
    <div className="flex flex-none items-center gap-3 border-b border-line-soft bg-danger-bg px-3 py-2 text-[12.5px] text-danger">
      <span className="flex-1">Das Board wurde inzwischen anders geändert (z. B. von einer Harness). Deine letzten Änderungen sind nicht gespeichert.</span>
      <Button size="sm" onClick={() => setSession((s) => s + 1)}>
        Neu laden
      </Button>
    </div>
  )
  /** Abgeschottet: eigenes Schema, ohne allow-same-origin; der Editor spricht nur per postMessage */
  const iframe = (w: number, h: number, k: number) => (
    <iframe ref={frame} key={src} title={board.name} src={src} sandbox="allow-scripts" className="origin-top-left border-0 bg-white" style={{ width: w, height: h, transform: k === 1 ? undefined : `scale(${k})` }} />
  )
  const overlays = (
    <>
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
          <Button size="sm" className="w-full justify-center" onClick={askChat} title="Hängt das Element mit seinem HTML an den Chat an">
            <MessagesSquare size={14} /> Im Chat besprechen
          </Button>
        </div>
      )}
    </>
  )

  // Bearbeitungsebene auf der Leinwand: dieselben Teile, verteilt auf Leiste, Board, Ebenen und Seitenleiste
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
            <Button size="sm" variant="ghost" onClick={() => leave(onBack)} title="Bearbeiten beenden (Esc)">
              Fertig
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

  return (
    <div ref={rootEl} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 outline-none" onKeyDown={onRootKey}>
      <aside className="flex w-[216px] flex-none flex-col border-r border-line-soft" aria-label="Ebenen und Boards">
        <div className="flex h-9 flex-none items-center gap-1 px-2" role="tablist">
          {(['layers', 'boards'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`h-7 rounded-md px-2 text-[12.5px] ${tab === t ? 'bg-hover font-medium text-ink' : 'text-muted hover:text-ink'}`}
            >
              {t === 'layers' ? 'Ebenen' : 'Boards'}
            </button>
          ))}
        </div>
        {tab === 'boards' ? boardsPanel : layers}
      </aside>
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
          <span className="ml-auto">{statusEl}</span>
          <MenuButton
            label="Zoom"
            placement="bottom-end"
            width={170}
            className="flex h-7 flex-none items-center gap-1 rounded-md px-2 text-[12.5px] whitespace-nowrap text-muted tabular-nums hover:bg-hover hover:text-ink"
            items={[
              { id: 'fit', label: 'Einpassen', checked: zoom === 'fit', onSelect: () => setZoom('fit') },
              { id: '50', label: '50 %', checked: zoom === 0.5, onSelect: () => setZoom(0.5) },
              { id: '100', label: '100 %', checked: zoom === 1, onSelect: () => setZoom(1) }
            ]}
          >
            {Math.round(scale * 100)} % <ChevronDown size={12} />
          </MenuButton>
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
      {!readOnly && (
        <aside className="flex w-[264px] flex-none flex-col border-l border-line-soft" aria-label="Eigenschaften">
          <div className="flex h-9 flex-none items-center gap-0.5 border-b border-line-soft px-1.5" role="tablist">
            {(
              [
                ['props', 'Eigenschaften'],
                ['code', 'Code'],
                ['vars', 'Anpassungen']
              ] as const
            ).map(([t, label]) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={panel === t}
                onClick={() => setPanel(t)}
                className={`h-7 rounded-md px-2 text-[12.5px] ${panel === t ? 'bg-hover font-medium text-ink' : 'text-muted hover:text-ink'}`}
              >
                {label}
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
  if (readOnly) return <p className="px-3 py-2 text-[12.5px] text-muted">Ältere Versionen nur ansehen – Ebenen gibt es im aktuellen Stand.</p>
  if (!tree.length) return <p className="px-3 py-2 text-[12.5px] text-muted">Lädt …</p>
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
        title={n.generated ? 'Von einem Skript des Boards erzeugt – nicht bearbeitbar' : undefined}
        onMouseEnter={() => onHover(n.id)}
        onMouseLeave={() => onHover(null)}
        onClick={() => onSelect(n.id)}
      >
        <button
          type="button"
          aria-label={isClosed ? 'Aufklappen' : 'Zuklappen'}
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
    <div ref={list} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3" role="tree" aria-label="Ebenen">
      {rows}
    </div>
  )
}

// ---------- Eigenschaften ----------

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
  /** Andere Boards des Designs: Ziel für Links (beim Abspielen springt der Prototyp dorthin) */
  boards: { id: string; name: string }[]
  /** Board ist „Prototyp“: nur dann springen Links beim Abspielen */
  prototype: boolean
  onStyle: (s: Record<string, string>) => void
  onText: (v: string) => void
  onSrc: (v: string) => void
  onHref: (v: string) => void
  onAction: (cmd: 'duplicate' | 'delete' | 'order', extra?: Record<string, unknown>) => void
}) {
  const textTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const appliedText = useRef(info?.text ?? null)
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
          Element im Board anklicken oder links in den Ebenen wählen. Doppelklick bearbeitet Text direkt, Entf löscht, Esc wählt das umgebende Element.
        </p>
      ) : (
        <>
          <div className="flex h-9 flex-none items-center gap-2 border-b border-line-soft px-3">
            <span className="truncate text-[13px] font-medium text-ink">{TAG_NAMES[info.tag] ?? info.tag}</span>
            <span className="rounded bg-hover px-1.5 text-[11px] text-muted">{info.tag}</span>
          </div>
          {info.generated ? (
            <p className="px-4 py-3 text-[12.5px] text-muted">Dieses Element erzeugt ein Skript des Boards beim Laden. Ändern lässt es sich über die Harness (Kommentar oder Chat).</p>
          ) : (
            <div className="flex flex-col gap-4 px-3 py-3">
              {info.text !== null && (
                <Section title="Text">
                  <textarea
                    aria-label="Text"
                    defaultValue={info.text}
                    rows={3}
                    onChange={(e) => {
                      // kurz nach dem Tippen übernehmen, nicht erst beim Verlassen des Felds – sonst geht beim Wegklicken etwas verloren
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
                <Section title="Link">
                  <Select
                    label="Ziel"
                    size="sm"
                    value={boardOfHref(info.href, boards) ?? (info.href ? '*url' : '')}
                    onChange={(v) => v !== '*url' && onHref(v ? `${v}.html` : '')}
                    options={[
                      { value: '', label: 'Kein Ziel' },
                      ...boards.map((b) => ({ value: b.id, label: `Board „${b.name}“` })),
                      ...(info.href && !boardOfHref(info.href, boards) ? [{ value: '*url', label: 'Adresse (unten)' }] : [])
                    ]}
                  />
                  <TextProp label="Adresse" value={info.href} onCommit={onHref} hint="Board-Datei (z. B. kasse.html) oder https://…" />
                  {!prototype && boardOfHref(info.href, boards) && (
                    <p className="m-0 text-[11.5px] leading-snug text-muted">Beim Abspielen springt der Link nur, wenn dieses Board ein Prototyp ist: Schalter „Prototyp (klickbar)“ in den Eigenschaften des Boards (Board ohne gewähltes Element).</p>
                  )}
                </Section>
              )}
              {info.src !== null && (
                <Section title="Bild">
                  <TextProp label="Adresse" value={info.src} onCommit={onSrc} />
                </Section>
              )}
              {!info.isBody && (
                <Section title="Schrift">
                  <div className="grid grid-cols-2 gap-2">
                    <NumProp label="Größe" unit="px" value={px(s.fontSize)} onCommit={(v) => onStyle({ fontSize: v ? `${v}px` : '' })} />
                    <Select
                      label="Stärke"
                      size="sm"
                      value={String(Math.round(Number(s.fontWeight) / 100) * 100 || 400)}
                      onChange={(v) => onStyle({ fontWeight: v })}
                      options={['300', '400', '500', '600', '700', '800'].map((w) => ({ value: w, label: { '300': 'Leicht', '400': 'Normal', '500': 'Mittel', '600': 'Halbfett', '700': 'Fett', '800': 'Extrafett' }[w]! }))}
                    />
                  </div>
                  <Segmented
                    label="Ausrichtung"
                    value={s.textAlign === 'start' ? 'left' : s.textAlign === 'end' ? 'right' : s.textAlign}
                    onChange={(v) => onStyle({ textAlign: v })}
                    options={[
                      { value: 'left', label: 'Links', icon: <AlignLeft size={13} /> },
                      { value: 'center', label: 'Mitte', icon: <AlignCenter size={13} /> },
                      { value: 'right', label: 'Rechts', icon: <AlignRight size={13} /> },
                      { value: 'justify', label: 'Blocksatz', icon: <AlignJustify size={13} /> }
                    ]}
                  />
                  <ColorProp label="Farbe" value={cssColorToHex(s.color)} onCommit={(v) => onStyle({ color: v })} />
                </Section>
              )}
              {!info.isBody && !info.text && (
                <Section title="Layout">
                  <Segmented
                    label="Anordnung"
                    value={s.display === 'flex' || s.display === 'inline-flex' ? (s.flexDirection?.startsWith('column') ? 'column' : 'row') : s.display === 'grid' ? 'grid' : 'block'}
                    onChange={(v) => onStyle(v === 'block' ? { display: 'block', flexDirection: '' } : v === 'grid' ? { display: 'grid', flexDirection: '' } : { display: 'flex', flexDirection: v })}
                    options={[
                      { value: 'block', label: 'Untereinander (Block)', icon: <Square size={13} /> },
                      { value: 'column', label: 'Spalte', icon: <Rows3 size={13} /> },
                      { value: 'row', label: 'Zeile', icon: <Columns3 size={13} /> },
                      { value: 'grid', label: 'Raster', icon: <LayoutGrid size={13} /> }
                    ]}
                  />
                  {(s.display === 'flex' || s.display === 'inline-flex' || s.display === 'grid') && (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        <Select
                          label="Verteilen"
                          size="sm"
                          value={s.justifyContent === 'normal' ? 'flex-start' : s.justifyContent}
                          onChange={(v) => onStyle({ justifyContent: v })}
                          options={JUSTIFY}
                        />
                        <Select
                          label="Ausrichten"
                          size="sm"
                          value={s.alignItems === 'normal' ? 'stretch' : s.alignItems}
                          onChange={(v) => onStyle({ alignItems: v })}
                          options={ALIGN_ITEMS}
                        />
                      </div>
                      <NumProp label="Abstand zwischen" unit="px" value={px(s.gap)} onCommit={(v) => onStyle({ gap: v ? `${v}px` : '' })} />
                    </>
                  )}
                </Section>
              )}
              <Section title="Aussehen">
                <ColorProp label="Hintergrund" value={cssColorToHex(s.backgroundColor)} onCommit={(v) => onStyle({ backgroundColor: v })} allowEmpty />
                {!info.isBody && (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <NumProp label="Radius" unit="px" value={px(s.borderRadius)} onCommit={(v) => onStyle({ borderRadius: v ? `${v}px` : '' })} />
                      <NumProp label="Deckkraft" unit="%" value={String(Math.round(Number(s.opacity ?? 1) * 100))} max={100} onCommit={(v) => onStyle({ opacity: v === '' || v === '100' ? '' : String(Number(v) / 100) })} />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <NumProp
                        label="Rahmen"
                        unit="px"
                        value={s.borderStyle && s.borderStyle !== 'none' ? px(s.borderWidth) : '0'}
                        onCommit={(v) => onStyle(v && v !== '0' ? { borderWidth: `${v}px`, borderStyle: 'solid' } : { borderWidth: '', borderStyle: '' })}
                      />
                      <ColorProp label="Rahmenfarbe" value={cssColorToHex(s.borderColor)} onCommit={(v) => onStyle({ borderColor: v })} allowEmpty />
                    </div>
                  </>
                )}
              </Section>
              {!info.isBody && (
                <Section title="Größe und Abstand">
                  <div className="grid grid-cols-2 gap-2">
                    <TextProp label="Breite" value={s.width} onCommit={(v) => onStyle({ width: v })} hint="z. B. 320px, 100%, auto" />
                    <TextProp label="Höhe" value={s.height} onCommit={(v) => onStyle({ height: v })} hint="z. B. 48px, auto" />
                  </div>
                  <TextProp label="Innenabstand" value={s.padding} onCommit={(v) => onStyle({ padding: v })} hint="z. B. 16px oder 8px 16px" />
                  <TextProp label="Außenabstand" value={s.margin} onCommit={(v) => onStyle({ margin: v })} hint="z. B. 0 auto" />
                </Section>
              )}
              {!info.isBody && (
                <div className="flex flex-wrap gap-1 border-t border-line-soft pt-3">
                  <IconButton label="Nach vorn (früher im Ablauf)" onClick={() => onAction('order', { dir: -1 })}>
                    <ArrowUp size={14} />
                  </IconButton>
                  <IconButton label="Nach hinten (später im Ablauf)" onClick={() => onAction('order', { dir: 1 })}>
                    <ArrowDown size={14} />
                  </IconButton>
                  <IconButton label="Duplizieren (⌘D)" onClick={() => onAction('duplicate')}>
                    <Copy size={14} />
                  </IconButton>
                  <IconButton label="Löschen (Entf)" className="ml-auto hover:text-danger" onClick={() => onAction('delete')}>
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
  { value: 'flex-start', label: 'Am Anfang' },
  { value: 'center', label: 'Mittig' },
  { value: 'flex-end', label: 'Am Ende' },
  { value: 'space-between', label: 'Verteilt' }
]
const ALIGN_ITEMS = [
  { value: 'stretch', label: 'Gestreckt' },
  { value: 'flex-start', label: 'Oben/links' },
  { value: 'center', label: 'Mittig' },
  { value: 'flex-end', label: 'Unten/rechts' }
]
/** Link auf ein Board dieses Designs → Board-ID; dieselben Formen wie beim Abspielen (kasse.html, ./kasse.html, boards/kasse.html, #board-kasse) */
function boardOfHref(href: string, boards: { id: string }[]): string | null {
  const h = href.trim()
  const m = /^#board-([a-z0-9][a-z0-9-]*)$/.exec(h) ?? /^(?:\.{0,2}\/)*(?:boards\/)?([a-z0-9][a-z0-9-]*)\.html(?:[#?].*)?$/.exec(h)
  return m && boards.some((b) => b.id === m[1]) ? m[1] : null
}

function CodePanel({ info, code, onApply }: { info: Info | null; code: string | null | undefined; onApply: (html: string) => void }) {
  const [v, setV] = useState(code ?? '')
  if (!info) return <p className="px-4 py-3 text-[12.5px] text-muted">Element wählen – hier steht dann sein HTML aus dem Quelltext des Boards.</p>
  if (code === undefined) return <p className="px-4 py-3 text-[12.5px] text-muted">Lädt …</p>
  if (code === null) return <p className="px-4 py-3 text-[12.5px] text-muted">Dieses Element erzeugt ein Skript beim Laden – es steht nicht im Quelltext.</p>
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <p className="text-[11.5px] text-muted">{info.isBody ? 'Inhalt der ganzen Seite (body).' : 'Genau ein Element; Kennungen (data-ls-id) bitte stehen lassen.'}</p>
      <textarea
        aria-label="HTML des Elements"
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
          Zurücksetzen
        </Button>
        <Button size="sm" variant="primary" disabled={v === code || !v.trim()} onClick={() => onApply(v)}>
          Übernehmen
        </Button>
      </div>
    </div>
  )
}

const isColor = (v: string) => /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i.test(v.trim())

function VarsPanel({ vars, onSet }: { vars: { name: string; value: string }[] | null; onSet: (name: string, value: string) => void }) {
  if (!vars) return <p className="px-4 py-3 text-[12.5px] text-muted">Lädt …</p>
  if (!vars.length)
    return (
      <p className="px-4 py-3 text-[12.5px] leading-relaxed text-muted">
        Dieses Board hat keine CSS-Variablen. Bitte die Harness, Farben, Schriftgrößen und Abstände als Variablen in :root anzulegen – dann lassen sie sich hier für das ganze Board anpassen.
      </p>
    )
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      <p className="text-[11.5px] text-muted">Variablen aus :root – eine Änderung wirkt auf das ganze Board.</p>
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

/** Im Elternelement ausrichten; bei Mehrfachauswahl für alle (ein Rückgängig-Schritt) */
function AlignRow({ count, onAlign, onDelete }: { count: number; onAlign: (how: 'left' | 'center' | 'right' | 'stretch') => void; onDelete?: () => void }) {
  const opts = [
    { how: 'left', label: 'Links ausrichten', icon: <AlignHorizontalJustifyStart size={14} /> },
    { how: 'center', label: 'Mittig ausrichten', icon: <AlignHorizontalJustifyCenter size={14} /> },
    { how: 'right', label: 'Rechts ausrichten', icon: <AlignHorizontalJustifyEnd size={14} /> },
    { how: 'stretch', label: 'Volle Breite', icon: <StretchHorizontal size={14} /> }
  ] as const
  return (
    <div className="flex flex-none flex-col gap-2 border-b border-line-soft px-3 py-3">
      {count > 1 && <div className="text-[13px] font-medium text-ink">{count} Elemente ausgewählt</div>}
      <div className="flex items-center gap-1">
        <span className="mr-auto text-[11px] font-medium tracking-wide text-faint uppercase">Ausrichten</span>
        {opts.map((o) => (
          <IconButton key={o.how} label={o.label} className="h-7 w-7 text-muted" onClick={() => onAlign(o.how)}>
            {o.icon}
          </IconButton>
        ))}
      </div>
      {onDelete && (
        <Button size="sm" className="justify-center" onClick={onDelete}>
          <Trash2 size={13} /> Alle löschen
        </Button>
      )}
      {count > 1 && <div className="text-[12px] text-muted">Umschalt-Klick fügt hinzu oder entfernt, Esc hebt die Mehrfachauswahl auf.</div>}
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

/** Zahlenfeld ohne natives number-Input: Pfeiltasten zählen (mit Umschalt in Zehnern). */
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

/** Farbe ohne natives color-Input: Feld mit Hex-Wert, Vorschau und Palette. */
function ColorProp({ label, value, onCommit, allowEmpty }: { label: string; value: string; onCommit: (v: string) => void; allowEmpty?: boolean }) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  const commit = (x: string) => {
    const t = x.trim()
    if (t && !/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t) && !/^[a-z]+$/i.test(t)) return setV(value)
    setV(t)
    if (t !== value) onCommit(t)
  }
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11.5px] text-muted">{label}</span>
      <div className="flex gap-1.5">
        <MenuButton
          label={`${label}: Palette`}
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
                      Ohne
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
          placeholder={allowEmpty ? 'ohne' : '#000000'}
          onChange={(e) => setV(e.target.value)}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </div>
    </div>
  )
}
