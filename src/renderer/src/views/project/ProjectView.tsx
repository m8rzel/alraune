import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { BookText, ListTodo, Maximize2, MessageSquareText, Minimize2, Monitor, PanelRight, PanelRightClose, Plus, Settings } from 'lucide-react'
import { PREF, usePref } from '../../lib/prefs'
import { ResizeHandle } from '../../components/ResizeHandle'
import { ErrorBoundary } from '../../components/ErrorBoundary'
import { HeaderLead } from '../../components/HeaderLead'
import { Button, IconButton } from '../../components/ui'
import { invoke, useApi } from '../../lib/api'
import { startWithConfirm } from '../../components/handoffConfirm'
import { withKeys } from '../../lib/shortcuts'
import { isLooseChat, useCurrentProject, useStore, type RightTab } from '../../lib/store'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { askMoveSchedules } from '../../lib/scheduleMove'
import { ChatPane } from './ChatPane'
import { ContextTab } from './ContextTab'
import { ProjectDataProvider, useProjectData } from './ProjectData'
import { ArtifactLinkProvider } from '../../lib/artifactLinks'
import { ThreadLinkProvider, type ThreadLinkApi } from '../../lib/threadLinks'
import { ThreadsTab } from './ThreadsTab'
import { ThreadView } from './ThreadView'
import { ContentPanel, ShowContentButton } from './ContentPanel'
import { ShareButton } from '../../components/share/ShareDialog'
import { FolderBehindBanner } from '../../components/FolderBehindBanner'
import { LostShareBanner } from '../../components/share/LostShareBanner'
import { CHAT_COLUMN_DEFAULT, CHAT_COLUMN_MIN, CHAT_COLUMN_PREF, ContentScope, contentVisible, setContentExpanded, setContentHidden, useContent } from '../../lib/contentTabs'
import { isInbox } from '@shared/api/peers'
import { bringProjectHere } from '../../components/projectMenu'
import { RunaAvatar } from '../../components/runa/RunaFigure'
import { RunaPanel } from '../../components/runa/RunaPanel'
import { t } from '@shared/i18n'

function ProjectHeader() {
  const s = useStore()
  const { project } = useProjectData()
  const content = useContent(project.id)
  const narrow = contentVisible(content)
  return (
    <header className="drag @container flex h-12 min-w-0 flex-none items-center gap-1.5 px-3">
      <HeaderLead />
      {/* Icon, name and menu of the project are in the title bar (TitleBar) */}
      {!isInbox(project.id) && !project.device && !narrow && <ProjectGoal projectId={project.id} />}
      <span className="ml-auto flex items-center gap-1">
        <ShowContentButton scope={project.id} />
        {!project.device && !isInbox(project.id) && <ShareButton projectId={project.id} compact={narrow} />}
        {/* Feedback and settings of a project on another computer: over there */}
        {!project.device && (
          <>
            {/* Next to open content or in a narrow column (container width, not window) only the icon –
                otherwise the buttons slide under the right panel */}
            <button
              aria-label={t('Send feedback')}
              title={t('Send feedback')}
              className="no-drag flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] whitespace-nowrap text-text2 transition-colors hover:bg-hover hover:text-ink"
              onClick={() => s.setDialog({ kind: 'feedback', projectId: project.id })}
            >
              <MessageSquareText size={15} strokeWidth={1.8} className="flex-none" />
              {!narrow && <span className="hidden @[460px]:inline">{t('Send feedback')}</span>}
            </button>
            <IconButton label={t('Project settings')} onClick={() => s.setDialog({ kind: 'projectSettings', projectId: project.id })}>
              <Settings size={16} strokeWidth={1.8} />
            </IconButton>
          </>
        )}
        {(!s.rightOpen || narrow) && (
          <IconButton
            label={withKeys(t('Show side panel'), 'toggleRight')}
            onClick={() => {
              // Threads/context and content share the right side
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

/** What it is all for, next to the project's name. */
function ProjectGoal({ projectId }: { projectId: string }) {
  const goal = useApi('runa.brief', [projectId], (e) => e.type === 'runa.updated' || e.type === 'memory.updated').data?.goal
  if (!goal) return null
  return (
    <span title={goal} className="hidden min-w-0 truncate border-l border-line2 pl-3 text-[13px] text-text2 @[620px]:inline" data-testid="project-goal">
      {t('Goal: {goal}', { goal })}
    </span>
  )
}

function LockedBanner() {
  const { project } = useProjectData()
  if (project.device)
    return (
      <div data-testid="peer-banner" className="flex items-center gap-2.5 border-b border-line-soft bg-raised px-4 py-2 text-[13px]">
        <Monitor size={14} className="flex-none text-muted" />
        <span className="min-w-0 flex-1 truncate text-muted">
          <b className="font-medium text-ink">{t('Runs on {device}.', { device: project.device.name })}</b> {project.device.offline ? t('That computer isn’t reachable right now.') : t('You control it from here.')}
        </span>
        {!project.device.offline && (
          <Button size="sm" className="flex-none" title={t('Continue on this computer')} onClick={() => void bringProjectHere(project)}>
            {t('Bring here')}
          </Button>
        )}
      </div>
    )
  if (!project.lockedByDevice) return null
  const takeBack = async () => {
    const moveSchedules = await askMoveSchedules(project.id, project.lockedByDevice)
    if (moveSchedules !== null && (await startWithConfirm((o) => invoke('handoff.reclaim', project.id, { ...o, moveSchedules })))) toast.info(t('Taking the project back …'))
  }
  return (
    <div className="flex items-center gap-3 border-b border-[#E6D3A8] bg-[#FFFBF0] px-4 py-2.5 text-[13px]">
      <span className="h-[7px] w-[7px] rounded-full bg-faint" />
      <span className="flex-1">
        <b className="font-medium">{t('Now running on {device}.', { device: project.lockedByDevice })}</b> <span className="text-muted">{t('The project is locked here so that two devices never work on the same state.')}</span>
      </span>
      <Button size="sm" onClick={() => void takeBack()}>
        {t('Take back')}
      </Button>
    </div>
  )
}

const RIGHT_MIN = 340
const RIGHT_COLLAPSE = 260

/** Width of the workspace (chat + panel), recomputed on window resize. */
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
  // The chat keeps at least 480 px
  const max = Math.max(RIGHT_MIN, avail - 480)
  const custom = widths[key]
  // Expanded: wide, but the chat keeps at least 480 px (percent refers to the workspace).
  const width = expanded ? `max(${base}px, min(900px, calc(100% - 480px)))` : custom ? Math.min(max, Math.max(RIGHT_MIN, custom)) : base
  const setWidth = (w: number) => {
    if (expanded) setExpanded(false)
    setWidths((prev) => ({ ...prev, [key]: w }))
  }
  const open = threads.filter((t) => t.status === 'needs_you').length
  const tab = (k: RightTab, label: string, icon: ReactNode) => (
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
    <aside ref={aside} aria-label={t('Threads and context')} className="resizable-col relative flex min-w-0 flex-none flex-col border-l border-line bg-surface transition-[width] duration-200" style={{ width }}>
      <ResizeHandle
        panel="right"
        label={t('Side panel width')}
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
        {tab('context', t('Context'), <BookText size={14} />)}
        {/* On another computer Runa belongs to that one; @Runa in the chat reaches her there */}
        {!isInbox(project.id) && !project.device && tab('runa', 'Runa', <RunaAvatar size={22} className="-my-1" />)}
        <span className="ml-auto flex items-center gap-0.5">
          <IconButton label={withKeys(t('New thread'), 'new')} className="h-7 w-7 text-muted" onClick={() => s.setDialog({ kind: 'newThread', projectId: project.id })}>
            <Plus size={16} />
          </IconButton>
          <IconButton
            label={expanded ? t('Shrink') : t('Expand')}
            className="h-7 w-7 text-muted"
            onClick={() => {
              // Expand/shrink replaces a dragged width
              if (custom) setWidths((prev) => ({ ...prev, [key]: 0 }))
              setExpanded(!expanded)
            }}
          >
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </IconButton>
          <IconButton label={withKeys(t('Hide side panel'), 'toggleRight')} className="h-7 w-7 text-muted" onClick={() => s.setRightOpen(false)}>
            <PanelRightClose size={16} />
          </IconButton>
        </span>
      </div>
      <ErrorBoundary label={t('The panel')}>
        {s.rightTab === 'context' ? <ContextTab /> : s.rightTab === 'runa' && !project.device && !isInbox(project.id) ? <RunaPanel key={project.id} project={project} /> : s.threadId ? <ThreadView key={s.threadId} threadId={s.threadId} /> : <ThreadsTab />}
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
          <span className="title-20">{t('Project not found')}</span>
          <Button onClick={() => s.go('home')}>{t('Go to home')}</Button>
        </div>
      </main>
    )
  // Chat without a project: no project chat, no side panel – the thread fills the workspace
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

/** Chat without a project: the thread fills the area; open content to the right of it like in a project. */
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
          {/* With an open chat its header is the window bar (one row like on claude.ai) */}
          {!s.threadId && <div className="drag h-12 flex-none" />}
          <div className="flex min-h-0 w-full flex-1 flex-col">
            <ErrorBoundary label={t('The chat')}>
              {s.threadId ? (
                <ThreadView key={s.threadId} threadId={s.threadId} />
              ) : (
                <div className="m-auto flex flex-col items-center gap-3 text-center">
                  <span className="title-20">{t('No chat selected')}</span>
                  <Button onClick={() => s.go('home')}>{t('New chat')}</Button>
                </div>
              )}
            </ErrorBoundary>
          </div>
          {visible && (
            <ResizeHandle panel="left" label={t('Chat column width')} width={Math.max(CHAT_COLUMN_MIN, chatW)} min={CHAT_COLUMN_MIN} max={720} defaultWidth={CHAT_COLUMN_DEFAULT} onWidth={setChatW} />
          )}
        </main>
      )}
      {visible && <ContentPanel scope={projectId} chatHidden={chatHidden} onShowChat={() => setContentExpanded(projectId, false)} />}
    </div>
  )
}

/**
 * Project workspace. Without open content: project chat + side panel (threads/context). With content like on
 * claude.ai: the conversation narrow on the left (project chat, or the thread the content came from), the panel on the right.
 */
function ProjectWorkspace({ projectId }: { projectId: string }) {
  const s = useStore()
  const content = useContent(projectId)
  const visible = contentVisible(content)
  const [chatW, setChatW] = usePref<number>(CHAT_COLUMN_PREF, CHAT_COLUMN_DEFAULT)
  const chatHidden = visible && content.expanded
  const ownFolder = !isInbox(projectId) && !s.peerProjects.some((p) => p.id === projectId)
  const conversation = visible && s.threadId ? <ThreadView key={s.threadId} threadId={s.threadId} /> : <ChatPane key={projectId} />
  return (
    <div className="flex min-w-0 flex-1">
      {chatHidden && ownFolder && <FolderBehindBanner key={projectId} projectId={projectId} hidden />}
      {!chatHidden && (
        <main className={cx('relative flex min-w-0 flex-col', visible ? 'flex-none' : 'flex-1')} style={visible ? { width: Math.max(CHAT_COLUMN_MIN, chatW) } : undefined}>
          <ProjectHeader />
          <LockedBanner />
          {ownFolder && <LostShareBanner projectId={projectId} />}
          {ownFolder && <FolderBehindBanner key={projectId} projectId={projectId} />}
          <ErrorBoundary label={t('The project chat')}>{conversation}</ErrorBoundary>
          {visible && (
            <ResizeHandle
              panel="left"
              label={t('Chat column width')}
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

/** Open references to artifacts and threads in the history (card, links, mentioned titles). */
function ProjectArtifactLinks({ children }: { children: ReactNode }) {
  const { artifacts, threads, project } = useProjectData()
  const s = useStore()
  const links = useMemo<ThreadLinkApi>(
    () => ({
      find: (id) => {
        const th = threads.find((x) => x.id === id)
        return th && { done: th.status === 'done' || th.status === 'review', open: () => s.openThread(project.id, th.id, th.title) }
      }
    }),
    [threads, project.id, s]
  )
  return (
    <ThreadLinkProvider value={links}>
      <ArtifactLinkProvider projectArtifacts={artifacts}>{children}</ArtifactLinkProvider>
    </ThreadLinkProvider>
  )
}
