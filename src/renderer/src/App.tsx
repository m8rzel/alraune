import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { ProjectSettingsDialog } from './components/project/ProjectSettingsDialog'
import { AboutDialog, DeleteProjectDialog, FeedbackDialog, RenameProjectDialog, ReorderProjectsDialog, ShortcutsDialog } from './components/appDialogs'
import { ErrorBoundary } from './components/ErrorBoundary'
import { CommandPalette } from './components/CommandPalette'
import { HandoffDialog, HandoffNotices, NewProjectDialog, NewThreadDialog } from './components/dialogs'
import { ConfirmHost, TooltipLayer } from './components/controls'
import { OnboardingGate } from './components/Onboarding'
import { Sidebar } from './components/Sidebar'
import { PeekEdge, PlaceBar, TitleBar, usePeek } from './components/TitleBar'
import { PREF, SIDEBAR_WIDTH, usePref } from './lib/prefs'
import { Toasts } from './components/Toasts'
import { inTerminal, matchShortcut, pinnable, pinnedOrder, SHORTCUTS } from './lib/shortcuts'
import { invoke, onUiEvent } from './lib/api'
import { closeContent, contentVisible, getContent } from './lib/contentTabs'
import { setIncomingLink } from './lib/incoming-link'
import { StoreProvider, useStore } from './lib/store'
import { useSidebarReport } from './lib/sidebarReport'
import { ChatsView } from './views/ChatsView'
import { DocsView } from './views/DocsView'
import { HomeView } from './views/HomeView'
import { LibraryView } from './views/LibraryView'
import { ProjectView } from './views/project/ProjectView'
import { ProjectsView } from './views/ProjectsView'
import { SharedView } from './views/SharedView'
import { ShareDialog } from './components/share/ShareDialog'
import { RunaView } from './views/RunaView'
import { ScheduleView } from './views/ScheduleView'
import { SettingsDialog } from './components/settings/SettingsDialog'

function Shortcuts() {
  const s = useStore()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const hit = matchShortcut(e)
      if (!hit || e.defaultPrevented) return
      const def = SHORTCUTS.find((x) => x.id === hit.id)
      // The terminal keeps its keys (Esc, ⌘K = clear, ⌘N …)
      if (inTerminal(e.target) && !def?.inTerminal) return
      // During setup only search and help, otherwise everything would act invisibly underneath
      if (document.querySelector('[data-testid="onboarding"]') && hit.id !== 'search' && hit.id !== 'help' && hit.id !== 'escape') return
      switch (hit.id) {
        case 'escape': {
          // Dialogs and popovers close themselves; otherwise close the thread or context
          if (s.dialog || s.settings || document.querySelector('[data-popover-layer]') || document.querySelector('[data-testid="onboarding"]')) return
          if (s.threadId) s.closeThread()
          else if (s.view === 'project' && s.rightTab !== 'threads') s.setRightTab('threads')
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
          // Opens the settings dialog (an open one stays in its current section); also arrives as a menu command
          e.preventDefault()
          s.openSettings()
          return
        case 'help':
          e.preventDefault()
          s.setDialog(s.dialog?.kind === 'shortcuts' ? null : { kind: 'shortcuts' })
          return
        case 'pinnedProject': {
          const id = pinnedOrder(pinnable(s.projects, s.peerProjects))[hit.index ?? 0]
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
  // "About Alraune" from the app menu
  useEffect(() => onUiEvent((e) => e.type === 'app.about' && s.setDialog({ kind: 'about' })), [s])
  // "Settings…" (⌘,) from the app menu
  useEffect(() => onUiEvent((e) => e.type === 'app.settings' && s.openSettings()), [s])
  // alraune://link/… (web view "Open in Alraune"): fetch the address, show "Shared with me" and pre-fill –
  // also on a cold start, when the event came before loading. It is only imported with "Import".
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
  // Swipe gesture and mouse buttons back/forward
  useEffect(() => onUiEvent((e) => e.type === 'nav.step' && (e.dir < 0 ? s.goBack() : s.goForward())), [s])
  // ⌘W arrives as a menu command (also works in the iframe): close the dialog, otherwise the active content tab, otherwise the window
  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type !== 'app.closeTab') return
        if (s.dialog || s.settings || document.querySelector('[role="dialog"], [data-popover-layer]')) {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          return
        }
        if (document.querySelector('[data-artifact-page]')) return // the artifact page handles going back itself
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
    case 'shortcuts':
      return <ShortcutsDialog onClose={close} />
    case 'about':
      return <AboutDialog onClose={close} />
    case 'feedback':
      return <FeedbackDialog projectId={d.projectId} onClose={close} />
    case 'share':
      return <ShareDialog projectId={d.projectId} threadId={d.threadId} piece={d.piece ?? null} onClose={close} />
  }
}

function Shell() {
  const s = useStore()
  const peek = usePeek()
  useSidebarReport()
  const [sidebarWidth] = usePref<number>(PREF.sidebarWidth, SIDEBAR_WIDTH.default)
  // Left edge of the content: the place title starts there; headers keep clear up to the end of the arrows or place title (HeaderLead)
  useEffect(() => {
    document.documentElement.style.setProperty('--main-left', `${s.sidebarCollapsed ? 0 : sidebarWidth}px`)
  }, [s.sidebarCollapsed, sidebarWidth])
  // Overlay: mount first, then slide in on the next frame; unmount after sliding away
  const [mounted, setMounted] = useState(false)
  const [shown, setShown] = useState(false)
  const peeking = s.sidebarCollapsed && peek.open
  // Toggling (click, ⌘\) ends a running slide-in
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
  // Esc closes the overlay
  useEffect(() => {
    if (!peeking) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('[data-popover-layer]') && peek.request(false, true)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [peeking, peek])
  return (
    <div className="flex h-full bg-surface">
      <ErrorBoundary label={t('The sidebar')}>
        <Sidebar />
      </ErrorBoundary>
      <ErrorBoundary label={t('This view')}>
        {s.view === 'home' && <HomeView />}
        {s.view === 'project' && <ProjectView />}
        {s.view === 'projects' && <ProjectsView />}
        {s.view === 'chats' && <ChatsView />}
        {s.view === 'shared' && <SharedView />}
        {s.view === 'library' && <LibraryView />}
        {s.view === 'docs' && <DocsView />}
        {s.view === 'runa' && <RunaView />}
        {s.view === 'schedule' && <ScheduleView />}
      </ErrorBoundary>
      {/* Fixed-position bars AFTER the views: Chromium collects the drag regions (app-region) in DOM order,
          later ones win. If they came before, the drag region of the header underneath would swallow hover and click on the
          toggle (only with a real mouse – synthetic test events bypass the window system). Deliberately accepted:
          Tab reaches the place title and title bar only after the view, the place title before the toggle (against the
          reading direction); from the toggle Tab continues into the sidebar. */}
      {/* Place title under the sliding-in sidebar (stacking and drag regions), toggle and arrows on top */}
      <ErrorBoundary label={t('The location title')}>
        <PlaceBar />
      </ErrorBoundary>
      <ErrorBoundary label={t('The sliding sidebar')}>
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
      <ErrorBoundary label={t('The title bar')}>
        <TitleBar onPeek={(o, now) => peek.request(o, now)} />
      </ErrorBoundary>
      {/* Settings before the other dialogs: devices, search or help open on top of it */}
      <ErrorBoundary label={t('The settings')}>
        <SettingsDialog />
      </ErrorBoundary>
      <ErrorBoundary label={t('The dialog')}>
        <Dialogs />
      </ErrorBoundary>
      <ErrorBoundary label={t('The setup')}>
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
