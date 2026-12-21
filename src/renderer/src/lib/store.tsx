// Globaler Oberflächen-Zustand: Ansicht, gewähltes Projekt, rechtes Panel, Dialoge.
import { readSidebarCollapsed, writeSidebarCollapsed } from './sidebarState'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AppInfo } from '@shared/ipc'
import { INBOX_PROJECT_ID, type Project } from '@shared/types'
import type { PieceKind, SharePiece } from '@shared/api/share'

/** Stück, das sich einzeln teilen lässt (Teilen-Dialog) */
export interface PieceRef {
  kind: PieceKind
  itemId: string
  title: string
}
import { useApi } from './api'
import { getPref, PREF, setPref } from './prefs'
import { canBack, canForward, emptyHistory, prune, step, visit, type NavHistory, type NavPlace } from './navHistory'
import { settingsAfterOpen, type SettingsSection } from './settingsSections'

/** Lokales „als ungelesen markiert“ eines Projekts beim Öffnen zurücksetzen. */
function clearProjectUnread(id: string): void {
  const map = getPref<Record<string, boolean>>(PREF.projectUnread, {})
  if (map[id]) {
    const next = { ...map }
    delete next[id]
    setPref(PREF.projectUnread, next)
  }
}

/** Startseite erneut aufgerufen (Seitenleiste „Neu“, Befehlspalette) */
export const HOME_AGAIN_EVENT = 'leitstand:home-again'

export type View = 'home' | 'project' | 'projects' | 'shared' | 'library' | 'docs' | 'schedule'
// Harnesses, Routing, Connectors, Skills, Plugins und Geräte sind Bereiche der Einstellungen (openSettings), keine Seiten mehr.
const VIEWS: readonly string[] = ['home', 'project', 'projects', 'shared', 'library', 'docs', 'schedule'] satisfies View[]
/** Bereiche der Projekteinstellungen (components/project/ProjectSettingsDialog.tsx). */
export type ProjectSettingsSection = 'general' | 'notifications' | 'memory' | 'routing' | 'environment' | 'tools' | 'usage' | 'advanced'
export type { SettingsSection } from './settingsSections'
export type RightTab = 'threads' | 'context'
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
  threadId: string | null
  rightOpen: boolean
  sidebarCollapsed: boolean
  dialog: DialogState
  /** Offener Einstellungsdialog mit Bereich, sonst null. Eigener Platz neben dialog: Geräte, Suche oder Hilfe öffnen darüber. */
  settings: SettingsSection | null
  /** Ohne Bereich: offener Dialog bleibt, wo er ist, sonst „Allgemein“ (lib/settingsSections.ts). */
  openSettings: (section?: SettingsSection) => void
  closeSettings: () => void
  recents: Recent[]
  projects: Project[]
  /** Eingebautes „Ohne Projekt“ für Chats (null, solange es noch keinen Chat gab). Nie Teil von projects. */
  inbox: Project | null
  /** Einzeln geteilte Stücke (Hüll-Projekte, sync/pieces.ts). Nie Teil von projects; angezeigt an ihrer Stelle (shownIn). */
  pieces: SharePiece[]
  /** Einzeln geteiltes Stück öffnen (Artefakt, Doc oder Chat) */
  openPiece: (p: Pick<SharePiece, 'projectId' | 'kind' | 'itemId' | 'title'>) => void
  projectsMissing: boolean
  /** true, sobald projects.list einmal geantwortet hat. */
  projectsLoaded: boolean
  reloadProjects: () => void
  info: AppInfo | undefined
  go: (view: View) => void
  openProject: (projectId: string) => void
  openThread: (projectId: string, threadId: string, title?: string) => void
  closeThread: () => void
  setRightTab: (t: RightTab) => void
  setRightOpen: (v: boolean) => void
  toggleSidebar: () => void
  setDialog: (d: DialogState) => void
  /** Ziel aus der Suche: DocsView/LibraryView öffnen es einmal und rufen dann clearFocus. */
  focus: FocusTarget | null
  openDoc: (projectId: string, docId: string) => void
  openArtifact: (artifactId: string) => void
  clearFocus: () => void
  /** Lokal geöffnetes Artefakt/Doc (Bibliotheksraster) bzw. null nach dem Schließen – für Zurück/Vor */
  openedFocus: FocusTarget | null
  setOpenedFocus: (t: FocusTarget | null) => void
  /** Zurück/Vor (Titelleiste, ⌘[ ⌘], Wischgeste) */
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
  const [threadId, setThreadId] = useState<string | null>(null)
  const [rightOpen, setRightOpen] = useState(true)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readSidebarCollapsed(localStorage))
  const [dialog, setDialog] = useState<DialogState>(null)
  const [recents, setRecents] = useState<Recent[]>(loadRecents)
  const [settings, setSettings] = useState<SettingsSection | null>(null)
  // stabil halten: Modal fokussiert neu, wenn sich onClose ändert – sonst spränge der Fokus bei jedem Hintergrund-Ereignis
  const closeSettings = useCallback(() => setSettings(null), [])
  const [focus, setFocus] = useState<FocusTarget | null>(null)
  // Geöffnetes Artefakt/Doc für den Verlauf (focus selbst wird nach dem Öffnen geleert)
  const [navFocus, setNavFocus] = useState<FocusTarget | null>(null)
  const [history, setHistory] = useState<NavHistory>(emptyHistory)

  // neue Nachricht = Aktivität: Reihenfolge „zuletzt“ in der Seitenleiste nachziehen
  const projectsApi = useApi('projects.list', [], (e) => e.type === 'projects.changed' || e.type === 'project.updated' || e.type === 'message.created')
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

  // Jeder neue Ort kommt in den Verlauf; nach Zurück/Vor ist der Ort schon der aktuelle Eintrag (visit tut dann nichts)
  const focusKey = navFocus ? `${navFocus.kind}:${navFocus.id}` : null
  useEffect(() => {
    const place: NavPlace = { view, projectId: view === 'project' || view === 'docs' ? projectId : null, threadId: view === 'project' ? threadId : null, focus: view === 'library' || view === 'docs' ? focusKey : null }
    setHistory((h) => visit(h, place))
  }, [view, projectId, threadId, focusKey])
  // Gelöschte Projekte aus dem Verlauf nehmen
  useEffect(() => {
    if (!projectsApi.data) return
    const ids = new Set(projectsApi.data.map((p) => p.id))
    setHistory((h) => prune(h, (p) => !p.projectId || p.projectId === INBOX_PROJECT_ID || ids.has(p.projectId)))
  }, [projectsApi.data])
  const navigate = useCallback(
    (dir: -1 | 1) => {
      const r = step(history, dir)
      if (!r) return
      const p = r.place
      setHistory(r.history)
      // Verlauf aus der Zeit vor dem Umzug in die Einstellungen kann noch frühere Seiten enthalten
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
      threadId,
      rightOpen,
      sidebarCollapsed,
      dialog,
      settings,
      openSettings: (section) => {
        setSettings((cur) => settingsAfterOpen(cur, section))
        // Die Suche schließt sich selbst; andere Dialoge (z. B. Teilen) bleiben darunter und sind nach dem Schließen wieder da
        setDialog((d) => (d?.kind === 'search' ? null : d))
      },
      closeSettings,
      recents,
      projects,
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
        // „Neu“ bei schon offener Startseite: ein laufender Inkognito-Chat wird damit verlassen (HomeView hört zu)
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
        clearProjectUnread(id)
        const p = projects.find((x) => x.id === id)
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
      setRightTab: (t) => {
        setRightTab(t)
        setRightOpen(true)
        if (t === 'context') setThreadId(null)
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
    [view, projectId, rightTab, threadId, rightOpen, sidebarCollapsed, dialog, settings, focus, recents, projects, projectsApi.data, projectsApi.missing, projectsApi.reload, infoApi.data, inboxApi.data, piecesApi.data, remember, history, navigate, navFocus, closeSettings]
  )
  return <Ctx.Provider value={store}>{children}</Ctx.Provider>
}

export function useStore(): Store {
  const s = useContext(Ctx)
  if (!s) throw new Error('StoreProvider fehlt')
  return s
}

export function useCurrentProject(): Project | null {
  const { projects, projectId, inbox, pieces } = useStore()
  if (inbox && projectId === inbox.id) return inbox
  return projects.find((p) => p.id === projectId) ?? pieces.find((x) => x.projectId === projectId)?.project ?? null
}

/** Hülle eines einzeln geteilten Stücks? */
export function pieceOf(s: Pick<Store, 'pieces'>, projectId: string | null | undefined): SharePiece | null {
  return projectId ? (s.pieces.find((x) => x.projectId === projectId) ?? null) : null
}

/** „Ohne Projekt“ oder ein einzeln geteilter Chat (der wie ein Chat ohne Projekt arbeitet und aussieht) */
export function isLooseChat(s: Pick<Store, 'pieces'>, projectId: string | null | undefined): boolean {
  return projectId === INBOX_PROJECT_ID || pieceOf(s, projectId)?.kind === 'thread'
}
