import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { convertToWhiteboard } from '../../lib/htmlToWhiteboard'
import { downloadMenuEntry } from './downloadMenu'
import { overlayOpen } from '../../lib/keys'
import { ArrowDown, ArrowUp, CheckCheck, ChevronDown, Copy, CopyPlus, Expand, FileImage, FileText, FolderInput, LayoutGrid, Maximize2, MessagesSquare, MoreHorizontal, MousePointerClick, PanelLeft, Pencil, Play, Plus, Presentation, Shapes, Trash2, ClipboardCopy, ClipboardPaste, Lock, Group, Image as ImageIcon } from 'lucide-react'
import { designGroups, designLayout, designOpensAsPage, type DesignBoard, type DesignChange, type DesignMergeInfo, type DesignNote, type DesignView } from '@shared/api/hub'
import { friendlyError, invoke } from '../../lib/api'
import { toast } from '../../lib/toast'
import { chatAboutDesign, type ChatContext } from '../../lib/chatContext'
import { useStore } from '../../lib/store'
import { MenuButton, type MenuEntry } from '../Menu'
import { Combobox, confirmDialog } from '../controls'
import { Button, Field, IconButton, Modal, Spinner, inputCls, textareaCls } from '../ui'
import { BoardEditor, type EditorSlots } from './BoardEditor'
import { DesignCanvas, type CanvasSel } from './DesignCanvas'
import { DesignSlides } from './DesignSlides'
import { DesignPlayer } from './DesignPlayer'
import { BoardCode, BoardTweaks, LayerSearch, layerName, matches, NoteLayers, ShapeProps, SideTabs, type SideTab } from './DesignSidePanel'
import { DraftsBar, sendPinComment, useDesignComments, type SendTo } from './DesignComments'
import { PageWithPins } from './PageComments'
import { CollabPresence } from './CollabPresence'
import { ArtifactLockChip, useArtifactLock } from '../share/ArtifactRights'
import { getLocale, t } from '@shared/i18n'

/**
 * Hinweis nach dem Zusammenführen mit einer gleichzeitigen Änderung: still, solange nichts kollidiert; sonst, welches
 * Element betroffen ist und welche Fassung gilt (Regeln: docs/CRYPTO.md, „Gleichzeitiges Bearbeiten“).
 */
export function mergeMessage(m: DesignMergeInfo): string | null {
  const list = (xs: string[]) => (xs.length > 3 ? t('{items} and {count} more', { items: xs.slice(0, 3).join(', '), count: xs.length - 3 }) : xs.join(', '))
  const mine = m.conflicts.filter((c) => c.kept === 'mine').map((c) => c.label)
  const theirs = m.conflicts.filter((c) => c.kept === 'theirs').map((c) => c.label)
  const parts: string[] = []
  if (mine.length) parts.push(t('{items} was also changed elsewhere at the same time; your version wins', { items: list(mine) }))
  if (theirs.length) parts.push(t('{items} was changed elsewhere while you deleted it; it is kept', { items: list(theirs) }))
  if (!parts.length && m.mergedHtml.length) parts.push(t('Simultaneous changes to the same board were merged'))
  return parts.length ? `${parts.join('. ')}.` : null
}
function reportMerge(m: DesignMergeInfo): void {
  const text = mergeMessage(m)
  if (text) toast.info(text)
}

/** Leinwand-Schlüssel einer Gruppe (ohne Gruppe = „Allgemein“) */
const pageKey = (g: string | null) => g ?? ''

const pageName = (g: string | null) => g ?? t('General')
/** Zuletzt gewählte Ansicht je Artefakt (Seite oder Leinwand), solange die App läuft */
const viewChoice = new Map<string, 'page' | 'canvas'>()
/** „Eigenschaften kopieren“ gilt über Designs hinweg, bis die App neu startet */
let copiedProps: { width: number; height: number; fill: boolean; interactive: boolean } | null = null

/**
 * Design mit mehreren Boards wie in Claude Design: je Gruppe eine Leinwand mit allen ihren Boards nebeneinander,
 * Notizen und Überschriften; ein Board groß geöffnet ist der Editor (Ebenen, Eigenschaften). Folien laufen eine nach
 * der anderen. Jede Änderung ist eine Version; neue Inhalte kann auch eine Harness schreiben.
 */

export function DesignViewer({
  artifactId,
  version,
  atVersion,
  hasThread,
  asDraft,
  showBoard: showRequest
}: {
  artifactId: string
  version: number
  atVersion?: number
  hasThread?: boolean
  /** Alter HTML-Entwurf: als eine Seite zeigen, die erste Änderung wandelt ihn um */
  asDraft?: boolean
  /** Board anspringen (Verweis aus dem Verlauf); n zählt hoch, damit derselbe Verweis erneut springt. */
  showBoard?: { id: string; n: number }
}) {
  const [view, setView] = useState<DesignView | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [choice, setChoiceState] = useState<'page' | 'canvas' | null>(() => viewChoice.get(artifactId) ?? null)
  const setChoice = (c: 'page' | 'canvas') => {
    viewChoice.set(artifactId, c)
    setChoiceState(c)
  }
  /** Adresse der Seite eines Entwurfs (dort hängt das Protokoll die Kommentar-Pins ein) */
  const [pageUrl, setPageUrl] = useState<string | null>(null)
  const isDraft = !!view?.draft
  // Anderes Artefakt im selben Viewer: dessen gewählte Ansicht und Adresse
  useEffect(() => {
    setChoiceState(viewChoice.get(artifactId) ?? null)
    setPageUrl(null)
  }, [artifactId])
  useEffect(() => {
    if (!isDraft) return
    let live = true
    invoke('artifacts.url', artifactId)
      .then((u) => live && setPageUrl(u))
      .catch((e) => live && setErr(friendlyError(e)))
    return () => {
      live = false
    }
  }, [artifactId, isDraft])
  const [page, setPage] = useState<string | null>(null)
  const [sel, setSel] = useState<CanvasSel>(null)
  const [current, setCurrent] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  /** Stelle des Doppelklicks im Board: dort wählt der Editor gleich das Element */
  const openRef = useRef(open)
  openRef.current = open
  const [openAt, setOpenAt] = useState<{ x: number; y: number } | null>(null)
  // Stellen, in die sich der Editor auf der Leinwand einhängt (Leiste, Board, Ebenen, Seitenleiste)
  const [slotEls, setSlotEls] = useState<Partial<Record<keyof EditorSlots, HTMLElement>>>({})
  const slotRef = useMemo(() => {
    const make = (k: keyof EditorSlots) => (el: HTMLElement | null) => setSlotEls((m) => (m[k] === (el ?? undefined) ? m : { ...m, [k]: el ?? undefined }))
    return { toolbar: make('toolbar'), stage: make('stage'), layers: make('layers'), panel: make('panel') }
  }, [])
  // Ebenen und Seitenleiste fehlen, solange die Seitenleiste zu ist: dann landen sie unsichtbar hier
  const spare = useMemo(() => ({ layers: document.createElement('div'), panel: document.createElement('div') }), [])
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null)
  const [sidebar, setSidebar] = useState(true)
  const [sideTab, setSideTab] = useState<SideTab>('layers')
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [dialog, setDialog] = useState<null | { kind: 'add' } | { kind: 'group'; board: DesignBoard }>(null)
  const [busy, setBusy] = useState(false)
  const comments = useDesignComments(artifactId)
  const [showResolved, setShowResolved] = useState(false)
  const store = useStore()
  const SEND_TO: SendTo = hasThread ? 'designThread' : 'chat'
  const onComment = async (board: string, x: number, y: number, text: string, anchor?: string | null, target?: string | null, draft = false) => {
    const c = await sendPinComment(artifactId, text, { board, x, y, anchor, target }, draft)
    if (c) comments.reload()
    return !!c
  }
  /** Der offene Editor speichert vor dem Verlassen noch ausstehende Änderungen; erst danach wird gewechselt. */
  const leaveGuard = useRef<((then: () => void) => void) | null>(null)
  const leaveEditor = (then: () => void) => (leaveGuard.current ? leaveGuard.current(then) : then())

  // Eingetroffene Fassung (Abgleich, Harness) übernehmen, ohne Auswahl, Zoom und Scroll anzutasten – aber nicht mitten
  // im Ziehen oder Tippen und nicht, solange eine eigene Änderung unterwegs ist (deren Antwort ist ohnehin neuer):
  // dann danach. Eine eigene Änderung auf dem dann überholten Stand führt main zusammen (baseVersion).
  /** Letzte vom Server bestätigte Version – Basis für Lage und Notizen, erst beim Senden gelesen */
  const serverVersion = useRef(0)
  const holdPointer = useRef(false)
  const holdText = useRef(false)
  const inflight = useRef(0)
  const deferred = useRef(false)
  const [refetch, setRefetch] = useState(0)
  const held = () => holdPointer.current || holdText.current || inflight.current > 0
  const resume = () => {
    if (!deferred.current || held()) return
    deferred.current = false
    setRefetch((n) => n + 1)
  }
  // Rechte je Artefakt geändert (nach dem Abgleich): neu holen, damit Bearbeiten frei- bzw. gesperrt wird
  const lock = useArtifactLock(atVersion === undefined ? view?.projectId : null, `design:${artifactId}`)
  useEffect(() => {
    if (view && atVersion === undefined && (view.locked ?? null) !== lock) setRefetch((n) => n + 1)
  }, [lock]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true
    invoke('hub.design.get', artifactId, atVersion, asDraft)
      .then((v) => {
        if (!live) return
        if (!v) return setErr(t('This artifact is not a design.'))
        if (held()) {
          deferred.current = true
          return
        }
        // Älter als die zuletzt bestätigte eigene Änderung: nichts zurückdrehen
        if (v.current && v.version < serverVersion.current) return
        setView(v)
        setErr(null)
      })
      .catch((e) => live && setErr(friendlyError(e)))
    return () => {
      live = false
    }
  }, [artifactId, version, atVersion, asDraft, refetch]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const up = () => {
      if (!holdPointer.current) return
      holdPointer.current = false
      resume()
    }
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  })
  const isTextField = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA)$/.test(t.tagName))

  const boards = view?.manifest.boards ?? []
  const notes = view?.manifest.notes ?? []
  const slides = view?.manifest.mode === 'slides'
  /** Whiteboard: eine Leinwand ohne Boards, nur Notizen, Bereiche und Verbinder */
  const whiteboard = view?.manifest.mode === 'whiteboard'
  const [findRequest, setFindRequest] = useState(0)
  const groups = useMemo(() => designGroups(boards), [boards])
  const flat = groups.flatMap((g) => g.boards)
  const layout = useMemo(() => designLayout(boards), [boards])
  const groupNames = [...new Set(boards.map((b) => b.group).filter((g): g is string => !!g))]
  const pageGroup = groups.find((g) => pageKey(g.group) === page) ?? groups[0] ?? null
  const pageBoards = pageGroup?.boards ?? []
  const pageNotes = notes.filter((n) => pageKey(n.group) === pageKey(pageGroup?.group ?? null))
  const openBoard = open ? boards.find((b) => b.id === open) ?? null : null
  const currentBoard = boards.find((b) => b.id === current) ?? flat[0] ?? null

  // Geöffnetes Board: Bild auf/ab bzw. ⌥← ⌥→ blättert zum vorigen/nächsten (Pfeiltasten allein gehören dem Editor)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      const step = e.key === 'PageDown' || (e.altKey && e.key === 'ArrowRight') ? 1 : e.key === 'PageUp' || (e.altKey && e.key === 'ArrowLeft') ? -1 : 0
      if (!step || e.metaKey || e.ctrlKey || e.defaultPrevented || overlayOpen()) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      const i = flat.findIndex((b) => b.id === open)
      const next = flat[i + step]
      if (!next) return
      e.preventDefault()
      leaveEditor(() => {
        if (!slides) setPage(pageKey(next.group))
        setOpenAt(null)
        setOpen(next.id)
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Leinwand gewechselt, während ein Board darauf bearbeitet wurde: Bearbeiten beenden (der Editor sichert beim Abbau)
  const editOffPage = !!open && !slides && !!view?.current && boards.some((b) => b.id === open) && !pageBoards.some((b) => b.id === open)
  useEffect(() => {
    if (editOffPage) {
      setOpen(null)
      setOpenAt(null)
    }
  }, [editOffPage])

  // Esc beendet das Bearbeiten an Ort und Stelle, egal wo der Fokus liegt (nicht in Feldern und offenen Menüs)
  const stopEditRef = useRef<() => void>(() => undefined)
  /** Scrollbereich der Ebenenliste (lange Elementlisten zeichnen nur ihren sichtbaren Teil) */
  const layersScroll = useRef<HTMLDivElement>(null)
  const editingInPlace = !!open && !slides && !!view?.current
  useEffect(() => {
    if (!editingInPlace) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || overlayOpen() || document.querySelector('[role="dialog"], [role="menu"], [data-popover-layer]')) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      e.preventDefault()
      stopEditRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [editingInPlace])

  // Abspielen wie in Claude: ⌘↩ ab dem geöffneten bzw. gewählten Board
  const [playing, setPlaying] = useState<number | null>(null)
  const playFrom = () => {
    const id = open ?? (sel?.kind === 'board' ? sel.id : null) ?? currentBoard?.id
    setPlaying(Math.max(0, flat.findIndex((b) => b.id === id)))
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || !e.metaKey || e.shiftKey || e.altKey || e.ctrlKey || playing !== null || !flat.length || overlayOpen()) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('.xterm'))) return
      e.preventDefault()
      playFrom()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  // ⌘F sucht in den Ebenen (vor der Suche der Bibliothek, die darunter liegt)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f' || open || playing !== null || overlayOpen()) return
      e.preventDefault()
      e.stopImmediatePropagation()
      // Whiteboard: Suchfeld direkt auf der Leinwand, Treffer werden angesprungen
      if (whiteboard) return setFindRequest((n) => n + 1)
      setSidebar(true)
      setSideTab('layers')
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLInputElement>(`input[aria-label="${CSS.escape(t('Search layers'))}"]`)
        el?.focus()
        el?.select()
      })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // Änderungen nacheinander speichern, keine geht verloren, auch wenn schnell hintereinander gezogen wird
  const queue = useRef(Promise.resolve())
  useEffect(() => {
    if (view && !view.current) return
    if (view) serverVersion.current = Math.max(serverVersion.current, view.version)
  }, [view?.version])
  /** Gespeichert (Leinwand oder Board-Editor): Stand übernehmen; wurde zusammengeführt, verständlich sagen, was galt */
  const saved = (v: DesignView) => {
    serverVersion.current = Math.max(serverVersion.current, v.version)
    if (v.merge) reportMerge(v.merge)
    const { merge: _merge, ...plain } = v
    setView(plain)
  }
  const change = (c: DesignChange, note: string, select?: (v: DesignView) => string | null) => {
    inflight.current++
    queue.current = queue.current.then(async () => {
      setBusy(true)
      try {
        const v = await invoke('hub.design.change', artifactId, c.amend && c.baseVersion === undefined ? { ...c, baseVersion: serverVersion.current } : c, note)
        saved(v)
        const next = select?.(v)
        if (next) setCurrent(next)
      } catch (e) {
        toast.error(friendlyError(e))
        // Optimistisch gezeigte Änderung verwerfen: Stand vom Server holen
        const fresh = await invoke('hub.design.get', artifactId, atVersion, asDraft).catch(() => null)
        if (fresh) setView(fresh)
      } finally {
        setBusy(false)
        inflight.current--
        resume()
      }
    })
    return queue.current
  }

  // Verschieben innerhalb der eigenen Gruppe, in der Reihenfolge, die die Liste zeigt
  const neighbour = (b: DesignBoard, dir: -1 | 1): DesignBoard | null => {
    const i = flat.findIndex((x) => x.id === b.id)
    const n = flat[i + dir]
    return n && n.group === b.group ? n : null
  }
  const move = (b: DesignBoard, dir: -1 | 1) => {
    const n = neighbour(b, dir)
    if (!n) return
    const ids = flat.map((x) => x.id)
    const i = ids.indexOf(b.id)
    ;[ids[i], ids[i + dir]] = [ids[i + dir], ids[i]]
    void change({ order: ids }, t('Board “{name}” moved', { name: b.name }))
  }

  /** Lage auf der Leinwand: beim ersten Ziehen bekommen alle Boards der Gruppe feste Positionen, sonst springen die übrigen. */
  /** Boards verschieben, dabei die Elemente der Leinwand mit (nextNotes) – immer eine Änderung, eine Version */
  const place = (moves: { id: string; x: number; y: number }[], nextNotes?: DesignNote[]) => {
    const update = new Map(moves.map((m) => [m.id, m]))
    for (const b of pageBoards) if (b.x === undefined && !update.has(b.id)) update.set(b.id, { id: b.id, ...layout.get(b.id)! })
    const all = nextNotes && notesWithPage(nextNotes)
    // Sofort zeigen, gespeichert wird im Hintergrund
    setView((v) => v && { ...v, manifest: { ...v.manifest, ...(all ? { notes: all } : {}), boards: v.manifest.boards.map((b) => (update.has(b.id) ? { ...b, x: update.get(b.id)!.x, y: update.get(b.id)!.y } : b)) } })
    void change({ update: [...update.values()], ...(all ? { notes: all } : {}), amend: true }, t('Arrangement changed'))
  }
  /** Elemente dieser Leinwand ersetzen, die der anderen Leinwände bleiben */
  const notesWithPage = (next: DesignNote[]) => {
    const group = pageGroup?.group ?? null
    return [...notes.filter((n) => pageKey(n.group) !== pageKey(group)), ...next.map((n) => ({ ...n, group }))]
  }
  /** Zeichenfläche aufgezogen: leeres Board genau dort; Boards ohne feste Lage bleiben, wo sie gerade stehen */
  const drawBoard = (box: { x: number; y: number; width: number; height: number }) => {
    const taken = new Set(boards.map((b) => b.name))
    let i = 1
    while (taken.has(t('Artboard {n}', { n: i }))) i++
    const name = t('Artboard {n}', { n: i })
    const group = pageGroup?.group ?? null
    const pin = pageBoards.filter((b) => b.x === undefined).map((b) => ({ id: b.id, ...layout.get(b.id)! }))
    const last = pageBoards[pageBoards.length - 1]
    void change(
      { add: [{ name, group, html: blankBoard(name), ...box, after: last?.id }], ...(pin.length ? { update: pin } : {}) },
      t('Artboard “{name}” drawn', { name }),
      (v) => v.manifest.boards.find((b) => b.name === name)?.id ?? null
    )
  }
  /** ⌘G: Boards und Elemente zu einer Gruppe (cluster) zusammenfassen bzw. die Gruppe auflösen – eine Version */
  const cluster = (items: { boards: string[]; notes: string[] }, id: string | null) => {
    const ns = new Set(items.notes)
    const bs = new Set(items.boards)
    const all = notes.map((n) => {
      if (!ns.has(n.id)) return n
      const { cluster: _old, ...rest } = n
      return id ? { ...rest, cluster: id } : rest
    })
    setView((v) => v && { ...v, manifest: { ...v.manifest, notes: all, boards: v.manifest.boards.map((b) => {
      if (!bs.has(b.id)) return b
      const { cluster: _old, ...rest } = b
      return id ? { ...rest, cluster: id } : rest
    }) } })
    void change(
      { ...(ns.size ? { notes: all } : {}), ...(bs.size ? { update: items.boards.map((b) => ({ id: b, cluster: id })) } : {}), amend: true },
      id ? t('Grouped') : t('Group dissolved')
    )
  }
  const setNotes = (next: DesignNote[]) => {
    const all = notesWithPage(next)
    setView((v) => v && { ...v, manifest: { ...v.manifest, notes: all } })
    void change({ notes: all, amend: true }, t('Notes changed'))
  }

  const showBoard = (b: DesignBoard) => {
    setCurrent(b.id)
    if (slides) return
    setPage(pageKey(b.group))
    setSel({ kind: 'board', id: b.id })
    setFocus((f) => ({ id: b.id, n: (f?.n ?? 0) + 1 }))
  }

  // Verweis auf ein Board (aus dem Verlauf): anspringen, sobald das Design geladen ist
  const boardsLoaded = !!view
  useEffect(() => {
    if (!showRequest || !boardsLoaded) return
    const b = boards.find((x) => x.id === showRequest.id)
    if (b) showBoard(b)
  }, [showRequest?.id, showRequest?.n, boardsLoaded]) // eslint-disable-line react-hooks/exhaustive-deps

  const askChat = (ctx: ChatContext) =>
    void chatAboutDesign(store, artifactId, ctx).then(
      (to) => toast.success(to === 'thread' ? t('Attached in the design’s thread. Add what you want.') : t('Attached in the project chat. Add what you want.')),
      (e) => toast.error(friendlyError(e))
    )
  const boardRef = (b: DesignBoard) =>
    `Design "${(view?.title ?? '')}" (artifact_id ${artifactId}, version ${(view?.version ?? 0)}${view?.current ? '' : ', older version'}), board "${b.name}" (board_id ${b.id}, ${b.width}×${b.height} px)`
  const askBoard = (b: DesignBoard) =>
    askChat({ label: `${(view?.title ?? '')} · ${b.name}`, content: `${boardRef(b)}.\nRead the content with design_read (board_id ${b.id}); change it with design_set_board.` })
  const askElement = (b: DesignBoard, el: { id: string; label: string; html: string | null }) => {
    const html = el.html ?? ''
    askChat({
      label: `${(view?.title ?? '')} · ${b.name} · ${el.label}`,
      content: `${boardRef(b)}.\n${el.id.includes(',') ? `Selected elements (data-ls-id): ${el.id}` : `Selected element: ${el.label} (data-ls-id="${el.id}")`}.\n${
        html ? `HTML of the ${el.id.includes(',') ? 'elements' : 'element'}${html.length > 8000 ? ' (truncated)' : ''}:\n${html.slice(0, 8000)}\n` : ''
      }Change it with design_set_board; read design_read first so nothing else gets lost.`
    })
  }

  /** Ältere Versionen: nur ansehen, besprechen, exportieren */
  const boardMenuFor = (b: DesignBoard): MenuEntry[] =>
    view?.current ? boardMenu(b) : boardMenu(b).filter((e) => 'id' in e && (e.id === 'open' || e.id === 'chat' || e.id === 'png'))
  const boardMenu = (b: DesignBoard): MenuEntry[] => [
    { id: 'open', label: t('Open'), icon: <Maximize2 size={14} />, onSelect: () => leaveEditor(() => setOpen(b.id)) },
    { id: 'chat', label: t('Discuss in chat'), icon: <MessagesSquare size={14} />, onSelect: () => askBoard(b) },
    {
      id: 'png',
      label: t('Export as PNG'),
      icon: <FileImage size={14} />,
      onSelect: () =>
        void invoke('hub.design.exportBoard', artifactId, b.id, view?.version).then(
          (p) => p && toast.success(t('“{name}” exported as PNG', { name: b.name })),
          (e) => toast.error(friendlyError(e))
        )
    },
    { kind: 'label', label: t('Play') },
    {
      id: 'interactive',
      label: t('Prototype (clickable)'),
      description: t('Clicks go to the page, links to other boards jump there'),
      icon: <MousePointerClick size={14} />,
      checked: !!b.interactive,
      onSelect: () => void change({ update: [{ id: b.id, interactive: !b.interactive }] }, b.interactive ? t('“{name}” no longer a prototype', { name: b.name }) : t('“{name}” as a prototype', { name: b.name }))
    },
    {
      id: 'fill',
      label: t('Fills the window'),
      description: t('For responsive pages: full window size instead of fitted'),
      icon: <Expand size={14} />,
      checked: !!b.fill,
      onSelect: () => void change({ update: [{ id: b.id, fill: !b.fill }] }, b.fill ? t('“{name}” fitted', { name: b.name }) : t('“{name}” fills the window', { name: b.name }))
    },
    { kind: 'separator' },
    { id: 'rename', label: t('Rename'), icon: <Pencil size={14} />, onSelect: () => setRenaming(b.id) },
    { id: 'group', label: slides ? t('Move to section …') : t('Move to canvas …'), icon: <FolderInput size={14} />, onSelect: () => setDialog({ kind: 'group', board: b }) },
    {
      id: 'dup',
      label: t('Duplicate'),
      icon: <Copy size={14} />,
      onSelect: () => void change({ duplicate: [{ id: b.id }] }, t('Board “{name}” duplicated', { name: b.name }), (v) => v.manifest.boards[v.manifest.boards.findIndex((x) => x.id === b.id) + 1]?.id ?? null)
    },
    {
      id: 'variant',
      label: t('Duplicate as variant'),
      description: t('The draft stays, the copy sits next to it for further work'),
      icon: <CopyPlus size={14} />,
      onSelect: () => {
        // Variant suffix in either language (names are stored as created)
        const variant = / – (?:Variante|Variant) \d+$/
        const base = b.name.replace(variant, '')
        const n = (view?.manifest.boards ?? []).filter((x) => x.name === base || (variant.test(x.name) && x.name.replace(variant, '') === base)).length + 1
        void change({ duplicate: [{ id: b.id, name: t('{base} – Variant {n}', { base, n }) }] }, t('Variant {n} of “{base}” created', { n, base }), (v) => v.manifest.boards[v.manifest.boards.findIndex((x) => x.id === b.id) + 1]?.id ?? null)
      }
    },
    { kind: 'separator' },
    {
      id: 'copyProps',
      label: t('Copy properties'),
      description: t('Size, prototype and “Fills the window”'),
      icon: <ClipboardCopy size={14} />,
      onSelect: () => {
        copiedProps = { width: b.width, height: b.height, fill: !!b.fill, interactive: !!b.interactive }
        toast.success(t('Properties of “{name}” copied', { name: b.name }))
      }
    },
    {
      id: 'pasteProps',
      label: t('Paste properties'),
      icon: <ClipboardPaste size={14} />,
      disabled: copiedProps ? false : t('First use “Copy properties” on a board'),
      onSelect: () => copiedProps && void change({ update: [{ id: b.id, ...copiedProps }] }, t('Properties applied to “{name}”', { name: b.name }))
    },
    {
      id: 'lock',
      label: t('Locked'),
      description: t('Can’t be dragged or deleted on the canvas'),
      icon: <Lock size={14} />,
      checked: !!b.locked,
      onSelect: () => void change({ update: [{ id: b.id, locked: !b.locked }] }, b.locked ? t('“{name}” unlocked', { name: b.name }) : t('“{name}” locked', { name: b.name }))
    },
    {
      id: 'cover',
      label: t('Use as thumbnail'),
      description: t('This board shows the thumbnail in the library'),
      icon: <ImageIcon size={14} />,
      checked: !!b.cover,
      onSelect: () => void change({ update: [{ id: b.id, cover: !b.cover }] }, b.cover ? t('Thumbnail reset') : t('“{name}” as thumbnail', { name: b.name }))
    },
    { kind: 'separator' },
    { id: 'up', label: t('Move up'), icon: <ArrowUp size={14} />, disabled: !neighbour(b, -1), onSelect: () => move(b, -1) },
    { id: 'down', label: t('Move down'), icon: <ArrowDown size={14} />, disabled: !neighbour(b, 1), onSelect: () => move(b, 1) },
    { kind: 'separator' },
    {
      id: 'del',
      label: t('Delete'),
      icon: <Trash2 size={14} />,
      danger: true,
      disabled: b.locked ? t('Locked, unlock it first') : boards.length < 2 ? t('The last board stays') : false,
      onSelect: async () => {
        if (!(await confirmDialog(t('Remove “{name}” from the design? Older versions keep the board.', { name: b.name }), { title: t('Delete board'), confirmLabel: t('Delete'), danger: true }))) return
        if (open === b.id) setOpen(null)
        void change({ remove: [b.id] }, t('Board “{name}” deleted', { name: b.name }))
      }
    }
  ]

  if (err) return <div className="m-auto px-6 text-center text-[13px] text-muted">{err}</div>
  if (!view || (!flat.length && !whiteboard))
    return (
      <div className="m-auto">
        <Spinner />
      </div>
    )
  const pageLike = designOpensAsPage(view)
  if (pageLike && (choice ?? 'page') === 'page' && flat[0]) {
    const b = flat[0]
    // Entwurf: die Seite selbst (mit Kommentar-Pins); Design mit einer Seite: deren Board
    const url = view.draft ? pageUrl : `leitstand-artifact://${artifactId}/${view.current ? '' : `@v${view.version}/`}boards/${b.id}.html`
    if (!url)
      return (
        <div className="m-auto">
          <Spinner />
        </div>
      )
    return (
      <PageWithPins
        key={`${artifactId}@${view.version}`}
        artifact={{ id: artifactId, version: view.version, title: view.title }}
        hasThread={!!hasThread}
        url={url}
        pins={!!view.draft && (view.current || view.locked === 'commenter')}
        onCanvas={() => setChoice('canvas')}
        // Design mit einer Seite: dessen Board-Kommentare stehen auf der Leinwand – Anzahl am Knopf
        canvasComments={view.draft ? 0 : comments.all.filter((c) => c.pin?.board === b.id && !c.parentId && !c.resolvedAt).length}
      />
    )
  }

  // Leinwand: das Board wird an Ort und Stelle bearbeitet; Folien und alte Versionen öffnen die eigene Ansicht
  const inPlace = !!openBoard && !slides && view.current
  // Das bearbeitete Board liegt auf der gezeigten Leinwand; sonst (Leinwand gewechselt) endet das Bearbeiten
  const onPage = !!openBoard && pageBoards.some((b) => b.id === openBoard.id)
  const stopEdit = () => {
    const id = open
    leaveEditor(() => {
      if (openRef.current !== id) return // inzwischen ein anderes Board geöffnet
      if (id) setSel({ kind: 'board', id })
      setOpen(null)
      setOpenAt(null)
    })
  }
  stopEditRef.current = stopEdit
  const activeId = openBoard?.id ?? (slides ? currentBoard?.id : sel?.kind === 'board' ? sel.id : null)
  const activeBoard = boards.find((b) => b.id === activeId) ?? null
  const selNote = sel?.kind === 'note' ? pageNotes.find((n) => n.id === sel.id) ?? null : null
  const srcOf = (b: DesignBoard) => `leitstand-artifact://${artifactId}/${view.current ? '' : `@v${view.version}/`}boards/${b.id}.html?v=${view.version}`

  // Ebenen: Leinwände → Boards → Notizen; die Suche filtert nach Namen, Gruppe und Text der Notizen
  const pickNote = (n: DesignNote) => {
    setPage(pageKey(n.group))
    setSel({ kind: 'note', id: n.id })
    setFocus((f) => ({ id: n.id, n: (f?.n ?? 0) + 1 }))
  }
  // Im geöffneten Board gibt es kein Suchfeld: dort immer die ganze Liste
  const q = open ? '' : query
  // Whiteboard ohne Boards: eine Leinwand „Allgemein“, damit die Elemente in den Ebenen stehen
  const layerGroups = whiteboard && !groups.length ? [{ group: null, boards: [] as DesignBoard[] }] : groups
  const visibleGroups = layerGroups
    .map((g) => ({
      ...g,
      boards: g.boards.filter((b) => matches(q, b.name, b.id, g.group)),
      notes: slides || open ? [] : notes.filter((n) => pageKey(n.group) === pageKey(g.group))
    }))
    .filter((g) => g.boards.length || g.notes.some((n) => matches(q, n.text, layerName(n))))
  const boardsList = (
    <div ref={layersScroll} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
      {whiteboard && !pageNotes.length && <p className="m-0 px-2 py-3 text-[12.5px] text-muted">{t('No elements yet.')}</p>}
      {visibleGroups.length === 0 && !(whiteboard && !pageNotes.length) && <p className="m-0 px-2 py-3 text-[12.5px] text-muted">{t('No layer matches “{query}”.', { query: q.trim() })}</p>}
      {visibleGroups.map((g) => (
        <div key={pageKey(g.group)} className="mb-1.5">
          {g.group && <div className="truncate px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-faint uppercase">{g.group}</div>}
          {g.boards.map((b) => (
            <Fragment key={b.id}>
            <div className={`group/board flex h-8 items-center rounded-md pr-1 pl-2 ${b.id === activeId ? 'bg-hover text-ink' : 'text-text2 hover:bg-hover'}`}>
              {renaming === b.id ? (
                <input
                  autoFocus
                  defaultValue={b.name}
                  aria-label={t('New name')}
                  className="h-6 min-w-0 flex-1 rounded border border-line2 bg-surface px-1.5 text-[13px] outline-none"
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setRenaming(null)
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                  onBlur={(e) => {
                    const name = e.currentTarget.value.trim()
                    setRenaming(null)
                    if (name && name !== b.name) void change({ update: [{ id: b.id, name }] }, t('Board “{old}” renamed to “{name}”', { old: b.name, name }))
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left text-[13px]"
                  onClick={() =>
                    inPlace
                      ? open !== b.id && leaveEditor(() => { setOpen(null); setOpenAt(null); showBoard(b) })
                      : open ? open !== b.id && leaveEditor(() => setOpen(b.id)) : showBoard(b)
                  }
                  onDoubleClick={() => !open && setOpen(b.id)}
                  aria-current={b.id === activeId ? 'page' : undefined}
                >
                  {b.name}
                </button>
              )}
              {b.cluster && <Group size={12} className="mr-1 flex-none text-faint" aria-label={t('In a group')} />}
              <MenuButton
                label={t('Actions for {title}', { title: b.name })}
                placement="bottom-end"
                width={210}
                items={() => boardMenuFor(b)}
                className="flex h-6 w-6 flex-none items-center justify-center rounded text-muted opacity-0 group-hover/board:opacity-100 hover:bg-raised hover:text-ink focus-visible:opacity-100 aria-expanded:opacity-100"
              >
                <MoreHorizontal size={14} />
              </MenuButton>
            </div>
            {/* Elemente des bearbeiteten Boards: der Editor hängt seinen Baum hier ein */}
            {inPlace && b.id === open && <div ref={slotRef.layers} className="mb-1 ml-3 border-l border-line-soft pl-0.5" />}
            </Fragment>
          ))}
          <NoteLayers notes={g.notes} query={q} onPick={pickNote} scrollRef={layersScroll} boardsIn={(c) => g.boards.filter((b) => b.cluster === c).length} />
        </div>
      ))}
    </div>
  )
  const layersPanel = (
    <>
      <LayerSearch value={query} onChange={setQuery} />
      {boardsList}
    </>
  )

  const boardTweaks = (
    <BoardTweaks board={activeBoard} editable={view.current} onChange={(update, note) => activeBoard && void change({ update: [{ id: activeBoard.id, ...update }] }, note)} />
  )
  const sidebarToggle = (
    <IconButton label={sidebar ? t('Hide sidebar') : t('Show sidebar')} onClick={() => setSidebar((s) => !s)}>
      <PanelLeft size={15} />
    </IconButton>
  )
  const trailing = (
    <>
    {view.current && <CollabPresence projectId={view.projectId} docKey={`design:${artifactId}`} />}
    {view.locked && <ArtifactLockChip role={view.locked} kind="design" />}
    {!slides && !whiteboard && (
      <IconButton label={t('Play (⌘↩)')} onClick={playFrom}>
        <Play size={15} />
      </IconButton>
    )}
    <MenuButton
      label={t('View', undefined, 'display')}
      placement="bottom-end"
      width={230}
      className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink"
      items={
        whiteboard
          ? [
              { id: 'resolved', label: t('Show resolved comments'), icon: <CheckCheck size={14} />, checked: showResolved, onSelect: () => setShowResolved((v) => !v) },
              { kind: 'separator' },
              downloadMenuEntry({ id: artifactId, kind: 'html', isDesign: !view.draft }, view.current ? undefined : view.version)!
            ]
          : [
              { kind: 'label', label: t('View', undefined, 'display') },
              ...(pageLike
                ? [{ id: 'page', label: t('Page'), description: t('Full width and scrollable, like in Claude'), icon: <FileText size={14} />, checked: false, onSelect: () => leaveEditor(() => { setOpen(null); setOpenAt(null); setChoice('page') }) }]
                : []),
              { id: 'canvas', label: t('Canvas'), description: t('Boards of a group side by side'), icon: <LayoutGrid size={14} />, checked: !slides, disabled: !view.current, onSelect: () => slides && void change({ mode: 'canvas' }, t('As canvas')) },
              { id: 'slides', label: t('Slides'), description: t('One after another, ready to present'), icon: <Presentation size={14} />, checked: slides, disabled: !view.current, onSelect: () => !slides && void change({ mode: 'slides' }, t('As slides')) },
              { kind: 'separator' },
              { id: 'resolved', label: t('Show resolved comments'), icon: <CheckCheck size={14} />, checked: showResolved, onSelect: () => setShowResolved((v) => !v) },
              { kind: 'separator' },
              downloadMenuEntry({ id: artifactId, kind: 'html', isDesign: !view.draft }, view.current ? undefined : view.version)!,
              { kind: 'separator' },
              { id: 'add', label: t('Add board …'), icon: <Plus size={14} />, disabled: !view.current, onSelect: () => setDialog({ kind: 'add' }) },
              // Nur für eine einzelne Seite (z. B. ein als HTML gebautes Whiteboard), nicht für mehrseitige App-Designs
              ...(view.draft || view.manifest.boards.length === 1 ? [{
                id: 'to-whiteboard',
                label: t('Convert to whiteboard'),
                description: t('Cards and sections of the page become notes and sections; the page stays in earlier versions'),
                icon: <Shapes size={14} />,
                disabled: !view.current,
                onSelect: () =>
                  void convertToWhiteboard(view).then((r) => {
                    if (r.current) setView(r.current)
                    if (!r.view) return r.failed ? toast.error(r.reason ?? t('Conversion failed')) : toast.info(r.reason ?? t('Not converted'))
                    setView(r.view)
                    toast.success(t('Converted to a whiteboard'))
                  })
              }] : [])
            ]
      }
    >
      <MoreHorizontal size={15} />
    </MenuButton>
    </>
  )
  const pagePicker = slides || whiteboard ? (
    <span className="truncate px-1 text-[13px] font-medium text-ink">{view.title}</span>
  ) : (
    <MenuButton
      label={t('Choose canvas')}
      width={240}
      items={() =>
        groups.map((g) => ({ id: pageKey(g.group), label: pageName(g.group), hint: String(g.boards.length), checked: g === pageGroup, onSelect: () => { setPage(pageKey(g.group)); setSel(null) } }))
      }
      className="flex h-7 min-w-0 items-center gap-1 rounded-md px-2 text-[13px] font-medium text-ink hover:bg-hover"
    >
      <span className="truncate">{pageName(pageGroup?.group ?? null)}</span>
      <ChevronDown size={13} className="flex-none text-muted" />
    </MenuButton>
  )
  const addRef = openBoard ?? currentBoard ?? flat[0]

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1"
      onPointerDownCapture={() => (holdPointer.current = true)}
      onFocusCapture={(e) => isTextField(e.target) && (holdText.current = true)}
      onBlurCapture={(e) => {
        if (!isTextField(e.target)) return
        holdText.current = false
        // Erst nach dem Speichern der Eingabe (onDone beim Verlassen) übernehmen
        setTimeout(resume, 0)
      }}
    >
      {comments.drafts > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-16 z-30 flex justify-center">
          <DraftsBar artifactId={artifactId} count={comments.drafts} sendTo={SEND_TO} onSent={comments.reload} />
        </div>
      )}
      {sidebar && (!openBoard || inPlace) && (
        <aside className="flex w-[288px] flex-none flex-col border-r border-line-soft" aria-label={t('Boards')}>
          <SideTabs
            tab={sideTab}
            onTab={setSideTab}
          />
          <div className="flex h-8 flex-none items-center pr-1.5 pl-3 text-[11.5px] text-faint">
            <span className="flex-1 truncate">
              {whiteboard ? `${t('Elements')} · ${pageNotes.length}` : `${slides ? t('Slides') : t('Boards')} · ${boards.length}`}
              {busy && ` · ${t('saving …')}`}
              {!view.current && ` · ${t('v{version}, view only', { version: view.version })}`}
            </span>
            {view.current && !whiteboard && (
              <IconButton label={t('Add board')} onClick={() => setDialog({ kind: 'add' })}>
                <Plus size={14} />
              </IconButton>
            )}
          </div>
          {sideTab === 'layers' && layersPanel}
          {inPlace ? (
            <div ref={slotRef.panel} className={sideTab === 'layers' ? 'hidden' : 'flex min-h-0 flex-1 flex-col overflow-y-auto'} />
          ) : (
            <>
              {sideTab === 'props' && (selNote && (selNote.kind === 'shape' || selNote.kind === 'drawing') ? (
                <ShapeProps note={selNote} editable={view.current} onChange={(patch) => setNotes(pageNotes.map((n) => (n.id === selNote.id ? { ...n, ...patch } : n)))} />
              ) : (
                boardTweaks
              ))}
              {sideTab === 'code' && <BoardCode key={`${activeBoard?.id}@${view.version}`} artifactId={artifactId} board={activeBoard} version={view.current ? undefined : view.version} />}
              {sideTab === 'tweaks' && (
                <p className="m-0 px-3 py-3 text-[12.5px] text-muted">{t('Double-click a board to change its tweaks (colors, spacing and fonts as variables).')}</p>
              )}
            </>
          )}
        </aside>
      )}
      {openBoard && !inPlace ? (
        <BoardEditor
          key={openBoard.id}
          artifactId={artifactId}
          view={view}
          board={openBoard}
          boardsPanel={boardsList}
          leading={sidebarToggle}
          trailing={trailing}
          backLabel={slides ? t('Slides') : pageName(openBoard.group)}
          allBoards={boards}
          guard={leaveGuard}
          comments={comments.all}
          numbers={comments.numbers}
          showResolved={showResolved}
          sendTo={SEND_TO}
          onCommentsChanged={comments.reload}
          onAskChat={(el) => askElement(openBoard, el)}
          onComment={(x, y, text, anchor, target, draft) => onComment(openBoard.id, x, y, text, anchor, target, draft)}
          onBack={() => {
            if (!slides) {
              setPage(pageKey(openBoard.group))
              setSel({ kind: 'board', id: openBoard.id })
            } else setCurrent(openBoard.id)
            setOpen(null)
          }}
          onSaved={saved}
        />
      ) : slides ? (
        <DesignSlides boards={flat} srcOf={srcOf} current={currentBoard?.id ?? null} onCurrent={setCurrent} onOpen={setOpen} leading={<>{sidebarToggle}{pagePicker}</>} trailing={trailing} />
      ) : (
        <DesignCanvas
          key={pageKey(pageGroup?.group ?? null)}
          artifactId={artifactId}
          version={view.version}
          current={view.current}
          commentable={view.current || view.locked === 'commenter'}
          boards={pageBoards}
          positions={layout}
          notes={pageNotes}
          selected={sel}
          focus={focus}
          whiteboard={whiteboard}
          findRequest={findRequest}
          onAddBoard={view.current && !whiteboard ? () => setDialog({ kind: 'add' }) : undefined}
          onDrawBoard={view.current && !whiteboard ? drawBoard : undefined}
          onCluster={view.current ? cluster : undefined}
          leading={<>{sidebarToggle}{pagePicker}</>}
          trailing={trailing}
          onSelect={(s) => {
            setSel(s)
            if (s?.kind === 'board') setCurrent(s.id)
          }}
          onOpen={(id, at) =>
            leaveEditor(() => {
              setOpenAt(at ?? null)
              setOpen(id)
            // zum Bearbeiten auf das Board zoomen
              setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }))
            })
          }
          editBoard={inPlace && onPage ? open : null}
          toolbarSlot={slotRef.toolbar}
          stageSlot={slotRef.stage}
          onStopEdit={stopEdit}
          boardMenu={(b) => boardMenuFor(b)}
          onMove={place}
          onArrange={place}
          onNotes={setNotes}
          comments={comments.all}
          numbers={comments.numbers}
          showResolved={showResolved}
          sendTo={SEND_TO}
          onCommentsChanged={comments.reload}
          onComment={(board, x, y, text, draft, anchor, target) => onComment(board, x, y, text, anchor ?? null, target ?? null, draft)}
        />
      )}
      {inPlace && onPage && openBoard && slotEls.toolbar?.isConnected && slotEls.stage?.isConnected && (
        <BoardEditor
          key={openBoard.id}
          artifactId={artifactId}
          view={view}
          board={openBoard}
          boardsPanel={null}
          leading={null}
          trailing={null}
          backLabel=""
          guard={leaveGuard}
          comments={comments.all}
          numbers={comments.numbers}
          showResolved={showResolved}
          sendTo={SEND_TO}
          onCommentsChanged={comments.reload}
          onAskChat={(el) => askElement(openBoard, el)}
          onComment={(x, y, text, anchor, target, draft) => onComment(openBoard.id, x, y, text, anchor, target, draft)}
          onBack={() => {
            setSel({ kind: 'board', id: openBoard.id })
            setOpen(null)
            setOpenAt(null)
          }}
          onSaved={saved}
          slots={{
            toolbar: slotEls.toolbar,
            stage: slotEls.stage,
            layers: sidebar && sideTab === 'layers' && slotEls.layers?.isConnected ? slotEls.layers : spare.layers,
            panel: sidebar && slotEls.panel?.isConnected ? slotEls.panel : spare.panel
          }}
          panelTab={sideTab === 'code' ? 'code' : sideTab === 'tweaks' ? 'vars' : 'props'}
          boardProps={boardTweaks}
          startAt={openAt}
          allBoards={boards}
        />
      )}
      {playing !== null && (
        <DesignPlayer
          boards={flat}
          start={playing}
          srcOf={srcOf}
          onClose={(i) => {
            setPlaying(null)
            const b = flat[i]
            if (b && !open) {
              if (!slides) {
                setPage(pageKey(b.group))
                setSel({ kind: 'board', id: b.id })
              }
              setCurrent(b.id)
            }
          }}
        />
      )}
      {dialog?.kind === 'add' && addRef && (
        <AddBoardDialog
          artifactId={artifactId}
          groups={groupNames}
          defaultGroup={slides ? addRef.group : (pageGroup?.group ?? null)}
          onClose={() => setDialog(null)}
          onBlank={(name, group) => {
            const same = boards.filter((b) => b.group === group)
            const last = same[same.length - 1]
            void change(
              {
                add: [{ name, group, html: blankBoard(name), width: addRef.width, height: addRef.height, after: (last ?? addRef).id }]
              },
              t('Empty board “{name}” created', { name }),
              (v) => v.manifest.boards[v.manifest.boards.findIndex((x) => x.id === (last ?? addRef).id) + 1]?.id ?? null
            )
          }}
        />
      )}
      {dialog?.kind === 'group' && (
        <GroupDialog
          board={dialog.board}
          groups={groupNames}
          onClose={() => setDialog(null)}
          onSave={(group) => void change({ update: [{ id: dialog.board.id, group }] }, t('Board “{name}” moved to “{group}”', { name: dialog.board.name, group: group ?? t('General') }))}
        />
      )}
    </div>
  )
}

function GroupField({ value, onChange, groups }: { value: string; onChange: (v: string) => void; groups: string[] }) {
  return <Combobox value={value} onChange={onChange} suggestions={groups.map((g) => ({ value: g, label: g }))} label={t('Group')} placeholder={t('No group')} />
}

function GroupDialog({ board, groups, onClose, onSave }: { board: DesignBoard; groups: string[]; onClose: () => void; onSave: (group: string | null) => void }) {
  const [group, setGroup] = useState(board.group ?? '')
  return (
    <Modal
      title={t('Group for “{name}”', { name: board.name })}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onSave(group.trim() || null)
              onClose()
            }}
          >
            {t('Save')}
          </Button>
        </>
      }
    >
      <Field label={t('Group')} hint={t('Leave empty for “no group”. Groups sort pages by topic, e.g. onboarding or settings.')}>
        <GroupField value={group} onChange={setGroup} groups={groups} />
      </Field>
    </Modal>
  )
}

/** Neue Seite: geht als Auftrag an den Thread des Designs bzw. den Projekt-Chat – die Harness baut sie im Stil der übrigen. */
const blankBoard = (name: string) =>
  `<!DOCTYPE html>\n<html lang="${getLocale()}"><head><meta charset="utf-8"><title>${name.replace(/[<&]/g, '')}</title><style>body{margin:0;font:16px/1.5 -apple-system,system-ui,sans-serif}</style></head><body></body></html>\n`

function AddBoardDialog({
  artifactId,
  groups,
  defaultGroup,
  onClose,
  onBlank
}: {
  artifactId: string
  groups: string[]
  defaultGroup: string | null
  onClose: () => void
  onBlank: (name: string, group: string | null) => void
}) {
  const [name, setName] = useState('')
  const [group, setGroup] = useState(defaultGroup ?? '')
  const [brief, setBrief] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    setBusy(true)
    try {
      const c = await invoke('hub.design.requestBoard', artifactId, { name, group: group.trim() || null, brief })
      if (c.error) toast.error(c.error)
      else toast.success(t('Request for “{name}” is on its way', { name: name.trim() }))
      onClose()
    } catch (e) {
      toast.error(friendlyError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={t('Add page')}
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            disabled={!name.trim() || busy}
            onClick={() => {
              onBlank(name.trim(), group.trim() || null)
              onClose()
            }}
          >
            {t('Create empty')}
          </Button>
          <Button variant="primary" disabled={!name.trim() || !brief.trim() || busy} onClick={() => void send()}>
            {t('Let the harness build it')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[13px] text-muted">{t('“Create empty” creates the page right away. “Let the harness build it” sends the request to the thread that built the design (otherwise to the project chat); the page is made in the same style.')}</p>
        <Field label={t('Name')}>
          <input autoFocus className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('e.g. Sign-up')} />
        </Field>
        <Field label={t('Group')}>
          <GroupField value={group} onChange={setGroup} groups={groups} />
        </Field>
        <Field label={t('What should be on it?')}>
          <textarea className={textareaCls} rows={4} maxLength={3500} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder={t('Content, purpose, specifics …')} />
        </Field>
      </div>
    </Modal>
  )
}
