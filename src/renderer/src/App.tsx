import { useEffect } from 'react'
import { AboutDialog, DeleteProjectDialog, DevicesDialog, FeedbackDialog, ProjectSettingsDialog, RenameProjectDialog, ReorderProjectsDialog, ShortcutsDialog } from './components/appDialogs'
import { ErrorBoundary } from './components/ErrorBoundary'
import { HandoffDialog, NewProjectDialog, NewThreadDialog, SearchDialog } from './components/dialogs'
import { Sidebar } from './components/Sidebar'
import { Toasts } from './components/Toasts'
import { StoreProvider, useStore } from './lib/store'
import { ConnectorsView } from './views/ConnectorsView'
import { DocsView } from './views/DocsView'
import { HarnessView } from './views/HarnessView'
import { HomeView } from './views/HomeView'
import { LibraryView } from './views/LibraryView'
import { ProjectView } from './views/project/ProjectView'
import { ProjectsView } from './views/ProjectsView'
import { ScheduleView } from './views/ScheduleView'
import { SettingsView } from './views/SettingsView'

function Shortcuts() {
  const s = useStore()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey && !e.ctrlKey) {
        if (e.key === 'Escape' && !s.dialog) {
          const target = e.target as HTMLElement
          if (target.closest('.xterm') || document.querySelector('[data-popover-layer]')) return
          if (s.threadId) s.closeThread()
          else if (s.view === 'project' && s.rightTab === 'context') s.setRightTab('threads')
        }
        return
      }
      const k = e.key.toLowerCase()
      if (k === 'k') {
        e.preventDefault()
        s.setDialog(s.dialog?.kind === 'search' ? null : { kind: 'search' })
      } else if (k === 'n') {
        e.preventDefault()
        if (s.view === 'project' && s.projectId && !e.shiftKey) s.setDialog({ kind: 'newThread', projectId: s.projectId })
        else s.setDialog({ kind: 'newProject' })
      } else if (e.key === '\\') {
        e.preventDefault()
        s.toggleSidebar()
      } else if (e.key === '.') {
        if (s.view === 'project') {
          e.preventDefault()
          s.setRightOpen(!s.rightOpen)
        }
      } else if (e.key === ',') {
        e.preventDefault()
        s.openSettings('general')
      } else if (e.key === '/') {
        e.preventDefault()
        s.setDialog({ kind: 'shortcuts' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [s])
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
      return <SearchDialog onClose={close} />
    case 'newThread':
      return <NewThreadDialog projectId={d.projectId} onClose={close} />
    case 'handoff':
      return <HandoffDialog projectId={d.projectId} onClose={close} />
    case 'projectSettings':
      return <ProjectSettingsDialog projectId={d.projectId} onClose={close} />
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
  return (
    <div className="flex h-full bg-surface">
      <ErrorBoundary label="Die Seitenleiste">
        <Sidebar />
      </ErrorBoundary>
      <ErrorBoundary label="Diese Ansicht">
        {s.view === 'home' && <HomeView />}
        {s.view === 'project' && <ProjectView />}
        {s.view === 'projects' && <ProjectsView />}
        {s.view === 'library' && <LibraryView />}
        {s.view === 'harness' && <HarnessView />}
        {s.view === 'docs' && <DocsView />}
        {s.view === 'schedule' && <ScheduleView />}
        {s.view === 'connectors' && <ConnectorsView />}
        {s.view === 'settings' && <SettingsView />}
      </ErrorBoundary>
      <ErrorBoundary label="Der Dialog">
        <Dialogs />
      </ErrorBoundary>
      <Toasts />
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
