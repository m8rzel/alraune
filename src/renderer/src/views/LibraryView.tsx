// Bibliothek nach claude.ai: Titel mit Suche (⌘F), Reiter mit Unterstrich und in derselben Zeile Typ, Alle (Projekt/Quelle),
// Raster/Liste, Sortieren und filtern, „Neu“. „Etwas Neues erstellen“ als Kachelreihe, Raster mit echter Vorschau, Liste,
// Ordner (lokal), Anpinnen an die Seitenleiste, Kürzel auf der überfahrenen Karte. Docs erscheinen als Art „Dokumente“.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Copy,
  CopyPlus,
  Download,
  ExternalLink,
  FilePlus2,
  FileUp,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  LayoutGrid,
  Link2,
  List,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  SlidersHorizontal,
  Square,
  SquareCheck,
  Trash2,
  Users,
  X
} from 'lucide-react'
import { ARTIFACT_SOURCE_LABELS, type ArtifactSource, type HubDoc, type LibraryItem } from '@shared/api/hub'
import { INBOX_PROJECT_ID, type Project, type Thread } from '@shared/types'
import { HarnessLogo, harnessName } from '../components/HarnessLogo'
import { HeaderLead } from '../components/HeaderLead'
import { ArtifactPage } from './ArtifactPage'
import { ImportDialog, type ImportMode } from '../components/hub/ImportDialog'
import { Highlight } from '../components/hub/LibraryCard'
import { downloadMenuEntry } from '../components/hub/downloadMenu'
import { DOC_TEMPLATES } from '../components/docTemplates'
import { CreateRow } from '../components/library/CreateRow'
import { EntryCard, EntryRow, FolderCard, FolderRow } from '../components/library/EntryCard'
import { noteOpened, refOf, useFolders, useOpened, usePins } from '../components/library/prefs'
import { CREATE_TILES, TypeIcon, TypeSwatch, type CreateTile } from '../components/library/types'
import { Menu, MenuButton, useMenuState, withClose, type MenuEntry } from '../components/Menu'
import { confirmDialog } from '../components/controls'
import { Button, Empty, Field, inputCls, Modal, ProjectIcon, Spinner } from '../components/ui'
import { act, friendlyError, invoke, onUiEvent, useApi } from '../lib/api'
import { agoShort, cx } from '../lib/format'
import {
  activeFilterCount,
  addFolder,
  docEntry,
  effectiveFilters,
  emptyContext,
  filterItems,
  folderIndex,
  forgetKey,
  gridMove,
  isImported,
  LIBRARY_TABS,
  LIBRARY_TYPES,
  moveToFolder,
  normalizeFilters,
  OPENED_LABELS,
  renameFolder,
  SORT_LABELS,
  sortItems,
  sourceKeysOf,
  STATUS_LABELS,
  syncRefTitles,
  TAB_LABELS,
  titleMatches,
  togglePinned,
  typeOf,
  TYPE_LABELS,
  type LibraryEntry,
  type LibraryFilters,
  type LibraryFolder,
  type LibrarySort,
  type LibraryStatus,
  type LibraryTab,
  type LibraryType,
  type OpenedWithin
} from '../lib/library'
import { PREF, setPref, usePref } from '../lib/prefs'
import { pieceOf, useStore } from '../lib/store'
import { ArtifactLinkDialog } from '../components/share/ArtifactLink'
import { toast } from '../lib/toast'
import { ScheduleList } from './ScheduleView'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

/** Threads aller Projekte, für Reiter „Chats“ und „Thread öffnen“. */
function useThreads(projectIds: string[]): Thread[] {
  const [list, setList] = useState<Thread[]>([])
  const [tick, setTick] = useState(0)
  useEffect(() => onUiEvent((e) => e.type === 'thread.updated' && setTick((t) => t + 1)), [])
  const key = projectIds.join(',')
  useEffect(() => {
    let alive = true
    Promise.all(projectIds.map((p) => invoke('threads.list', p).catch(() => [] as Thread[]))).then((all) => {
      if (alive) setList(all.flat())
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick])
  return list
}

/** Docs aller Projekte – erscheinen in der Bibliothek als „Dokumente“ und öffnen im Doc-Editor. */
function useDocs(projects: Project[]): { docs: HubDoc[]; reload: () => void } {
  const [docs, setDocs] = useState<HubDoc[]>([])
  const [tick, setTick] = useState(0)
  useEffect(() => onUiEvent((e) => e.type === 'project.updated' && setTick((t) => t + 1)), [])
  const key = projects.map((p) => p.id).join(',')
  useEffect(() => {
    let alive = true
    Promise.all(projects.map((p) => invoke('hub.docs.list', p.id).catch(() => [] as HubDoc[]))).then((all) => {
      if (alive) setDocs(all.flat())
    })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick])
  return { docs, reload: () => setTick((t) => t + 1) }
}

/** Inhaltstreffer zur Suche (verzögert), id → Ausschnitt. */
function useContentHits(q: string, reloadKey: unknown): Map<string, string> {
  const [hits, setHits] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    const query = q.trim()
    if (query.length < 2) {
      setHits(new Map())
      return
    }
    let alive = true
    const t = setTimeout(() => {
      invoke('hub.artifacts.searchText', query)
        .then((r) => alive && setHits(new Map(r.map((h) => [h.artifactId, h.snippet]))))
        .catch(() => alive && setHits(new Map()))
    }, 180)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [q, reloadKey])
  return hits
}

function sourceLabel(key: string): string {
  if (key === 'imported') return t('Imported only')
  if (key === 'docs') return 'Docs'
  if (key.startsWith('h:')) return harnessName(key.slice(2))
  const label = ARTIFACT_SOURCE_LABELS[key as ArtifactSource]
  return label ? t(label) : key
}

const check = (on: boolean) => (on ? <SquareCheck size={15} /> : <Square size={15} className="text-faint" />)
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`)
const tbBtn =
  'inline-flex h-8 flex-none items-center gap-1 rounded-lg px-2.5 text-[13px] transition-colors duration-[120ms] outline-none hover:bg-hover hover:text-ink focus-visible:shadow-[0_0_0_2px_var(--c-accent)] aria-expanded:bg-hover aria-expanded:text-ink'

type MenuTarget = { type: 'entry'; key: string } | { type: 'folder'; id: string }
type FolderDialog = { mode: 'new'; moveKey?: string } | { mode: 'rename'; folder: LibraryFolder }

export function LibraryView() {
  const s = useStore()
  const projects = s.projects.filter((p) => !p.archived)
  const archived = useMemo(() => new Set(s.projects.filter((p) => p.archived).map((p) => p.id)), [s.projects])
  const arts = useApi('hub.artifacts.library', [], (e) => (e.type === 'message.created' && e.message.kind === 'artifact') || e.type === 'project.updated')
  // Einzeln geteilte Docs liegen in ihrer eigenen Hülle (sync/pieces.ts) und erscheinen unter dem Namen ihrer Stelle
  // (die aus einem Projekt liefert hub.docs.list dieses Projekts schon mit)
  const docProjects = useMemo(() => [...s.projects, ...s.pieces.filter((x) => x.kind === 'doc' && !s.projects.some((p) => p.id === x.shownIn)).map((x) => x.project)], [s.projects, s.pieces])
  const { docs, reload: reloadDocs } = useDocs(docProjects)
  const threads = useThreads(projects.map((p) => p.id))
  const threadById = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads])
  const projectName = (id: string) => {
    const at = pieceOf(s, id)?.shownIn ?? id
    return at === INBOX_PROJECT_ID ? t('No project') : (s.projects.find((p) => p.id === at)?.name ?? '')
  }
  const items = useMemo<LibraryEntry[]>(
    () => [...(arts.data ?? []), ...docs.map((d) => docEntry(d, projectName(d.projectId)))],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [arts.data, docs, s.projects, s.pieces]
  )
  const byKey = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])

  const [pins, setPins] = usePins()
  const [opened, setOpened] = useOpened()
  const [folders, setFolders] = useFolders()
  const pinnedKeys = useMemo(() => new Set(pins.map((p) => p.key)), [pins])
  const openedMap = useMemo(() => new Map(opened.map((o) => [o.key, o.at])), [opened])
  const folderOf = useMemo(() => folderIndex(folders), [folders])

  const [saved, setSaved] = usePref<unknown>(PREF.library, {})
  const [q, setQ] = useState('')
  const [folderId, setFolderId] = useState<string | null>(null)
  const [open, setOpen] = useState<LibraryItem | null>(null)
  const [importMode, setImportMode] = useState<ImportMode | null>(null)
  const [renaming, setRenaming] = useState<LibraryEntry | null>(null)
  const [deleting, setDeleting] = useState<LibraryEntry | null>(null)
  const [linkFor, setLinkFor] = useState<LibraryEntry | null>(null)
  const [folderDialog, setFolderDialog] = useState<FolderDialog | null>(null)
  const [scheduleSignal, setScheduleSignal] = useState(0)
  const [searchFocused, setSearchFocused] = useState(false)
  const actionMenu = useMenuState()
  const [menuTarget, setMenuTarget] = useState<MenuTarget | null>(null)
  const hoverKey = useRef<string | null>(null)
  const cardRefs = useRef<(HTMLDivElement | null)[]>([])
  const searchRef = useRef<HTMLInputElement>(null)

  const merged = useMemo(() => normalizeFilters(saved), [saved])
  const sourceKeys = useMemo(() => sourceKeysOf(items), [items])
  const f = effectiveFilters(merged, { projectIds: projects.map((p) => p.id), sourceKeys })
  const set = (patch: Partial<LibraryFilters>) => setSaved((prev: unknown) => ({ ...normalizeFilters(prev), ...patch }))
  const folder = f.tab === 'artifacts' && folderId ? (folders.find((x) => x.id === folderId) ?? null) : null
  const hits = useContentHits(q, arts.data)
  const list = useMemo(
    () =>
      f.tab === 'recent' || f.tab === 'artifacts'
        ? filterItems(items, f, q, emptyContext({ contentHits: new Set(hits.keys()), opened: openedMap, pinned: pinnedKeys, archivedProjects: archived, folderOf, folderId: folder?.id ?? null }))
        : [],
    [items, f.tab, f.types.join(), f.source, f.projectId, f.sort, f.opened, f.status, f.pinnedOnly, q, hits, openedMap, pinnedKeys, archived, folderOf, folder?.id] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const shownFolders = f.tab === 'artifacts' && !folder ? folders.filter((x) => titleMatches(x.name, q)) : []
  cardRefs.current.length = list.length
  const artifactTab = f.tab === 'recent' || f.tab === 'artifacts'
  const filterCount = activeFilterCount(f)
  const filtered = filterCount > 0 || !!q.trim()
  const resetFilters = () => {
    set({ types: [], source: 'all', projectId: 'all', opened: 'any', status: 'all', pinnedOnly: false })
    setQ('')
  }
  const switchTab = (t: LibraryTab) => {
    setFolderId(null)
    set({ tab: t })
  }

  // Titel in Seitenleisten-Verweisen aktuell halten (nach Umbenennen), Gelöschtes vergessen
  useEffect(() => {
    if (!arts.data) return
    const titles = new Map(items.map((i) => [i.id, i.title]))
    const p2 = syncRefTitles(pins, titles)
    if (p2 !== pins) setPins(p2)
    const o2 = syncRefTitles(opened, titles)
    if (o2 !== opened) setOpened(o2)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items])

  // ---------- Öffnen ----------
  const openEntry = (e: LibraryEntry) => {
    noteOpened(refOf(e))
    if (e.docId) return s.openDoc(e.projectId, e.docId)
    setOpen(e)
    s.setOpenedFocus({ kind: 'artifact', id: e.id })
  }
  // Zurück/Vor: Verlaufseintrag ohne Artefakt schließt das offene
  const { openedFocus } = s
  useEffect(() => {
    if (openedFocus?.kind !== 'artifact') setOpen(null)
  }, [openedFocus])
  // Aus der Suche (⌘K) oder der Seitenleiste: Artefakt direkt öffnen
  const { focus, clearFocus, setOpenedFocus } = s
  useEffect(() => {
    if (focus?.kind !== 'artifact' || !arts.data) return
    const hit = arts.data.find((a) => a.id === focus.id)
    if (hit) {
      noteOpened(refOf(hit))
      setOpen(hit)
    } else {
      toast.info(t('This artifact no longer exists'))
      setOpenedFocus(null)
    }
    clearFocus()
  }, [focus, arts.data, clearFocus, setOpenedFocus])
  // ⌘F fokussiert die Suche
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // ---------- Neu ----------
  const targetProject: Project | undefined = projects.find((p) => p.id === f.projectId) ?? projects.find((p) => p.id === s.projectId) ?? projects[0]
  const noProject = projects.length === 0 ? t('Create a project first') : undefined
  const startDraft = (tile: CreateTile) => {
    // Kachel als Pille im Eingabefeld der Startseite (ohne Rohtext); „Eigenes erstellen“ = leeres Feld mit Cursor
    setPref(PREF.homeDraftTag, tile.id)
    s.go('home')
  }
  const templateItems = (): MenuEntry[] =>
    targetProject
      ? [
          { kind: 'label', label: t('New doc in “{project}”', { project: targetProject.name }) },
          ...DOC_TEMPLATES.map<MenuEntry>((tpl) => ({
            label: tpl.title,
            description: tpl.description,
            icon: <FilePlus2 size={15} />,
            onSelect: async () => {
              const doc = await act('hub.docs.create', targetProject.id, tpl.title)
              if (!doc) return
              await act('hub.docs.save', doc.id, { content: tpl.content(targetProject.name) })
              toast.success(t('Doc “{title}” created', { title: tpl.title }))
              s.openDoc(targetProject.id, doc.id)
            }
          })),
          { kind: 'separator' },
          {
            label: t('Empty doc'),
            icon: <FilePlus2 size={15} />,
            onSelect: async () => {
              const doc = await act('hub.docs.create', targetProject.id, t('New doc'))
              if (doc) s.openDoc(targetProject.id, doc.id)
            }
          }
        ]
      : [{ label: t('Create a project first'), disabled: t('Docs and imports go into a project'), icon: <FilePlus2 size={15} /> }]
  const tileItem = (id: CreateTile['id']): MenuEntry => {
    const tile = CREATE_TILES.find((x) => x.id === id)!
    return { label: tile.label, icon: <TypeSwatch color={tile.color} icon={tile.icon} size={18} />, onSelect: () => startDraft(tile) }
  }
  const newItems = (): MenuEntry[] => [
    tileItem('document'),
    tileItem('slides'),
    tileItem('table'),
    tileItem('design'),
    {
      label: t('More types'),
      icon: <span className="w-[18px]" />,
      submenu: [
        tileItem('data'),
        tileItem('whiteboard'),
        tileItem('custom'),
        { kind: 'separator' },
        { label: t('Doc from template'), icon: <FilePlus2 size={15} />, submenu: templateItems(), disabled: noProject },
        {
          label: t('Scheduled task …'),
          icon: <CalendarClock size={15} />,
          onSelect: () => {
            switchTab('schedules')
            setScheduleSignal((n) => n + 1)
          },
          disabled: noProject
        }
      ]
    },
    { kind: 'separator' },
    { label: t('New folder'), icon: <FolderPlus size={15} />, onSelect: () => setFolderDialog({ mode: 'new' }) },
    { kind: 'separator' },
    { label: t('Import HTML'), icon: <FileUp size={15} />, onSelect: () => setImportMode('html'), disabled: noProject },
    { label: t('Import file'), icon: <FileUp size={15} />, onSelect: () => setImportMode('file'), disabled: noProject },
    { label: t('Save link'), icon: <Link2 size={15} />, onSelect: () => setImportMode('link'), disabled: noProject }
  ]

  // ---------- Aktionen ----------
  const dataDir = s.info?.dataDir
  const filePathOf = (a: LibraryEntry): string | null => {
    if (a.docId || a.kind === 'link' || !dataDir) return null
    const dir = a.path.includes('/') ? a.path.slice(0, a.path.lastIndexOf('/')) : ''
    const name = a.fileName ?? a.path.split('/').pop() ?? a.path
    return `${dataDir}/artifacts/${dir ? dir + '/' : ''}${name}`
  }
  const togglePin = (a: LibraryEntry) => {
    const was = pinnedKeys.has(a.id)
    setPins(togglePinned(pins, refOf(a), new Date().toISOString()))
    toast.success(was ? t('Unpinned from the sidebar') : t('Pinned to the sidebar'))
  }
  const copyPath = async (a: LibraryEntry) => {
    const text = a.kind === 'link' ? (a.originUrl ?? a.path) : filePathOf(a)
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      toast.success(a.kind === 'link' ? t('Link copied') : t('Path copied'))
    } catch {
      toast.error(t('Couldn’t copy to the clipboard'))
    }
  }
  const copyContent = async (a: LibraryEntry) => {
    const kind = await act('hub.artifacts.copy', a.id)
    if (kind) toast.success(kind === 'image' ? t('Image copied') : kind === 'link' ? t('Link copied') : t('Content copied'))
  }
  const duplicate = async (a: LibraryEntry) => {
    const title = t('{title} (copy)', { title: a.title })
    if (a.docId) {
      const doc = docs.find((d) => d.id === a.docId)
      const copy = doc && (await act('hub.docs.create', a.projectId, title))
      if (!doc || !copy) return
      await act('hub.docs.save', copy.id, { content: doc.content })
      reloadDocs()
    } else {
      // Hauptprozess kopiert alle Versionen samt Dateien und behält die Quelle
      const copy = await act('hub.artifacts.duplicate', a.id)
      if (!copy) return
      arts.reload()
      toast.success(t('“{title}” created', { title: copy.title }))
      return
    }
    toast.success(t('“{title}” created', { title }))
  }
  const reveal = async (a: LibraryEntry) => {
    await act('hub.artifacts.reveal', a.id)
  }
  const moveToProject = async (a: LibraryEntry, p: Project) => {
    const r = a.docId ? await act('hub.docs.move', a.docId, p.id) : await act('hub.artifacts.move', a.id, p.id)
    if (!r) return
    if (a.docId) reloadDocs()
    else arts.reload()
    toast.success(t('Moved to “{name}”', { name: p.name }))
  }
  const moveItems = (a: LibraryEntry): MenuEntry[] => {
    const current = folderOf.get(a.id) ?? null
    return [
      { label: t('Top level'), icon: <FolderOpen size={15} />, checked: current === null, onSelect: () => setFolders(moveToFolder(folders, a.id, null)) },
      ...folders.map<MenuEntry>((x) => ({
        id: 'f:' + x.id,
        label: x.name,
        icon: <Folder size={15} />,
        checked: current === x.id,
        onSelect: () => {
          setFolders(moveToFolder(folders, a.id, x.id))
          toast.success(t('Moved to “{name}”', { name: x.name }))
        }
      })),
      { kind: 'separator' },
      { label: t('New folder …'), icon: <FolderPlus size={15} />, onSelect: () => setFolderDialog({ mode: 'new', moveKey: a.id }) },
      { kind: 'separator' },
      {
        label: t('Other project'),
        icon: <FolderInput size={15} />,
        disabled: projects.some((p) => p.id !== a.projectId) ? undefined : t('No other project'),
        submenu: projects
          .filter((p) => p.id !== a.projectId)
          .map<MenuEntry>((p) => ({ id: 'p:' + p.id, label: p.name, icon: <FolderOpen size={15} />, onSelect: () => void moveToProject(a, p) }))
      }
    ]
  }
  const actionItems = (a: LibraryEntry): MenuEntry[] => {
    const thread = a.threadId ? threadById.get(a.threadId) : undefined
    const pinned = pinnedKeys.has(a.id)
    const noFile = a.missing ? t('Files are missing') : undefined
    return [
      { label: pinned ? t('Unpin from the sidebar') : t('Pin to the sidebar'), icon: pinned ? <PinOff size={15} /> : <Pin size={15} />, shortcut: 'P', onSelect: () => togglePin(a) },
      { label: t('Rename'), icon: <Pencil size={15} />, shortcut: 'R', onSelect: () => setRenaming(a) },
      { label: t('Duplicate'), icon: <CopyPlus size={15} />, onSelect: () => void duplicate(a), disabled: a.docId ? undefined : noFile },
      {
        label: a.kind === 'link' && !a.docId ? t('Copy link') : t('Copy path'),
        icon: <Link2 size={15} />,
        shortcut: 'C',
        onSelect: () => void copyPath(a),
        disabled: a.docId ? t('Docs live in the database, not as files') : undefined
      },
      {
        label: t('Show in Finder'),
        icon: <FolderSearch size={15} />,
        onSelect: () => void reveal(a),
        disabled: a.docId ? t('Docs live in the database, not as files') : a.kind === 'link' ? t('A link isn’t a file') : noFile
      },
      { label: t('Move to'), icon: <FolderInput size={15} />, submenu: moveItems(a) },
      { kind: 'separator' },
      // Teilen: ganzes Projekt oder nur dieses Stück; ohne Projekt direkt einzeln (sync/pieces.ts)
      {
        label: t('Share …'),
        icon: <Users size={15} />,
        onSelect: () =>
          s.setDialog({ kind: 'share', projectId: a.projectId, threadId: a.docId ? null : a.threadId, piece: a.docId ? { kind: 'doc', itemId: a.docId, title: a.title } : { kind: 'artifact', itemId: a.id, title: a.title } })
      },
      ...(a.kind === 'link' && !a.docId ? [] : [{ label: t('Copy read link …'), description: t('Only this piece, readable without an account'), icon: <Link2 size={15} />, onSelect: () => setLinkFor(a) } as MenuEntry]),
      { kind: 'separator' },
      { label: t('Open'), icon: <ExternalLink size={15} />, shortcut: '↵', onSelect: () => openEntry(a) },
      {
        label: t('Show in project'),
        icon: <FolderOpen size={15} />,
        onSelect: () => {
          s.openProject(pieceOf(s, a.projectId)?.shownIn ?? a.projectId)
          s.setRightTab('context')
        },
        disabled: projects.some((p) => p.id === (pieceOf(s, a.projectId)?.shownIn ?? a.projectId))
          ? undefined
          : (pieceOf(s, a.projectId)?.shownIn ?? a.projectId) === INBOX_PROJECT_ID
            ? t('Is in “No project”')
            : t('Project is archived')
      },
      ...(a.threadId
        ? [{ label: t('Open thread'), icon: <MessageSquare size={15} />, onSelect: () => thread && s.openThread(thread.projectId, thread.id, thread.title), disabled: thread ? undefined : t('This thread no longer exists') } as MenuEntry]
        : []),
      ...(a.docId
        ? []
        : ([
            { label: t('Copy content'), icon: <Copy size={15} />, onSelect: () => void copyContent(a), disabled: noFile },
            ...(noFile ? [{ label: t('Download'), icon: <Download size={15} />, disabled: noFile } as MenuEntry] : [downloadMenuEntry(a, undefined, 15)].filter((x): x is MenuEntry => !!x))
          ] as MenuEntry[])),
      { kind: 'separator' },
      { label: t('Delete'), icon: <Trash2 size={15} />, danger: true, shortcut: '⌫', onSelect: () => setDeleting(a) }
    ]
  }
  const removeFolder = async (x: LibraryFolder) => {
    if (!(await confirmDialog(t('Delete folder “{name}”? The {count} entries in it are kept and move to the top level.', { name: x.name, count: x.itemIds.length }), { title: t('Delete folder'), confirmLabel: t('Delete'), danger: true })))
      return
    setFolders(folders.filter((y) => y.id !== x.id))
    if (folderId === x.id) setFolderId(null)
  }
  const folderItems = (x: LibraryFolder): MenuEntry[] => [
    { label: t('Open'), icon: <FolderOpen size={15} />, onSelect: () => openFolder(x) },
    { label: t('Rename'), icon: <Pencil size={15} />, shortcut: 'R', onSelect: () => setFolderDialog({ mode: 'rename', folder: x }) },
    { kind: 'separator' },
    { label: t('Delete folder'), icon: <Trash2 size={15} />, danger: true, onSelect: () => void removeFolder(x) }
  ]
  const openFolder = (x: LibraryFolder) => {
    if (f.tab !== 'artifacts') set({ tab: 'artifacts' })
    setFolderId(x.id)
    setQ('')
  }
  const openMenu = (target: MenuTarget, anchor: HTMLElement | { x: number; y: number }) => {
    setMenuTarget(target)
    if (anchor instanceof HTMLElement) actionMenu.openAt(anchor)
    else actionMenu.openAtPoint(anchor.x, anchor.y)
  }
  const closeMenu = () => {
    actionMenu.close()
    setMenuTarget(null)
  }
  const menuEntry = menuTarget?.type === 'entry' ? byKey.get(menuTarget.key) : undefined
  const menuFolder = menuTarget?.type === 'folder' ? folders.find((x) => x.id === menuTarget.id) : undefined

  // ---------- Tastatur ----------
  const overlay = !!(open || importMode || renaming || deleting || folderDialog || actionMenu.anchor || s.dialog)
  // Kürzel auf der überfahrenen bzw. fokussierten Karte: P anpinnen, R umbenennen, C Pfad kopieren
  useEffect(() => {
    if (overlay || !artifactTab) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return
      if (document.querySelector('[data-popover-layer], [data-confirm]')) return
      const a = hoverKey.current ? byKey.get(hoverKey.current) : undefined
      if (!a) return
      const k = e.key.toLowerCase()
      if (k === 'p') togglePin(a)
      else if (k === 'r') setRenaming(a)
      else if (k === 'c' && !a.docId) void copyPath(a)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const columns = (): number => {
    if (f.layout === 'list') return 1
    const els = cardRefs.current.filter(Boolean) as HTMLDivElement[]
    if (!els.length) return 1
    const top = els[0].getBoundingClientRect().top
    return Math.max(1, els.filter((e) => Math.abs(e.getBoundingClientRect().top - top) < 4).length)
  }
  const onKeyNav = (e: KeyboardEvent<HTMLDivElement>, index: number) => {
    const a = list[index]
    if (!a) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      return openEntry(a)
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault()
      return setDeleting(a)
    }
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault()
      return openMenu({ type: 'entry', key: a.id }, e.currentTarget)
    }
    const next = gridMove(index, e.key, list.length, columns())
    if (next !== index && next >= 0) {
      e.preventDefault()
      cardRefs.current[next]?.focus()
      cardRefs.current[next]?.scrollIntoView({ block: 'nearest' })
    } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.preventDefault()
  }

  const chats = useMemo(
    () => sortItems(threads.filter((t) => (f.projectId === 'all' || t.projectId === f.projectId) && titleMatches(t.title, q)).map((t) => ({ ...t, createdAt: t.updatedAt })), f.sort === 'title' ? 'title' : 'edited'),
    [threads, f.projectId, f.sort, q]
  )

  // ---------- Werkzeugzeile ----------
  const typeCounts = useMemo(() => {
    const m = new Map<LibraryType, number>()
    for (const i of items) m.set(typeOf(i), (m.get(typeOf(i)) ?? 0) + 1)
    return m
  }, [items])
  const toggleType = (t: LibraryType) => set({ types: f.types.includes(t) ? f.types.filter((x) => x !== t) : [...f.types, t] })
  const typeItems = (): MenuEntry[] => [
    ...LIBRARY_TYPES.filter((t) => typeCounts.get(t) || f.types.includes(t) || ['document', 'slides', 'table', 'design', 'data'].includes(t)).map<MenuEntry>((t) => ({
      id: 't:' + t,
      label: TYPE_LABELS[t],
      icon: check(f.types.includes(t)),
      hint: (
        <span className="flex items-center gap-1.5">
          {typeCounts.get(t) ?? 0}
          <TypeIcon type={t} size={14} />
        </span>
      ),
      keepOpen: true,
      onSelect: () => toggleType(t)
    })),
    ...(f.types.length ? ([{ kind: 'separator' }, { label: t('All types'), icon: <X size={15} />, onSelect: () => set({ types: [] }) }] as MenuEntry[]) : [])
  ]
  const projectItems = (): MenuEntry[] => [
    { label: t('All projects'), checked: f.projectId === 'all', onSelect: () => set({ projectId: 'all' }) },
    { kind: 'separator' },
    ...projects.map<MenuEntry>((p) => ({ id: 'p:' + p.id, label: p.name, icon: <ProjectIcon id={p.id} name={p.name} color={p.color} size={16} />, checked: f.projectId === p.id, onSelect: () => set({ projectId: p.id }) }))
  ]
  const sourceItems = (): MenuEntry[] => [
    { label: t('All sources'), checked: f.source === 'all', onSelect: () => set({ source: 'all' }) },
    { label: t('Imported only'), checked: f.source === 'imported', onSelect: () => set({ source: 'imported' }), disabled: items.some(isImported) ? undefined : t('Nothing imported yet') },
    { kind: 'separator' },
    ...sourceKeys.map<MenuEntry>((k) => ({
      id: 's:' + k,
      label: sourceLabel(k),
      icon: k.startsWith('h:') ? <HarnessLogo harness={k.slice(2)} size={15} /> : undefined,
      checked: f.source === k,
      onSelect: () => set({ source: k })
    }))
  ]
  const allItems = (): MenuEntry[] => [
    { label: t('Project'), icon: <FolderOpen size={15} />, hint: f.projectId === 'all' ? t('All') : projectName(f.projectId), submenu: projectItems() },
    ...(artifactTab ? [{ label: t('Source'), icon: <SlidersHorizontal size={15} />, hint: f.source === 'all' ? t('All') : sourceLabel(f.source), submenu: sourceItems() } as MenuEntry] : [])
  ]
  const allLabel = f.projectId !== 'all' && f.source !== 'all' && artifactTab ? t('2 filters') : f.projectId !== 'all' ? projectName(f.projectId) : f.source !== 'all' && artifactTab ? sourceLabel(f.source) : t('All')
  const radio = <T extends string>(labels: Record<T, string>, value: T, onPick: (v: T) => void): MenuEntry[] =>
    (Object.keys(labels) as T[]).map((k) => ({ id: k, label: labels[k], checked: value === k, onSelect: () => onPick(k) }))
  const sortItemsMenu = (): MenuEntry[] => [
    { label: t('Sort by'), hint: SORT_LABELS[f.sort], submenu: radio<LibrarySort>(SORT_LABELS, f.sort, (v) => set({ sort: v })) },
    ...(artifactTab
      ? ([
          { label: t('Status'), hint: STATUS_LABELS[f.status], submenu: radio<LibraryStatus>(STATUS_LABELS, f.status, (v) => set({ status: v })) },
          { label: t('Date opened'), hint: OPENED_LABELS[f.opened], submenu: radio<OpenedWithin>(OPENED_LABELS, f.opened, (v) => set({ opened: v })) },
          { label: t('Pinned'), hint: f.pinnedOnly ? t('Pinned only') : t('All'), icon: undefined, keepOpen: true, checked: f.pinnedOnly, onSelect: () => set({ pinnedOnly: !f.pinnedOnly }) }
        ] as MenuEntry[])
      : []),
    ...(filterCount ? ([{ kind: 'separator' }, { label: t('Reset filters'), icon: <X size={15} />, onSelect: resetFilters }] as MenuEntry[]) : [])
  ]

  const entryProps = (a: LibraryEntry, i: number) => ({
    item: a,
    q,
    snippet: q.trim() && !titleMatches(a.title, q) ? hits.get(a.id) : undefined,
    index: i,
    openedAt: openedMap.get(a.id),
    pinned: pinnedKeys.has(a.id),
    sort: f.sort,
    menuOpen: menuTarget?.type === 'entry' && menuTarget.key === a.id,
    onOpen: () => openEntry(a),
    onMenu: (anchor: HTMLElement | { x: number; y: number }) => openMenu({ type: 'entry', key: a.id }, anchor),
    onKeyNav,
    onHover: (on: boolean) => {
      if (on) hoverKey.current = a.id
      else if (hoverKey.current === a.id) hoverKey.current = null
    }
  })
  const folderProps = (x: LibraryFolder) => ({
    folder: x,
    count: x.itemIds.filter((k) => byKey.has(k)).length,
    q,
    menuOpen: menuTarget?.type === 'folder' && menuTarget.id === x.id,
    onOpen: () => openFolder(x),
    onMenu: (anchor: HTMLElement | { x: number; y: number }) => openMenu({ type: 'folder', id: x.id }, anchor)
  })
  const grid = f.layout === 'grid'

  // Artefakt als eigene Seite (wie claude.ai), nicht als Dialog
  // Geöffnetes Artefakt mit dem neuesten Stand der Liste (Version, Titel nach Änderungen)
  const live = open && arts.data?.find((a) => a.id === open.id)
  const shown = open && live && live.version !== open.version ? { ...open, ...live } : open
  if (shown)
    return (
      <main className="flex min-w-0 flex-1 flex-col">
        <ArtifactPage key={shown.id} artifact={shown} threadTitle={shown.threadTitle} onBack={() => {
            setOpen(null)
            s.setOpenedFocus(null)
          }} onChanged={arts.reload} />
      </main>
    )

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto flex w-full max-w-[934px] flex-col px-8 pt-3 pb-12">
          <div className="flex items-center gap-4">
            <h1 className="title-28 min-w-0 truncate text-ink">{t('Your library')}</h1>
            <label
              className={cx(
                'ml-auto flex h-9 w-[220px] flex-none items-center gap-2 rounded-[10px] border px-2.5 text-[14px] text-muted transition-[border-color,box-shadow] duration-[120ms]',
                searchFocused ? 'border-line3 shadow-ring' : 'border-line2 hover:border-line3'
              )}
            >
              <Search size={15} className="flex-none" />
              <input
                ref={searchRef}
                aria-label={t('Search')}
                placeholder={t('Search')}
                value={q}
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && q) {
                    e.stopPropagation()
                    setQ('')
                  }
                  if (e.key === 'ArrowDown' && list.length) {
                    e.preventDefault()
                    cardRefs.current[0]?.focus()
                  }
                }}
                className="min-w-0 flex-1 border-0 bg-transparent text-ink outline-none placeholder:text-muted"
              />
              {q ? (
                <button aria-label={t('Clear search')} onClick={() => setQ('')} className="flex-none text-faint transition-colors hover:text-ink">
                  <X size={14} />
                </button>
              ) : (
                <kbd className="flex-none rounded-[5px] border border-line2 px-1 font-sans text-[11px] leading-[16px] text-faint">⌘F</kbd>
              )}
            </label>
          </div>

          <div className="mt-5 flex items-end gap-4 border-b border-line">
            <div role="tablist" aria-label={t('Section')} className="flex min-w-0 flex-none gap-5">
              {LIBRARY_TABS.map((t) => (
                <button
                  key={t}
                  role="tab"
                  aria-selected={f.tab === t}
                  onClick={() => switchTab(t)}
                  className={cx(
                    '-mb-px border-b-2 pt-1 pb-2.5 text-[14px] whitespace-nowrap transition-colors duration-[120ms] outline-none focus-visible:text-ink',
                    f.tab === t ? 'border-ink text-ink' : 'border-transparent text-muted hover:text-ink'
                  )}
                >
                  {TAB_LABELS[t]}
                </button>
              ))}
            </div>
            <div className="ml-auto flex min-w-0 items-center gap-1 pb-1.5 text-text2">
              {artifactTab && (
                <MenuButton label={t('Type')} title={t('Filter by type')} items={typeItems} placement="bottom-end" width={230} className={cx(tbBtn, f.types.length > 0 && 'text-ink')}>
                  {t('Type')}{f.types.length ? <span className="rounded-full bg-active px-1.5 text-[11px] text-ink">{f.types.length}</span> : null}
                  <ChevronDown size={14} className="text-muted" />
                </MenuButton>
              )}
              {f.tab !== 'schedules' || projects.length > 1 ? (
                <MenuButton label={t('Project and source')} title={t('Filter by project and source')} items={allItems} placement="bottom-end" width={240} className={cx(tbBtn, 'max-w-[170px]', allLabel !== t('All') && 'text-ink')}>
                  <span className="truncate">{allLabel}</span>
                  <ChevronDown size={14} className="flex-none text-muted" />
                </MenuButton>
              ) : null}
              {artifactTab && <LayoutToggle value={f.layout} onChange={(v) => set({ layout: v })} />}
              {f.tab !== 'schedules' && (
                <MenuButton
                  label={t('Sort and filter')}
                  items={sortItemsMenu}
                  placement="bottom-end"
                  width={270}
                  className={cx(tbBtn, 'relative w-8 justify-center px-0', (filterCount > 0 || f.pinnedOnly) && 'text-ink')}
                >
                  <SlidersHorizontal size={15} />
                  {f.opened !== 'any' || f.status !== 'all' || f.pinnedOnly ? <span className="absolute top-1.5 right-1.5 h-1.5 w-1.5 rounded-full bg-accent" /> : null}
                </MenuButton>
              )}
              <MenuButton
                label={t('Create new or import')}
                title={t('New')}
                items={newItems}
                placement="bottom-end"
                width={240}
                className="ml-1 inline-flex h-8 flex-none items-center gap-1 rounded-lg bg-ink pr-2 pl-3 text-[13px] font-medium text-surface transition-opacity duration-[120ms] outline-none hover:opacity-90 focus-visible:shadow-[0_0_0_2px_var(--c-bg),0_0_0_4px_var(--c-accent)]"
              >
                {t('New')} <ChevronDown size={14} />
              </MenuButton>
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-7">
            {f.tab === 'recent' && !q.trim() && (
              <CreateRow
                onCreate={(t) => {
                  startDraft(t)
                }}
              />
            )}

            {folder && (
              <div className="-mb-2 flex items-center gap-1.5 text-[14px]">
                <button onClick={() => setFolderId(null)} className="rounded-md px-1 text-muted transition-colors hover:bg-hover hover:text-ink">
                  {t('Artifacts')}
                </button>
                <ChevronRight size={14} className="text-faint" />
                <Folder size={15} className="text-muted" />
                <span className="truncate font-medium text-ink">{folder.name}</span>
                <MenuButton label={t('Actions for folder {name}', { name: folder.name })} items={() => folderItems(folder)} width={210} className="flex h-7 w-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-ink">
                  <MoreHorizontal size={15} />
                </MenuButton>
              </div>
            )}

            {artifactTab && arts.loading && !arts.data && (
              <div className="flex justify-center py-10">
                <Spinner />
              </div>
            )}
            {arts.error && !arts.data && artifactTab && <Empty title={t('Library not available')}>{arts.error}</Empty>}

            {artifactTab && arts.data && list.length === 0 && shownFolders.length === 0 && (
              <Empty
                title={items.length === 0 ? t('No artifacts yet') : filtered ? t('Nothing matches the search and filters') : folder ? t('This folder is empty') : t('Nothing here yet')}
                icon={folder ? <Folder size={20} /> : <LayoutGrid size={20} />}
              >
                {items.length === 0 ? (
                  t('Ask a thread for an HTML page, a document or a design – or import a file or a link. All results from all projects end up here.')
                ) : filtered ? (
                  <Button size="sm" variant="ghost" onClick={resetFilters} className="mt-1">
                    {t('Reset filters')}
                  </Button>
                ) : folder ? (
                  t('Use “Move to” in a card’s menu to put entries here.')
                ) : null}
              </Empty>
            )}

            {artifactTab && (list.length > 0 || shownFolders.length > 0) && (
              <div role="list" aria-label={t('Artifacts')} className={grid ? 'grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-x-[22px] gap-y-6' : 'flex flex-col gap-px'}>
                {shownFolders.map((x) => (
                  <div role="listitem" key={'folder:' + x.id} className="min-w-0">
                    {grid ? <FolderCard {...folderProps(x)} /> : <FolderRow {...folderProps(x)} />}
                  </div>
                ))}
                {list.map((a, i) => {
                  const Comp = grid ? EntryCard : EntryRow
                  return (
                    <div role="listitem" key={a.id} className="min-w-0">
                      <Comp
                        ref={(el) => {
                          cardRefs.current[i] = el
                        }}
                        {...entryProps(a, i)}
                      />
                    </div>
                  )
                })}
              </div>
            )}

            {f.tab === 'chats' &&
              (chats.length === 0 ? (
                <Empty title={t('No chats found')}>{filtered ? t('Change the search or project filter.') : null}</Empty>
              ) : (
                <div role="list" aria-label="Chats" className="flex flex-col gap-px">
                  {chats.map((t) => (
                    <button
                      role="listitem"
                      key={t.id}
                      onClick={() => s.openThread(t.projectId, t.id, t.title)}
                      className="flex min-h-[34px] items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-[120ms] outline-none hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
                    >
                      <HarnessLogo harness={t.harness} size={16} />
                      <span className="min-w-0 flex-1 truncate text-[14px] text-ink">
                        <Highlight text={t.title} q={q} />
                      </span>
                      <span className="max-w-[40%] flex-none truncate text-[12.5px] text-muted">
                        {projectName(t.projectId)} · {agoShort(t.updatedAt)}
                      </span>
                    </button>
                  ))}
                </div>
              ))}

            {f.tab === 'schedules' && <ScheduleList projectId={f.projectId} q={q} createSignal={scheduleSignal} />}
          </div>
        </div>
      </div>

      {actionMenu.anchor && menuEntry && <Menu items={withClose(actionItems(menuEntry), closeMenu)} anchor={actionMenu.anchor} onClose={closeMenu} width={250} label={t('Actions for {title}', { title: menuEntry.title })} />}
      {actionMenu.anchor && menuFolder && <Menu items={withClose(folderItems(menuFolder), closeMenu)} anchor={actionMenu.anchor} onClose={closeMenu} width={210} label={t('Actions for folder {name}', { name: menuFolder.name })} />}

      {importMode && (
        <ImportDialog
          projects={projects}
          initialMode={importMode}
          defaultProjectId={targetProject?.id}
          onClose={() => setImportMode(null)}
          onImported={(a) => {
            setImportMode(null)
            arts.reload()
            const item: LibraryItem = { ...a, projectName: projectName(a.projectId), threadTitle: null, threadHarness: null, fileName: null, excerpt: null, missing: false }
            if (folder) setFolders(moveToFolder(folders, a.id, folder.id))
            noteOpened(refOf(item))
            setOpen(item)
            s.setOpenedFocus({ kind: 'artifact', id: item.id })
          }}
        />
      )}
      {linkFor && (
        <ArtifactLinkDialog
          projectId={linkFor.projectId}
          target={linkFor.docId ? { kind: 'doc', id: linkFor.docId } : { kind: 'artifact', id: linkFor.id }}
          title={linkFor.title}
          onClose={() => setLinkFor(null)}
        />
      )}
      {renaming && (
        <NameDialog
          title={renaming.docId ? t('Rename doc') : t('Rename artifact')}
          label={t('Title')}
          initial={renaming.title}
          submitLabel={t('Rename')}
          onClose={() => setRenaming(null)}
          onSubmit={async (title) => {
            const r = renaming.docId ? await act('hub.docs.save', renaming.docId, { title }) : await act('hub.artifacts.rename', renaming.id, title)
            if (!r) return false
            setRenaming(null)
            if (renaming.docId) reloadDocs()
            else arts.reload()
            return true
          }}
        />
      )}
      {folderDialog && (
        <NameDialog
          title={folderDialog.mode === 'new' ? t('New folder') : t('Rename folder')}
          label={t('Name')}
          initial={folderDialog.mode === 'rename' ? folderDialog.folder.name : ''}
          submitLabel={folderDialog.mode === 'new' ? t('Create', undefined, 'folder') : t('Rename')}
          hint={t('Folders with entries come along when you switch devices; the entries stay in their projects.')}
          onClose={() => setFolderDialog(null)}
          onSubmit={(name) => {
            if (folderDialog.mode === 'rename') setFolders(renameFolder(folders, folderDialog.folder.id, name))
            else {
              const id = newId()
              let next = addFolder(folders, name, id, new Date().toISOString())
              if (folderDialog.moveKey) next = moveToFolder(next, folderDialog.moveKey, id)
              setFolders(next)
              toast.success(folderDialog.moveKey ? t('Folder “{name}” created and moved', { name: name.trim() }) : t('Folder “{name}” created', { name: name.trim() }))
            }
            setFolderDialog(null)
            return true
          }}
        />
      )}
      {deleting && (
        <DeleteDialog
          item={deleting}
          onClose={() => setDeleting(null)}
          onDone={() => {
            const key = deleting.id
            setDeleting(null)
            setPins(forgetKey(pins, key))
            setOpened(forgetKey(opened, key))
            if (folderOf.has(key)) setFolders(moveToFolder(folders, key, null))
            if (deleting.docId) reloadDocs()
            else arts.reload()
          }}
        />
      )}
    </main>
  )
}

function LayoutToggle({ value, onChange }: { value: LibraryFilters['layout']; onChange: (v: LibraryFilters['layout']) => void }) {
  const btn = (v: LibraryFilters['layout'], label: string, icon: ReactNode) => (
    <button
      aria-label={label}
      title={label}
      aria-pressed={value === v}
      onClick={() => onChange(v)}
      className={cx(
        'flex h-[26px] w-[30px] items-center justify-center rounded-[6px] transition-colors duration-[120ms] outline-none focus-visible:shadow-[0_0_0_2px_var(--c-accent)]',
        value === v ? 'bg-pop text-ink shadow-[0_1px_2px_rgba(0,0,0,0.14)]' : 'text-muted hover:text-ink'
      )}
    >
      {icon}
    </button>
  )
  return (
    <span role="group" aria-label={t('View', undefined, 'layout')} className="mx-1 flex h-8 flex-none items-center gap-0.5 rounded-lg bg-raised2 p-[3px]">
      {btn('grid', t('Grid'), <LayoutGrid size={14} />)}
      {btn('list', t('List'), <List size={15} />)}
    </span>
  )
}

function NameDialog({
  title,
  label,
  initial,
  submitLabel,
  hint,
  onClose,
  onSubmit
}: {
  title: string
  label: string
  initial: string
  submitLabel: string
  hint?: string
  onClose: () => void
  onSubmit: (value: string) => boolean | Promise<boolean>
}) {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!value.trim() || busy) return
    setBusy(true)
    const ok = await onSubmit(value.trim())
    if (!ok) setBusy(false)
  }
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={440}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!value.trim() || busy} onClick={() => void submit()}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <Field label={label} hint={hint}>
        <input
          className={inputCls}
          value={value}
          maxLength={200}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
          onFocus={(e) => e.currentTarget.select()}
        />
      </Field>
    </Modal>
  )
}

function DeleteDialog({ item, onClose, onDone }: { item: LibraryEntry; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    if (item.docId) {
      try {
        await invoke('hub.docs.delete', item.docId)
      } catch (err) {
        setBusy(false)
        return void toast.error(friendlyError(err))
      }
      setBusy(false)
      toast.success(t('“{title}” deleted', { title: item.title }))
      return onDone()
    }
    const r = await act('hub.artifacts.delete', item.id)
    setBusy(false)
    if (!r) return
    if (r.keptPaths.length) toast.info(t('Deleted. {count} file(s) outside the artifact folder were not touched: {list}', { count: r.keptPaths.length, list: r.keptPaths.join(', ') }))
    else toast.success(t('“{title}” deleted', { title: item.title }))
    onDone()
  }
  return (
    <Modal
      title={t('Delete “{title}”?', { title: item.title })}
      onClose={onClose}
      width={460}
      footer={
        <>
          <Button variant="ghost" data-autofocus onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => void submit()}>
            <Trash2 size={13} /> {t('Delete')}
          </Button>
        </>
      }
    >
      <p className="m-0 text-[13px] leading-normal text-text2">
        {item.docId || item.kind === 'link'
          ? t('Removes the entry from the library along with its versions and comments.')
          : t('Removes the entry from the library along with its versions and comments and the copy in the {product} data folder.', { product: PRODUCT_NAME })}{' '}
        {t('Files in your project folder stay untouched. This can’t be undone.')}
      </p>
    </Modal>
  )
}
