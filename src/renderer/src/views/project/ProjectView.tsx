import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BookText, ListTodo, Maximize2, MessageSquareText, Minimize2, PanelRight, PanelRightClose, Plus, Settings } from 'lucide-react'
import { PREF, usePref } from '../../lib/prefs'
import { ResizeHandle } from '../../components/ResizeHandle'
import { ErrorBoundary } from '../../components/ErrorBoundary'
import { HeaderLead } from '../../components/HeaderLead'
import { Button, IconButton } from '../../components/ui'
import { run } from '../../lib/api'
import { withKeys } from '../../lib/shortcuts'
import { isLooseChat, useCurrentProject, useStore } from '../../lib/store'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { ChatPane } from './ChatPane'
import { ContextTab } from './ContextTab'
import { ProjectDataProvider, useProjectData } from './ProjectData'
import { ArtifactLinkProvider } from '../../lib/artifactLinks'
import { ThreadsTab } from './ThreadsTab'
import { ThreadView } from './ThreadView'
import { ContentPanel, ShowContentButton } from './ContentPanel'
import { ShareButton } from '../../components/share/ShareDialog'
import { LostShareBanner } from '../../components/share/LostShareBanner'
import { CHAT_COLUMN_DEFAULT, CHAT_COLUMN_MIN, CHAT_COLUMN_PREF, ContentScope, contentVisible, setContentExpanded, setContentHidden, useContent } from '../../lib/contentTabs'
import { INBOX_PROJECT_ID } from '@shared/types'

function ProjectHeader() {
  const s = useStore()
  const { project } = useProjectData()
  const content = useContent(project.id)
  const narrow = contentVisible(content)
  return (
    <header className="drag @container flex h-12 min-w-0 flex-none items-center gap-1.5 px-3">
      <HeaderLead />
      {/* Symbol, Name und Menü des Projekts stehen in der Titelleiste (TitleBar) */}
      <span className="ml-auto flex items-center gap-1">
        <ShowContentButton scope={project.id} />
        {project.id !== INBOX_PROJECT_ID && <ShareButton projectId={project.id} compact={narrow} />}
        {/* Neben offenem Inhalt oder in schmaler Spalte (Container-Breite, nicht Fenster) nur das Symbol –
            sonst rutschen die Knöpfe unter das rechte Panel */}
        <button
          aria-label="Feedback senden"
          title="Feedback senden"
          className="no-drag flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap text-text2 transition-colors hover:bg-hover hover:text-ink"
          onClick={() => s.setDialog({ kind: 'feedback', projectId: project.id })}
        >
          <MessageSquareText size={15} strokeWidth={1.8} className="flex-none" />
          {!narrow && <span className="hidden @[460px]:inline">Feedback senden</span>}
        </button>
        <IconButton label="Projekteinstellungen" onClick={() => s.setDialog({ kind: 'projectSettings', projectId: project.id })}>
          <Settings size={16} strokeWidth={1.8} />
        </IconButton>
        {(!s.rightOpen || narrow) && (
          <IconButton
            label={withKeys('Seitenpanel einblenden', 'toggleRight')}
            onClick={() => {
              // Threads/Kontext und Inhalt teilen sich die rechte Seite
              if (narrow) setContentHidden(project.id, true)
              s.setRightOpen(true)
            }}
          >
            <PanelRight size={16} strokeWidth={1.8} />
          </IconButton>
        )}
      </span>
    </header>
  )
}

function LockedBanner() {
  const { project } = useProjectData()
  if (!project.lockedByDevice) return null
  return (
    <div className="flex items-center gap-3 border-b border-[#E6D3A8] bg-[#FFFBF0] px-4 py-2.5 text-[13px]">
      <span className="h-[7px] w-[7px] rounded-full bg-[#2F6FEB]" />
      <span className="flex-1">
        <b className="font-medium">Läuft jetzt auf {project.lockedByDevice}.</b> <span className="text-muted">Hier ist das Projekt gesperrt, damit nie zwei Geräte am selben Stand arbeiten.</span>
      </span>
      <Button size="sm" onClick={() => void run('handoff.reclaim', project.id).then((ok) => ok && toast.info('Projekt wird zurückgeholt …'))}>
        Zurückholen
      </Button>
    </div>
  )
}

const RIGHT_MIN = 340
const RIGHT_COLLAPSE = 260

/** Breite der Arbeitsfläche (Chat + Panel), neu bei Fenstergröße. */
function useAvailableWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(() => window.innerWidth)
  useEffect(() => {
    const el = ref.current?.parentElement
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    setW(el.clientWidth)
    return () => ro.disconnect()
  }, [ref])
  return w
}

function RightPanel() {
  const s = useStore()
  const { project, threads } = useProjectData()
  const [expanded, setExpanded] = usePref<boolean>('rightExpanded', false)
  const [widths, setWidths] = usePref<Record<string, number>>(PREF.rightWidths, {})
  const aside = useRef<HTMLElement>(null)
  const avail = useAvailableWidth(aside)
  const key = s.threadId ? 'thread' : s.rightTab
  const base = s.threadId ? 560 : s.rightTab === 'context' ? 500 : 420
  // Dem Chat bleiben mindestens 480 px
  const max = Math.max(RIGHT_MIN, avail - 480)
  const custom = widths[key]
  // Erweitert: breit, aber dem Chat bleiben mindestens 480 px (Prozent bezieht sich auf die Arbeitsfläche).
  const width = expanded ? `max(${base}px, min(900px, calc(100% - 480px)))` : custom ? Math.min(max, Math.max(RIGHT_MIN, custom)) : base
  const setWidth = (w: number) => {
    if (expanded) setExpanded(false)
    setWidths((prev) => ({ ...prev, [key]: w }))
  }
  const open = threads.filter((t) => t.status === 'needs_you').length
  const tab = (k: 'threads' | 'context', label: string, icon: ReactNode) => (
    <button
      role="tab"
      aria-selected={s.rightTab === k}
      onClick={() => {
        s.setRightTab(k)
        if (k === 'threads') s.closeThread()
      }}
      className={cx('flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] transition-colors', s.rightTab === k ? 'bg-active font-medium text-ink' : 'text-muted hover:bg-hover hover:text-ink')}
    >
      {icon}
      {label}
      {k === 'threads' && open > 0 && <span className="rounded-full bg-wait px-1.5 text-[10.5px] font-semibold text-wait-fg">{open}</span>}
    </button>
  )
  return (
    <aside ref={aside} aria-label="Threads und Kontext" className="resizable-col relative flex min-w-0 flex-none flex-col border-l border-line bg-surface transition-[width] duration-200" style={{ width }}>
      <ResizeHandle
        panel="right"
        label="Breite des Seitenpanels"
        width={typeof width === 'number' ? width : (aside.current?.getBoundingClientRect().width ?? base)}
        min={RIGHT_MIN}
        max={max}
        defaultWidth={base}
        collapseBelow={RIGHT_COLLAPSE}
        onCollapse={() => s.setRightOpen(false)}
        measure={() => aside.current?.getBoundingClientRect().width ?? base}
        onWidth={setWidth}
      />
      <div className="drag flex h-12 flex-none items-center gap-1 border-b border-line-soft px-2.5" role="tablist">
        {tab('threads', 'Threads', <ListTodo size={14} />)}
        {tab('context', 'Kontext', <BookText size={14} />)}
        <span className="ml-auto flex items-center gap-0.5">
          <IconButton label={withKeys('Neuer Thread', 'new')} className="h-7 w-7 text-muted" onClick={() => s.setDialog({ kind: 'newThread', projectId: project.id })}>
            <Plus size={16} />
          </IconButton>
          <IconButton
            label={expanded ? 'Verkleinern' : 'Erweitern'}
            className="h-7 w-7 text-muted"
            onClick={() => {
              // Erweitern/Verkleinern ersetzt eine gezogene Breite
              if (custom) setWidths((prev) => ({ ...prev, [key]: 0 }))
              setExpanded(!expanded)
            }}
          >
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </IconButton>
          <IconButton label={withKeys('Seitenpanel ausblenden', 'toggleRight')} className="h-7 w-7 text-muted" onClick={() => s.setRightOpen(false)}>
            <PanelRightClose size={16} />
          </IconButton>
        </span>
      </div>
      <ErrorBoundary label="Das Panel">
        {s.rightTab === 'context' ? <ContextTab /> : s.threadId ? <ThreadView key={s.threadId} threadId={s.threadId} /> : <ThreadsTab />}
      </ErrorBoundary>
    </aside>
  )
}

export function ProjectView() {
  const project = useCurrentProject()
  const s = useStore()
  if (!project)
    return (
      <main className="flex flex-1 flex-col">
        <div className="drag h-12" />
        <div className="m-auto flex flex-col items-center gap-3 text-center">
          <span className="title-20">Projekt nicht gefunden</span>
          <Button onClick={() => s.go('home')}>Zur Startseite</Button>
        </div>
      </main>
    )
  // Chat ohne Projekt: kein Projekt-Chat, kein Seitenpanel – der Thread füllt die Arbeitsfläche
  if (isLooseChat(s, project.id))
    return (
      <ProjectDataProvider project={project}>
        <ContentScope.Provider value={project.id}>
          <ProjectArtifactLinks>
            <InboxWorkspace projectId={project.id} />
          </ProjectArtifactLinks>
        </ContentScope.Provider>
      </ProjectDataProvider>
    )
  return (
    <ProjectDataProvider project={project}>
      <ContentScope.Provider value={project.id}>
        <ProjectArtifactLinks>
          <ProjectWorkspace projectId={project.id} />
        </ProjectArtifactLinks>
      </ContentScope.Provider>
    </ProjectDataProvider>
  )
}

/** Chat ohne Projekt: der Thread füllt die Fläche; offene Inhalte rechts daneben wie im Projekt. */
function InboxWorkspace({ projectId }: { projectId: string }) {
  const s = useStore()
  const content = useContent(projectId)
  const visible = contentVisible(content) && !!s.threadId
  const [chatW, setChatW] = usePref<number>(CHAT_COLUMN_PREF, CHAT_COLUMN_DEFAULT)
  const chatHidden = visible && content.expanded
  return (
    <div className="flex min-w-0 flex-1">
      {!chatHidden && (
        <main className={cx('relative flex min-w-0 flex-col', visible ? 'flex-none' : 'flex-1')} style={visible ? { width: Math.max(CHAT_COLUMN_MIN, chatW) } : undefined}>
          {/* Mit offenem Chat ist dessen Kopfzeile die Fensterleiste (eine Zeile wie bei claude.ai) */}
          {!s.threadId && <div className="drag h-12 flex-none" />}
          <div className="flex min-h-0 w-full flex-1 flex-col">
            <ErrorBoundary label="Der Chat">
              {s.threadId ? (
                <ThreadView key={s.threadId} threadId={s.threadId} />
              ) : (
                <div className="m-auto flex flex-col items-center gap-3 text-center">
                  <span className="title-20">Kein Chat gewählt</span>
                  <Button onClick={() => s.go('home')}>Neuer Chat</Button>
                </div>
              )}
            </ErrorBoundary>
          </div>
          {visible && (
            <ResizeHandle panel="left" label="Breite der Chat-Spalte" width={Math.max(CHAT_COLUMN_MIN, chatW)} min={CHAT_COLUMN_MIN} max={720} defaultWidth={CHAT_COLUMN_DEFAULT} onWidth={setChatW} />
          )}
        </main>
      )}
      {visible && <ContentPanel scope={projectId} chatHidden={chatHidden} onShowChat={() => setContentExpanded(projectId, false)} />}
    </div>
  )
}

/**
 * Projekt-Arbeitsfläche. Ohne offenen Inhalt: Projekt-Chat + Seitenpanel (Threads/Kontext). Mit Inhalt wie bei
 * claude.ai: links das Gespräch schmal (Projekt-Chat, oder der Thread, aus dem der Inhalt kam), rechts das Panel.
 */
function ProjectWorkspace({ projectId }: { projectId: string }) {
  const s = useStore()
  const content = useContent(projectId)
  const visible = contentVisible(content)
  const [chatW, setChatW] = usePref<number>(CHAT_COLUMN_PREF, CHAT_COLUMN_DEFAULT)
  const chatHidden = visible && content.expanded
  const conversation = visible && s.threadId ? <ThreadView key={s.threadId} threadId={s.threadId} /> : <ChatPane key={projectId} />
  return (
    <div className="flex min-w-0 flex-1">
      {!chatHidden && (
        <main className={cx('relative flex min-w-0 flex-col', visible ? 'flex-none' : 'flex-1')} style={visible ? { width: Math.max(CHAT_COLUMN_MIN, chatW) } : undefined}>
          <ProjectHeader />
          <LockedBanner />
          {projectId !== INBOX_PROJECT_ID && <LostShareBanner projectId={projectId} />}
          <ErrorBoundary label="Der Projekt-Chat">{conversation}</ErrorBoundary>
          {visible && (
            <ResizeHandle
              panel="left"
              label="Breite der Chat-Spalte"
              width={Math.max(CHAT_COLUMN_MIN, chatW)}
              min={CHAT_COLUMN_MIN}
              max={720}
              defaultWidth={CHAT_COLUMN_DEFAULT}
              onWidth={setChatW}
            />
          )}
        </main>
      )}
      {visible ? (
        <ContentPanel scope={projectId} chatHidden={chatHidden} onShowChat={() => setContentExpanded(projectId, false)} />
      ) : (
        s.rightOpen && <RightPanel />
      )}
    </div>
  )
}

/** Verweise auf Artefakte im Verlauf öffnen (Karte, Artefakt-Links, genannte Titel). */
function ProjectArtifactLinks({ children }: { children: ReactNode }) {
  const { artifacts } = useProjectData()
  return <ArtifactLinkProvider projectArtifacts={artifacts}>{children}</ArtifactLinkProvider>
}
