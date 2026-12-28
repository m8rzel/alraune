// Global UI state: view, selected project, right panel, dialogs.
import { readSidebarCollapsed, writeSidebarCollapsed } from './sidebarState'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AppInfo } from '@shared/ipc'
import { INBOX_COLOR, INBOX_NAME, INBOX_PROJECT_ID, type Project } from '@shared/types'
import { isInbox, peerInboxDevice, type PeerProject } from '@shared/api/peers'
import type { PieceKind, SharePiece } from '@shared/api/share'

/** Piece that can be shared individually (share dialog) */
export interface PieceRef {
  kind: PieceKind
  itemId: string
  title: string
}
import { useApi } from './api'
import { getPref, PREF, setPref } from './prefs'
import { canBack, canForward, emptyHistory, prune, step, visit, type NavHistory, type NavPlace } from './navHistory'
import { settingsAfterOpen, type SettingsSection } from './settingsSections'

/** Reset a project's local "marked as unread" when opening it. */
function clearProjectUnread(id: string): void {
  const map = getPref<Record<string, boolean>>(PREF.projectUnread, {})
  if (map[id]) {
    const next = { ...map }
    delete next[id]
    setPref(PREF.projectUnread, next)
  }
}

/** Home page opened again (sidebar "New", command palette) */
export const HOME_AGAIN_EVENT = 'leitstand:home-again'

export type View = 'home' | 'project' | 'runa' | 'projects' | 'chats' | 'shared' | 'library' | 'docs' | 'schedule'
// Harnesses, routing, connectors, skills, plugins and devices are sections of the settings (openSettings), no longer pages.
const VIEWS: readonly string[] = ['home', 'project', 'runa', 'projects', 'chats', 'shared', 'library', 'docs', 'schedule'] satisfies View[]
/** Sections of the project settings (components/project/ProjectSettingsDialog.tsx). */
export type ProjectSettingsSection = 'general' | 'notifications' | 'memory' | 'routing' | 'environment' | 'tools' | 'usage' | 'advanced'
export type { SettingsSection } from './settingsSections'
export type RightTab = 'threads' | 'context' | 'runa'
/** Page within the Context tab: overview ("All files") or the project's artifacts as a list. */
export type ContextPage = 'files' | 'artifacts'
export type DialogState =
  | { kind: 'newProject'; path?: string }
  | { kind: 'search' }
  | { kind: 'projectSettings'; projectId: string; section?: ProjectSettingsSection }
  | { kind: 'renameProject'; projectId: string }
  | { kind: 'deleteProject'; projectId: string }
  | { kind: 'reorderProjects' }
  | { kind: 'shortcuts' }
  | { kind: 'about' }
  | { kind: 'feedback'; projectId: string }
  | { kind: 'share'; projectId: string; threadId?: string | null; piece?: PieceRef | null }
  | { kind: 'newThread'; projectId: string }
  | { kind: 'handoff'; projectId: string; threadIds?: string[] }
  | null

interface Recent {
  type: 'project' | 'thread'
  id: string
  projectId: string
  title: string
}

interface Store {
  view: View
  projectId: string | null
  rightTab: RightTab
  contextPage: ContextPage
  threadId: string | null
  rightOpen: boolean
  sidebarCollapsed: boolean
  dialog: DialogState
  /** Open settings dialog with section, otherwise null. Its own slot next to dialog: devices, search or help open on top of it. */
  settings: SettingsSection | null
  /** Without section: an open dialog stays where it is, otherwise "General" (lib/settingsSections.ts). */
  openSettings: (section?: SettingsSection) => void
  closeSettings: () => void
  recents: Recent[]
  projects: Project[]
  /**
   * Projects on the user's other computers, controlled from here. Never part of projects, except that a project handed off
   * from here is in both: there as the locked copy, here as it really runs.
   */
  peerProjects: PeerProject[]
  /** Built-in "Ohne Projekt" for chats (null as long as there hasn't been a chat yet). Never part of projects. */
  inbox: Project | null
  /** Individually shared pieces (wrapper projects, sync/pieces.ts). Never part of projects; shown in their place (shownIn). */
  pieces: SharePiece[]
  /** Open an individually shared piece (artifact, doc or chat) */
  openPiece: (p: Pick<SharePiece, 'projectId' | 'kind' | 'itemId' | 'title'>) => void
  projectsMissing: boolean
  /** true once projects.list has answered once. */
  projectsLoaded: boolean
  reloadProjects: () => void
  info: AppInfo | undefined
  go: (view: View) => void
  openProject: (projectId: string) => void
  openThread: (projectId: string, threadId: string, title?: string) => void
  closeThread: () => void
  /** page only matters for the Context tab; without it the tab opens on the overview. */
  setRightTab: (t: RightTab, page?: ContextPage) => void
  setRightOpen: (v: boolean) => void
  toggleSidebar: () => void
  setDialog: (d: DialogState) => void
  /** Target from the search: DocsView/LibraryView open it once and then call clearFocus. */
  focus: FocusTarget | null
  openDoc: (projectId: string, docId: string) => void
  openArtifact: (artifactId: string) => void
  clearFocus: () => void
  /** Locally opened artifact/doc (library grid) or null after closing – for back/forward */
  openedFocus: FocusTarget | null
  setOpenedFocus: (t: FocusTarget | null) => void
  /** Back/forward (title bar, ⌘[ ⌘], swipe gesture) */
  canGoBack: boolean
  canGoForward: boolean
  goBack: () => void
  goForward: () => void
}

export type FocusTarget = { kind: 'doc'; projectId: string; id: string } | { kind: 'artifact'; id: string }

const Ctx = createContext<Store | null>(null)

const RECENTS_KEY = 'leitstand.recents'
function loadRecents(): Recent[] {
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]') as Recent[]
  } catch {
    return []
  }
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<View>('home')
  const [projectId, setProjectId] = useState<string | null>(null)
  const [rightTab, setRightTab] = useState<RightTab>('threads')
  const [contextPage, setContextPage] = useState<ContextPage>('files')
  const [threadId, setThreadId] = useState<string | null>(null)
  const [rightOpen, setRightOpen] = useState(true)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readSidebarCollapsed(localStorage))
  const [dialog, setDialog] = useState<DialogState>(null)
  const [recents, setRecents] = useState<Recent[]>(loadRecents)
  const [settings, setSettings] = useState<SettingsSection | null>(null)
  // keep stable: Modal refocuses when onClose changes – otherwise the focus would jump on every background event
  const closeSettings = useCallback(() => setSettings(null), [])
  const [focus, setFocus] = useState<FocusTarget | null>(null)
  // Opened artifact/doc for the history (focus itself is cleared after opening)
  const [navFocus, setNavFocus] = useState<FocusTarget | null>(null)
  const [history, setHistory] = useState<NavHistory>(emptyHistory)

  // new message = activity: update the "recent" order in the sidebar
  const projectsApi = useApi('projects.list', [], (e) => e.type === 'projects.changed' || e.type === 'project.updated' || e.type === 'message.created')
  const peersApi = useApi('peers.projects', [], (e) => e.type === 'peers.updated' || e.type === 'projects.changed')
  const infoApi = useApi('app.info', [])
  const inboxApi = useApi('projects.get', [INBOX_PROJECT_ID], (e) => e.type === 'projects.changed' || (e.type === 'project.updated' && e.projectId === INBOX_PROJECT_ID))
  const piecesApi = useApi('share.pieces', [], (e) => e.type === 'projects.changed' || e.type === 'share.updated' || e.type === 'thread.updated' || e.type === 'project.updated')

  const remember = useCallback((r: Recent) => {
    setRecents((prev) => {
      const next = [r, ...prev.filter((x) => !(x.type === r.type && x.id === r.id))].slice(0, 8)
      localStorage.setItem(RECENTS_KEY, JSON.stringify(next))
      return next
    })
  }, [])

  const projects = projectsApi.data ?? []
  const peerProjects = useMemo(() => peersApi.data ?? [], [peersApi.data])

  // Every new place goes into the history; after back/forward the place is already the current entry (visit then does nothing)
  const focusKey = navFocus ? `${navFocus.kind}:${navFocus.id}` : null
  useEffect(() => {
    const place: NavPlace = { view, projectId: view === 'project' || view === 'docs' ? projectId : null, threadId: view === 'project' ? threadId : null, focus: view === 'library' || view === 'docs' ? focusKey : null }
    setHistory((h) => visit(h, place))
  }, [view, projectId, threadId, focusKey])
  // Remove deleted projects from the history
  useEffect(() => {
    if (!projectsApi.data) return
    const ids = new Set([...projectsApi.data, ...peerProjects].map((p) => p.id))
    setHistory((h) => prune(h, (p) => !p.projectId || isInbox(p.projectId) || ids.has(p.projectId)))
  }, [projectsApi.data, peerProjects])
  const navigate = useCallback(
    (dir: -1 | 1) => {
      const r = step(history, dir)
      if (!r) return
      const p = r.place
      setHistory(r.history)
      // History from before the move into the settings can still contain former pages
      setView(VIEWS.includes(p.view) ? (p.view as View) : 'home')
      if (p.projectId) setProjectId(p.projectId)
      setThreadId(p.threadId)
      if (p.threadId) {
        setRightOpen(true)
        setRightTab('threads')
      }
      const [kind, ...rest] = p.focus?.split(':') ?? []
      const target: FocusTarget | null = kind === 'artifact' ? { kind: 'artifact', id: rest.join(':') } : kind === 'doc' && p.projectId ? { kind: 'doc', projectId: p.projectId, id: rest.join(':') } : null
      setNavFocus(target)
      setFocus(target)
      setDialog(null)
      setSettings(null)
    },
    [history]
  )

  const store = useMemo<Store>(
    () => ({
      view,
      projectId,
      rightTab,
      contextPage,
      threadId,
      rightOpen,
      sidebarCollapsed,
      dialog,
      settings,
      openSettings: (section) => {
        setSettings((cur) => settingsAfterOpen(cur, section))
        // The search closes itself; other dialogs (e.g. share) stay underneath and are there again after closing
        setDialog((d) => (d?.kind === 'search' ? null : d))
      },
      closeSettings,
      recents,
      projects,
      peerProjects,
      inbox: inboxApi.data ?? null,
      pieces: piecesApi.data ?? [],
      openPiece: (pc) => {
        setDialog(null)
        setSettings(null)
        if (pc.kind === 'thread') {
          setProjectId(pc.projectId)
          setView('project')
          setThreadId(pc.itemId)
          setNavFocus(null)
          remember({ type: 'thread', id: pc.itemId, projectId: pc.projectId, title: pc.title })
        } else if (pc.kind === 'doc') {
          setProjectId(pc.projectId)
          setFocus({ kind: 'doc', projectId: pc.projectId, id: pc.itemId })
          setNavFocus({ kind: 'doc', projectId: pc.projectId, id: pc.itemId })
          setView('docs')
        } else {
          setFocus({ kind: 'artifact', id: pc.itemId })
          setNavFocus({ kind: 'artifact', id: pc.itemId })
          setView('library')
        }
      },
      projectsMissing: projectsApi.missing,
      projectsLoaded: projectsApi.data !== undefined,
      reloadProjects: projectsApi.reload,
      info: infoApi.data,
      go: (v) => {
        // "New" while the home page is already open: a running incognito chat is left (HomeView listens)
        if (v === 'home') window.dispatchEvent(new Event(HOME_AGAIN_EVENT))
        setView(v)
        setNavFocus(null)
        setDialog(null)
        setSettings(null)
      },
      openProject: (id) => {
        setNavFocus(null)
        setSettings(null)
        setProjectId(id)
        setView('project')
        setThreadId(null)
        setContextPage('files')
        clearProjectUnread(id)
        const p = projects.find((x) => x.id === id) ?? peerProjects.find((x) => x.id === id)
        if (p) remember({ type: 'project', id, projectId: id, title: p.name })
      },
      openThread: (pid, tid, title) => {
        setProjectId(pid)
        setView('project')
        setRightOpen(true)
        setRightTab('threads')
        setThreadId(tid)
        setNavFocus(null)
        setSettings(null)
        if (title) remember({ type: 'thread', id: tid, projectId: pid, title })
      },
      closeThread: () => setThreadId(null),
      setRightTab: (t, page = 'files') => {
        setRightTab(t)
        setContextPage(page)
        setRightOpen(true)
        if (t !== 'threads') setThreadId(null)
      },
      setRightOpen,
      toggleSidebar: () =>
        setSidebarCollapsed((v) => {
          writeSidebarCollapsed(localStorage, !v)
          return !v
        }),
      setDialog,
      focus,
      openDoc: (pid, id) => {
        setProjectId(pid)
        setFocus({ kind: 'doc', projectId: pid, id })
        setNavFocus({ kind: 'doc', projectId: pid, id })
        setView('docs')
        setDialog(null)
        setSettings(null)
      },
      openArtifact: (id) => {
        setFocus({ kind: 'artifact', id })
        setNavFocus({ kind: 'artifact', id })
        setView('library')
        setDialog(null)
        setSettings(null)
      },
      clearFocus: () => setFocus(null),
      openedFocus: navFocus,
      setOpenedFocus: setNavFocus,
      canGoBack: canBack(history),
      canGoForward: canForward(history),
      goBack: () => navigate(-1),
      goForward: () => navigate(1)
    }),
    [view, projectId, rightTab, contextPage, threadId, rightOpen, sidebarCollapsed, dialog, settings, focus, recents, projects, peerProjects, projectsApi.data, projectsApi.missing, projectsApi.reload, infoApi.data, inboxApi.data, piecesApi.data, remember, history, navigate, navFocus, closeSettings]
  )
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>
}

export function useStore(): Store {
  const s = useContext(Ctx)
  if (!s) throw new Error('StoreProvider fehlt')
  return s
}

/** "No project" of another computer (chats only, nothing else of it is needed here) */
function peerInbox(id: string, deviceId: string, name = ''): Project {
  return {
    id, name: INBOX_NAME, path: '', color: INBOX_COLOR, instructions: '', coordinatorSessionId: null, coordinatorModel: null, coordinatorHarness: null, coordinatorEffort: null,
    lockedByDevice: null, lockedAt: null, pinned: false, archived: false, location: 'local', createdAt: '', updatedAt: '', device: { id: deviceId, name }
  }
}

export function useCurrentProject(): Project | null {
  const { projects, peerProjects, projectId, inbox, pieces } = useStore()
  const elsewhere = peerInboxDevice(projectId)
  const chats = useApi('peers.chats', elsewhere ? [] : null, (e) => e.type === 'peers.updated')
  if (inbox && projectId === inbox.id) return inbox
  if (projectId && elsewhere) return peerInbox(projectId, elsewhere, chats.data?.find((c) => c.device.id === elsewhere)?.device.name)
  // Handed off from here: the project as it runs over there comes before the locked copy
  const there = peerProjects.find((p) => p.id === projectId)
  if (there) return there
  return projects.find((p) => p.id === projectId) ?? pieces.find((x) => x.projectId === projectId)?.project ?? null
}

/** Wrapper of an individually shared piece? */
export function pieceOf(s: Pick<Store, 'pieces'>, projectId: string | null | undefined): SharePiece | null {
  return projectId ? (s.pieces.find((x) => x.projectId === projectId) ?? null) : null
}

/** "Ohne Projekt" or an individually shared chat (which works and looks like a chat without a project) */
export function isLooseChat(s: Pick<Store, 'pieces'>, projectId: string | null | undefined): boolean {
  return isInbox(projectId) || pieceOf(s, projectId)?.kind === 'thread'
}
