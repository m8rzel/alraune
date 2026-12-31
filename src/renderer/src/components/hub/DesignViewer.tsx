import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { convertToWhiteboard } from '../../lib/htmlToWhiteboard'
import { downloadMenuEntry } from './downloadMenu'
import { overlayOpen } from '../../lib/keys'
import { ArrowDown, ArrowUp, CheckCheck, ChevronDown, Copy, CopyPlus, Expand, FileImage, FileText, FolderInput, LayoutGrid, Maximize2, MessagesSquare, MoreHorizontal, MousePointerClick, PanelLeft, Pencil, Play, Plus, Presentation, Shapes, Trash2, ClipboardCopy, ClipboardPaste, Lock, Group, Image as ImageIcon } from 'lucide-react'
import { designGroups, designLayout, designOpensAsPage, designOverviewLayout, type DesignBoard, type DesignChange, type DesignMergeInfo, type DesignNote, type DesignView } from '@shared/api/hub'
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
import { ZoomFrame } from '../ZoomFrame'
import { CollabPresence } from './CollabPresence'
import { ArtifactLockChip, useArtifactLock } from '../share/ArtifactRights'
import { getLocale, t } from '@shared/i18n'

/**
 * Notice after merging with a concurrent change: silent as long as nothing collides; otherwise which
 * element is affected and which version applies (rules: docs/CRYPTO.md, "Simultaneous editing").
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

/** Canvas key of a group (no group = "General") */
const pageKey = (g: string | null) => g ?? ''

const pageName = (g: string | null) => g ?? t('General')
/** Last selected view per artifact (page or canvas), while the app is running */
const viewChoice = new Map<string, 'page' | 'canvas'>()
/** "Copy properties" applies across designs until the app restarts */
let copiedProps: { width: number; height: number; fill: boolean; interactive: boolean } | null = null

/**
 * Design with multiple boards as in Claude Design: one canvas per group with all its boards side by side,
 * notes and headings; a board opened large is the editor (layers, properties). Slides run one after
 * another. Every change is a version; a harness can also write new content.
 */

export function DesignViewer({
  artifactId,
  version,
  atVersion,
  hasThread,
  asDraft,
  remote = false,
  showBoard: showRequest
}: {
  artifactId: string
  version: number
  atVersion?: number
  hasThread?: boolean
  /** Old HTML draft: show it as one page, the first change converts it */
  asDraft?: boolean
  /** Design on another computer (give atVersion): look, zoom and play; editing, comments and export stay over there */
  remote?: boolean
  /** Jump to a board (reference from the history); n counts up so the same reference jumps again. */
  showBoard?: { id: string; n: number }
}) {
  const [view, setView] = useState<DesignView | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [choice, setChoiceState] = useState<'page' | 'canvas' | null>(() => viewChoice.get(artifactId) ?? null)
  const setChoice = (c: 'page' | 'canvas') => {
    viewChoice.set(artifactId, c)
    setChoiceState(c)
  }
  /** Address of a draft's page (the protocol injects the comment pins there) */
  const [pageUrl, setPageUrl] = useState<string | null>(null)
  const isDraft = !!view?.draft
  // Different artifact in the same viewer: its selected view and address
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
  const [open, setOpenState] = useState<string | null>(null)
  /** There is no editor for a design on another computer: a board opens large, with Back and Next */
  const setOpen = (id: string | null) => (remote && id ? setPlaying(Math.max(0, flat.findIndex((b) => b.id === id))) : setOpenState(id))
  /** Position of the double click in the board: the editor selects the element there right away */
  const openRef = useRef(open)
  openRef.current = open
  /** Page view: texts are being edited right on the page */
  const [editPage, setEditPage] = useState(false)
  useEffect(() => setEditPage(false), [artifactId, atVersion])
  /** Scroll position of the page, the same for viewing and editing */
  const pageScroll = useRef(0)
  useEffect(() => {
    pageScroll.current = 0
  }, [artifactId])
  const [openAt, setOpenAt] = useState<{ x: number; y: number } | null>(null)
  // Slots the editor hooks into on the canvas (toolbar, board, layers, sidebar)
  const [slotEls, setSlotEls] = useState<Partial<Record<keyof EditorSlots, HTMLElement>>>({})
  const slotRef = useMemo(() => {
    const make = (k: keyof EditorSlots) => (el: HTMLElement | null) => setSlotEls((m) => (m[k] === (el ?? undefined) ? m : { ...m, [k]: el ?? undefined }))
    return { toolbar: make('toolbar'), stage: make('stage'), layers: make('layers'), panel: make('panel') }
  }, [])
  // Layers and sidebar are missing while the sidebar is closed: then they land here invisibly
  const spare = useMemo(() => ({ layers: document.createElement('div'), panel: document.createElement('div') }), [])
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null)
  const [sidebar, setSidebar] = useState(!remote)
  const [sideTab, setSideTab] = useState<SideTab>('layers')
  const [query, setQuery] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [dialog, setDialog] = useState<null | { kind: 'add' } | { kind: 'group'; board: DesignBoard }>(null)
  const [busy, setBusy] = useState(false)
  const comments = useDesignComments(remote ? null : artifactId)
  const [showResolved, setShowResolved] = useState(false)
  const store = useStore()
  const SEND_TO: SendTo = hasThread ? 'designThread' : 'chat'
  const onComment = async (board: string, x: number, y: number, text: string, anchor?: string | null, target?: string | null, draft = false) => {
    const c = await sendPinComment(artifactId, text, { board, x, y, anchor, target }, draft)
    if (c) comments.reload()
    return !!c
  }
  /** The open editor saves pending changes before leaving; only then does the switch happen. */
  const leaveGuard = useRef<((then: () => void) => void) | null>(null)
  const leaveEditor = (then: () => void) => (leaveGuard.current ? leaveGuard.current(then) : then())

  // Apply an incoming version (sync, harness) without touching selection, zoom and scroll – but not in the middle
  // of dragging or typing and not while a change of our own is in flight (its answer is newer anyway):
  // then afterwards. A change of our own based on the then-outdated state is merged by main (baseVersion).
  /** Last version confirmed by the server – basis for layout and notes, only read when sending */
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
  // Permissions per artifact changed (after the sync): fetch again so editing gets unlocked or locked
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
        // Older than the last confirmed change of our own: don't roll anything back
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
  /** Whiteboard: a canvas without boards, only notes, areas and connectors */
  const whiteboard = view?.manifest.mode === 'whiteboard'
  const [findRequest, setFindRequest] = useState(0)
  const groups = useMemo(() => designGroups(boards), [boards])
  const flat = groups.flatMap((g) => g.boards)
  const layout = useMemo(() => (remote ? designOverviewLayout(boards, view?.manifest.notes) : designLayout(boards)), [boards, remote]) // eslint-disable-line react-hooks/exhaustive-deps
  const groupNames = [...new Set(boards.map((b) => b.group).filter((g): g is string => !!g))]
  const pageGroup = groups.find((g) => pageKey(g.group) === page) ?? groups[0] ?? null
  const pageBoards = pageGroup?.boards ?? []
  const pageNotes = notes.filter((n) => pageKey(n.group) === pageKey(pageGroup?.group ?? null))
  const openBoard = open ? boards.find((b) => b.id === open) ?? null : null
  const currentBoard = boards.find((b) => b.id === current) ?? flat[0] ?? null

  // Opened board: Page Up/Down or ⌥← ⌥→ pages to the previous/next one (arrow keys alone belong to the editor)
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

  // Canvas switched while a board on it was being edited: end editing (the editor saves on teardown)
  const editOffPage = !!open && !slides && !!view?.current && boards.some((b) => b.id === open) && !pageBoards.some((b) => b.id === open)
  useEffect(() => {
    if (editOffPage) {
      setOpen(null)
      setOpenAt(null)
    }
  }, [editOffPage])

  // Esc ends in-place editing regardless of where focus is (not in fields and open menus)
  const stopEditRef = useRef<() => void>(() => undefined)
  /** Scroll area of the layer list (long element lists only draw their visible part) */
  const layersScroll = useRef<HTMLDivElement>(null)
  const editingInPlace = (editPage || (!!open && !slides)) && !!view?.current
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

  // Play as in Claude: ⌘↩ from the opened or selected board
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
  // ⌘F searches in the layers (before the library's search, which lies underneath)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'f' || open || playing !== null || overlayOpen()) return
      e.preventDefault()
      e.stopImmediatePropagation()
      // Whiteboard: search field directly on the canvas, matches are jumped to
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

  // Save changes one after another, none gets lost, even when dragging in quick succession
  const queue = useRef(Promise.resolve())
  useEffect(() => {
    if (view && !view.current) return
    if (view) serverVersion.current = Math.max(serverVersion.current, view.version)
  }, [view?.version])
  /** Saved (canvas or board editor): take over the state; if it was merged, say clearly what applied */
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
        // Discard the optimistically shown change: fetch the state from the server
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

  // Move within the own group, in the order the list shows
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

  /** Position on the canvas: on the first drag all boards of the group get fixed positions, otherwise the others jump. */
  /** Move boards, taking the canvas elements along (nextNotes) – always one change, one version */
  const place = (moves: { id: string; x: number; y: number }[], nextNotes?: DesignNote[]) => {
    const update = new Map(moves.map((m) => [m.id, m]))
    for (const b of pageBoards) if (b.x === undefined && !update.has(b.id)) update.set(b.id, { id: b.id, ...layout.get(b.id)! })
    const all = nextNotes && notesWithPage(nextNotes)
    // Show immediately, saving happens in the background
    setView((v) => v && { ...v, manifest: { ...v.manifest, ...(all ? { notes: all } : {}), boards: v.manifest.boards.map((b) => (update.has(b.id) ? { ...b, x: update.get(b.id)!.x, y: update.get(b.id)!.y } : b)) } })
    void change({ update: [...update.values()], ...(all ? { notes: all } : {}), amend: true }, t('Arrangement changed'))
  }
  /** Replace the elements of this canvas, those of the other canvases stay */
  const notesWithPage = (next: DesignNote[]) => {
    const group = pageGroup?.group ?? null
    return [...notes.filter((n) => pageKey(n.group) !== pageKey(group)), ...next.map((n) => ({ ...n, group }))]
  }
  /** Artboard dragged out: empty board exactly there; boards without a fixed position stay where they are */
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
  /** ⌘G: combine boards and elements into a group (cluster) or ungroup it – one version */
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

  // Reference to a board (from the history): jump to it as soon as the design is loaded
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

  /** Older versions: only view, discuss, export */
  const boardMenuFor = (b: DesignBoard): MenuEntry[] =>
    view?.current ? boardMenu(b) : boardMenu(b).filter((e) => 'id' in e && (e.id === 'open' || (!remote && (e.id === 'chat' || e.id === 'png'))))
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
  if (remote && pageLike && flat[0])
    return <ZoomFrame id={artifactId} title={view.title} src={`leitstand-artifact://${artifactId}/@v${view.version}/boards/${flat[0].id}.html?v=${view.version}`} />
  if (pageLike && (choice ?? 'page') === 'page' && flat[0]) {
    const b = flat[0]
    // Draft: the page itself (with comment pins); design with one page: its board
    const url = view.draft ? pageUrl : `leitstand-artifact://${artifactId}/${view.current ? '' : `@v${view.version}/`}boards/${b.id}.html`
    if (!url)
      return (
        <div className="m-auto">
          <Spinner />
        </div>
      )
    if (editPage && view.current) {
      stopEditRef.current = () => leaveEditor(() => setEditPage(false))
      return (
        <BoardEditor
          key={`${artifactId}:page`}
          page={pageScroll}
          artifactId={artifactId}
          view={view}
          board={b}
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
          onAskChat={(el) => askElement(b, el)}
          onComment={(x, y, text, anchor, target, draft) => onComment(b.id, x, y, text, anchor, target, draft)}
          onBack={() => setEditPage(false)}
          onSaved={saved}
          allBoards={boards}
        />
      )
    }
    return (
      <PageWithPins
        key={`${artifactId}@${view.version}`}
        artifact={{ id: artifactId, version: view.version, title: view.title }}
        hasThread={!!hasThread}
        url={url}
        pins={!!view.draft && (view.current || view.locked === 'commenter')}
        onCanvas={() => setChoice('canvas')}
        onEdit={view.current ? () => setEditPage(true) : undefined}
        scroll={pageScroll}
        // Design with one page: its board comments are on the canvas – count on the button
        canvasComments={view.draft ? 0 : comments.all.filter((c) => c.pin?.board === b.id && !c.parentId && !c.resolvedAt).length}
      />
    )
  }

  // Canvas: the board is edited in place; slides and old versions open their own view
  const inPlace = !!openBoard && !slides && view.current
  // The edited board is on the shown canvas; otherwise (canvas switched) editing ends
  const onPage = !!openBoard && pageBoards.some((b) => b.id === openBoard.id)
  const stopEdit = () => {
    const id = open
    leaveEditor(() => {
      if (openRef.current !== id) return // another board opened in the meantime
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

  // Layers: canvases → boards → notes; the search filters by name, group and text of the notes
  const pickNote = (n: DesignNote) => {
    setPage(pageKey(n.group))
    setSel({ kind: 'note', id: n.id })
    setFocus((f) => ({ id: n.id, n: (f?.n ?? 0) + 1 }))
  }
  // In the opened board there is no search field: always the whole list there
  const q = open ? '' : query
  // Whiteboard without boards: one canvas "General" so the elements show up in the layers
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
            {/* Elements of the edited board: the editor mounts its tree here */}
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
    {!remote && <MenuButton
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
              // Only for a single page (e.g. a whiteboard built as HTML), not for multi-page app designs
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
    </MenuButton>}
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
        // Only apply after the input is saved (onDone when leaving)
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
          startAt={openAt}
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
            setOpenAt(null)
          }}
          onSaved={saved}
        />
      ) : slides ? (
        <DesignSlides artifactId={artifactId} viewOnly={remote} boards={flat} srcOf={srcOf} current={currentBoard?.id ?? null} onCurrent={setCurrent} onOpen={(id, at) => { setOpenAt(at ?? null); setOpen(id) }} leading={<>{sidebarToggle}{pagePicker}</>} trailing={trailing} />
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
          viewOnly={remote}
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
              if (remote) return
              // zoom onto the board for editing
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
          bar={remote}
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

/** New page: goes as a task to the design's thread or the project chat – the harness builds it in the style of the others. */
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
