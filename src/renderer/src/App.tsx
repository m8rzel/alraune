import { useEffect, useState } from 'react'
import { ProjectSettingsDialog } from './components/project/ProjectSettingsDialog'
import { AboutDialog, DeleteProjectDialog, DevicesDialog, FeedbackDialog, RenameProjectDialog, ReorderProjectsDialog, ShortcutsDialog } from './components/appDialogs'
import { ErrorBoundary } from './components/ErrorBoundary'
import { CommandPalette } from './components/CommandPalette'
import { HandoffDialog, HandoffNotices, NewProjectDialog, NewThreadDialog } from './components/dialogs'
import { ConfirmHost, TooltipLayer } from './components/controls'
import { OnboardingGate } from './components/Onboarding'
import { Sidebar } from './components/Sidebar'
import { PeekEdge, PlaceBar, TitleBar, usePeek } from './components/TitleBar'
import { PREF, SIDEBAR_WIDTH, usePref } from './lib/prefs'
import { Toasts } from './components/Toasts'
import { inTerminal, matchShortcut, pinnedOrder, SHORTCUTS } from './lib/shortcuts'
import { invoke, onUiEvent } from './lib/api'
import { closeContent, contentVisible, getContent } from './lib/contentTabs'
import { setIncomingLink } from './lib/incoming-link'
import { StoreProvider, useStore } from './lib/store'
import { ConnectorsView } from './views/ConnectorsView'
import { SkillsView } from './views/SkillsView'
import { PluginsView } from './views/PluginsView'
import { DocsView } from './views/DocsView'
import { HarnessView } from './views/HarnessView'
import { HomeView } from './views/HomeView'
import { LibraryView } from './views/LibraryView'
import { ProjectView } from './views/project/ProjectView'
import { ProjectsView } from './views/ProjectsView'
import { SharedView } from './views/SharedView'
import { ScheduleView } from './views/ScheduleView'
import { SettingsDialog } from './components/settings/SettingsDialog'

function Shortcuts() {
  const s = useStore()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const hit = matchShortcut(e)
      if (!hit || e.defaultPrevented) return
      const def = SHORTCUTS.find((x) => x.id === hit.id)
      // Terminal behält seine Tasten (Esc, ⌘K = Löschen, ⌘N …)
      if (inTerminal(e.target) && !def?.inTerminal) return
      // Während der Einrichtung nur Suche und Hilfe, sonst wirkt alles unsichtbar darunter
      if (document.querySelector('[data-testid="onboarding"]') && hit.id !== 'search' && hit.id !== 'help' && hit.id !== 'escape') return
      switch (hit.id) {
        case 'escape': {
          // Dialoge und Popover schließen sich selbst; sonst Thread bzw. Kontext schließen
          if (s.dialog || s.settings || document.querySelector('[data-popover-layer]') || document.querySelector('[data-testid="onboarding"]')) return
          if (s.threadId) s.closeThread()
          else if (s.view === 'project' && s.rightTab === 'context') s.setRightTab('threads')
          return
        }
        case 'search':
          e.preventDefault()
          s.setDialog(s.dialog?.kind === 'search' ? null : { kind: 'search' })
          return
        case 'new':
          e.preventDefault()
          if (s.view === 'project' && s.projectId) s.setDialog({ kind: 'newThread', projectId: s.projectId })
          else s.setDialog({ kind: 'newProject' })
          return
        case 'newProject':
          e.preventDefault()
          s.setDialog({ kind: 'newProject' })
          return
        case 'toggleSidebar':
          e.preventDefault()
          s.toggleSidebar()
          return
        case 'navBack':
        case 'navForward':
          e.preventDefault()
          if (hit.id === 'navBack') s.goBack()
          else s.goForward()
          return
        case 'toggleRight':
          if (s.view === 'project') {
            e.preventDefault()
            s.setRightOpen(!s.rightOpen)
          }
          return
        case 'settings':
          // Öffnet den Einstellungsdialog (ein offener bleibt im aktuellen Bereich); kommt auch als Menü-Befehl
          e.preventDefault()
          s.openSettings()
          return
        case 'help':
          e.preventDefault()
          s.setDialog(s.dialog?.kind === 'shortcuts' ? null : { kind: 'shortcuts' })
          return
        case 'pinnedProject': {
          const id = pinnedOrder(s.projects)[hit.index ?? 0]
          if (id) {
            e.preventDefault()
            s.openProject(id)
          }
          return
        }
        default:
          return
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [s])
  // „Über Alraune“ aus dem App-Menü
  useEffect(() => onUiEvent((e) => e.type === 'app.about' && s.setDialog({ kind: 'about' })), [s])
  // „Einstellungen…“ (⌘,) aus dem App-Menü
  useEffect(() => onUiEvent((e) => e.type === 'app.settings' && s.openSettings()), [s])
  // alraune://link/… (Web-Ansicht „In Alraune öffnen“): Adresse abholen, „Mit mir geteilt“ zeigen und vorausfüllen –
  // auch beim Kaltstart, wenn das Ereignis vor dem Laden kam. Übernommen wird erst mit „Übernehmen“.
  useEffect(() => {
    const take = (): void =>
      void invoke('share.takeIncomingLink')
        .then((url) => {
          if (!url) return
          setIncomingLink(url)
          s.go('shared')
        })
        .catch(() => undefined)
    take()
    return onUiEvent((e) => e.type === 'link.incoming' && take())
  }, [s])
  // Wischgeste und Maustasten Zurück/Vor
  useEffect(() => onUiEvent((e) => e.type === 'nav.step' && (e.dir < 0 ? s.goBack() : s.goForward())), [s])
  // ⌘W kommt als Menü-Befehl (greift auch im iframe): Dialog schließen, sonst aktiven Inhalts-Tab, sonst das Fenster
  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type !== 'app.closeTab') return
        if (s.dialog || s.settings || document.querySelector('[role="dialog"], [data-popover-layer]')) {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          return
        }
        if (document.querySelector('[data-artifact-page]')) return // die Artefakt-Seite führt selbst zurück
        if (s.view === 'project' && s.projectId) {
          const st = getContent(s.projectId)
          const id = contentVisible(st) ? (st.active ?? st.tabs[0]?.id) : null
          if (id) return closeContent(s.projectId, id)
        }
        void invoke('ui.closeWindow')
      }),
    [s]
  )
  return null
}

function Dialogs() {
  const s = useStore()
  const close = () => s.setDialog(null)
  const d = s.dialog
  if (!d) return null
  switch (d.kind) {
    case 'newProject':
      return <NewProjectDialog onClose={close} initialPath={d.path} />
    case 'search':
      return <CommandPalette onClose={close} />
    case 'newThread':
      return <NewThreadDialog projectId={d.projectId} onClose={close} />
    case 'handoff':
      return <HandoffDialog projectId={d.projectId} threadIds={d.threadIds} onClose={close} />
    case 'projectSettings':
      return <ProjectSettingsDialog projectId={d.projectId} section={d.section} onClose={close} />
    case 'renameProject':
      return <RenameProjectDialog projectId={d.projectId} onClose={close} />
    case 'deleteProject':
      return <DeleteProjectDialog projectId={d.projectId} onClose={close} />
    case 'reorderProjects':
      return <ReorderProjectsDialog onClose={close} />
    case 'devices':
      return <DevicesDialog onClose={close} />
    case 'shortcuts':
      return <ShortcutsDialog onClose={close} />
    case 'about':
      return <AboutDialog onClose={close} />
    case 'feedback':
      return <FeedbackDialog projectId={d.projectId} onClose={close} />
  }
}

function Shell() {
  const s = useStore()
  const peek = usePeek()
  const [sidebarWidth] = usePref<number>(PREF.sidebarWidth, SIDEBAR_WIDTH.default)
  // Linke Kante des Inhalts: daran beginnt der Ortstitel; Kopfzeilen halten bis zum Ende von Pfeilen bzw. Ortstitel frei (HeaderLead)
  useEffect(() => {
    document.documentElement.style.setProperty('--main-left', `${s.sidebarCollapsed ? 0 : sidebarWidth}px`)
  }, [s.sidebarCollapsed, sidebarWidth])
  // Überlagerung: erst einhängen, dann im nächsten Bild aufgleiten; nach dem Wegfahren aushängen
  const [mounted, setMounted] = useState(false)
  const [shown, setShown] = useState(false)
  const peeking = s.sidebarCollapsed && peek.open
  // Umschalten (Klick, ⌘\) beendet ein laufendes Aufgleiten
  const { request: peekRequest } = peek
  useEffect(() => peekRequest(false, true), [s.sidebarCollapsed]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (peeking) {
      setMounted(true)
      const id = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)))
      return () => cancelAnimationFrame(id)
    }
    setShown(false)
    const t = window.setTimeout(() => setMounted(false), 200)
    return () => window.clearTimeout(t)
  }, [peeking])
  // Esc schließt die Überlagerung
  useEffect(() => {
    if (!peeking) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('[data-popover-layer]') && peek.request(false, true)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [peeking, peek])
  return (
    <div className="flex h-full bg-surface">
      <ErrorBoundary label="Die Seitenleiste">
        <Sidebar />
      </ErrorBoundary>
      <ErrorBoundary label="Diese Ansicht">
        {s.view === 'home' && <HomeView />}
        {s.view === 'project' && <ProjectView />}
        {s.view === 'projects' && <ProjectsView />}
        {s.view === 'shared' && <SharedView />}
        {s.view === 'library' && <LibraryView />}
        {s.view === 'harness' && <HarnessView />}
        {s.view === 'docs' && <DocsView />}
        {s.view === 'schedule' && <ScheduleView />}
        {s.view === 'connectors' && <ConnectorsView />}
        {s.view === 'skills' && <SkillsView />}
        {s.view === 'plugins' && <PluginsView />}
      </ErrorBoundary>
      {/* Fest positionierte Leisten NACH den Ansichten: Chromium sammelt die Ziehbereiche (app-region) in DOM-Reihenfolge,
          spätere gewinnen. Stünden sie davor, verschluckte der Ziehbereich der Kopfzeile darunter Hover und Klick am
          Umschalter (nur mit echter Maus – synthetische Testereignisse gehen am Fenstersystem vorbei). Bewusst in Kauf
          genommen: Tab erreicht Ortstitel und Titelleiste erst nach der Ansicht, den Ortstitel vor dem Umschalter (gegen die
          Leserichtung); vom Umschalter führt Tab weiter in die Seitenleiste. */}
      {/* Ortstitel unter der aufgleitenden Seitenleiste (Stapel und Ziehbereiche), Umschalter und Pfeile ganz oben */}
      <ErrorBoundary label="Der Ortstitel">
        <PlaceBar />
      </ErrorBoundary>
      <ErrorBoundary label="Die aufgleitende Seitenleiste">
        {s.sidebarCollapsed && <PeekEdge onPeek={(o) => peek.request(o)} />}
        {s.sidebarCollapsed && mounted && (
          <div
            data-ui-layer="Aufgleitende Seitenleiste"
            onMouseEnter={() => peek.request(true, true)}
            onMouseLeave={() => peek.request(false)}
            onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && peek.request(false)}
          >
            <Sidebar overlay shown={shown} />
          </div>
        )}
      </ErrorBoundary>
      <ErrorBoundary label="Die Titelleiste">
        <TitleBar onPeek={(o, now) => peek.request(o, now)} />
      </ErrorBoundary>
      {/* Einstellungen vor den übrigen Dialogen: Geräte, Suche oder Hilfe öffnen darüber */}
      <ErrorBoundary label="Die Einstellungen">
        <SettingsDialog />
      </ErrorBoundary>
      <ErrorBoundary label="Der Dialog">
        <Dialogs />
      </ErrorBoundary>
      <ErrorBoundary label="Die Einrichtung">
        <OnboardingGate />
      </ErrorBoundary>
      <Toasts />
      <HandoffNotices />
      <ConfirmHost />
      <TooltipLayer />
      <Shortcuts />
    </div>
  )
}

export function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  )
}
