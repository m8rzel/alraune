import { DeliveryNote } from '../../components/DeliveryNote'
import { useEffect, useMemo, useRef, useState } from 'react'
import { groupSteps, stepCount, stepRows, type StepRow } from '@shared/steps'
import { toolImageNote, toolLabel } from '@shared/tool-labels'
import { HarnessLogo } from '../../components/HarnessLogo'
import { splitAttachments } from '@shared/attachments'
import { withSyncedFiles } from '@shared/synced-files'
import { harnessesFor, quotasFor } from '@shared/harness-pick'
import { splitTags } from '@shared/tags'
import { MessageFiles } from '../../components/sync/Transfers'
import { MessageTags } from '../../components/composer/Tags'
import { ChatFilesDialog, FileMarksProvider, ResultFilesBlock } from '../../components/ResultFiles'
import { isLocal, type ResultFile, type ResultFilesMeta } from '@shared/result-files'
import {
  ArrowRightLeft,
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  CirclePause,
  Maximize2,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Copy,
  CornerDownRight,
  Files,
  FolderInput,
  FolderOpen,
  GitBranch,
  Info,
  Laptop,
  PanelRight,
  Play,
  Route,
  Smartphone,
  Square,
  TerminalSquare,
  Trash2,
  X
} from 'lucide-react'
import { WorkdirArtifactsBar } from '../../components/hub/WorkdirArtifacts'
import type { Artifact, HarnessId, Message } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS, INBOX_PROJECT_ID, THREAD_STATUS_LABELS } from '@shared/types'
import { ActivityCard } from '../../components/ActivityCard'
import { FromCoordinator } from '../../components/FromCoordinator'
import { ArtifactPreview } from '../../components/ArtifactPreview'
import { useOpenContent } from '../../lib/contentTabs'
import { useSimulatorTab } from '../../components/simulator/useSimulatorTab'
import { Composer, type ComposerHandle } from '../../components/Composer'
import { LimitAccounts } from '../../components/HarnessAccounts'
import { HarnessPicker } from '../../components/composer/HarnessPicker'
import { UsageRing } from '../../components/composer/UsageRing'
import { DecisionCard } from '../../components/DecisionCard'
import { Markdown } from '../../components/Markdown'
import { MenuButton, type MenuEntry } from '../../components/Menu'
import { UserText } from '../../components/UserText'
import { SelectionReply } from '../../components/SelectionReply'
import { continueInNewThread, MessageShell, quoteFor } from '../../components/MessageActions'
import { MoveThreadDialog } from '../../components/MoveThreadDialog'
import { confirmDeleteThread } from '../../components/deleteThread'
import { VirtualList } from '../../components/VirtualList'
import { TerminalView } from '../../components/TerminalView'
import { Button, Chip, Empty, IconButton, Spinner } from '../../components/ui'
import { act, invoke, onUiEvent, run, useApi } from '../../lib/api'
import { startWithConfirm } from '../../components/handoffConfirm'
import { useStickToBottom } from '../../lib/stickToBottom'
import { useWindowFocused } from '../../lib/seen'
import { cx, STATUS_CHIP } from '../../lib/format'
import { isLooseChat, useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { useProjectData } from './ProjectData'
import { ArtifactCard } from './ArtifactCard'
import { THREAD_TAB_EVENT, takeThreadTab, ThreadChanges } from './ThreadChanges'
import { ThreadDetails } from './ThreadDetails'
import { PRODUCT_NAME } from '@shared/brand'
import { HeaderLead } from '../../components/HeaderLead'
import { ShareButton } from '../../components/share/ShareDialog'
import { localeTag, t, tn } from '@shared/i18n'

type Item = { type: 'msg'; m: Message } | { type: 'steps'; list: Message[] }

const group = (messages: Message[]): Item[] => groupSteps(messages).map((x) => (Array.isArray(x) ? { type: 'steps', list: x } : { type: 'msg', m: x }))

/** Readable names ("List files") instead of raw commands. */
const stepLabel = (m: Message) => {
  if (m.kind === 'activity') return m.content
  if (m.kind === 'result_files') return toolImageNote(m.content)
  return toolLabel(typeof m.meta.name === 'string' && m.meta.name ? m.meta.name : m.content.split(/[\s(]/)[0], m.meta.input)
}

/**
 * One quiet line "23 steps" for everything between two answers, as in the Claude app. Opened: the steps in plain words, then
 * the browser and simulator cards and the images. Commands and output only after a click on a step.
 * open/onToggle from outside: the state survives unmounting and remounting by the virtualization.
 */
function StepsLine({ list, open, onToggle }: { list: Message[]; open: boolean; onToggle: () => void }) {
  const count = stepCount(list)
  const cards = list.filter((m) => m.kind === 'activity' || m.kind === 'result_files')
  // Without tool calls the cards say it all themselves
  const rows = list.some((m) => m.kind === 'tool_use' || m.kind === 'tool_result') ? stepRows(list, stepLabel) : []
  return (
    <div className="flex flex-col gap-1.5">
      <button onClick={onToggle} aria-expanded={open} data-testid="steps-line" className="-ml-1.5 flex items-center gap-1 self-start rounded-md px-1.5 py-0.5 text-left read-[13px] text-muted hover:bg-hover hover:text-ink">
        {tn(count, '{count} step', '{count} steps')}
        {open ? <ChevronDown size={13} className="flex-none" /> : <ChevronRight size={13} className="flex-none" />}
      </button>
      {open && (
        <div className="flex flex-col gap-2 border-l-2 border-line-soft pl-3">
          {rows.length > 0 && (
            <div className="flex flex-col">
              {rows.map((r) => (
                <StepLine key={r.id} row={r} />
              ))}
            </div>
          )}
          {cards.map((m) => {
            if (m.kind === 'activity') return <ActivityCard key={m.id} message={m} />
            const meta = m.meta as unknown as ResultFilesMeta
            return <ResultFilesBlock key={m.id} files={meta.files ?? []} root={meta.root ?? null} device={meta.device} note={toolImageNote(m.content) || undefined} />
          })}
        </div>
      )}
    </div>
  )
}

function StepLine({ row }: { row: StepRow }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col gap-1">
      <button type="button" disabled={!row.details.length} onClick={() => setOpen((o) => !o)} aria-expanded={open} className={cx('-ml-1.5 max-w-full self-start truncate rounded-md px-1.5 py-0.5 text-left read-[13px] enabled:hover:bg-hover enabled:hover:text-ink', open ? 'text-ink' : 'text-muted')}>
        {row.label}
        {row.count > 1 && <span className="text-faint"> · {row.count}×</span>}
      </button>
      {open && (
        <div className="mb-1 flex flex-col gap-1 rounded-[10px] border border-line-soft bg-raised p-2">
          {row.details.map((m) => (
            <pre key={m.id} className={cx('selectable m-0 max-h-[160px] overflow-auto font-mono read-[11.5px] leading-[1.5] break-words whitespace-pre-wrap', m.kind === 'tool_result' ? 'text-muted' : 'text-ink2')}>
              {m.content.length > 1200 ? m.content.slice(0, 1200) + ' …' : m.content}
            </pre>
          ))}
        </div>
      )}
    </div>
  )
}

type ChecklistItem = { id: string; text: string; state: string }

function StepIcon({ state, running }: { state: string; running: boolean }) {
  if (state === 'done')
    return (
      <span className="mt-[2px] flex h-4 w-4 flex-none items-center justify-center rounded-full bg-[#8A8985]">
        <Check size={10} strokeWidth={3.4} color="#fff" />
      </span>
    )
  // Not running: no open ring, it looks like a spinner even when it stands still
  if (state === 'doing' && !running)
    return (
      <span title={t('Started, run is paused')} className="mt-[2px] flex h-4 w-4 flex-none items-center justify-center text-muted">
        <CirclePause size={16} />
      </span>
    )
  if (state === 'doing') return <span title={t('In progress', undefined, 'step')} className="mt-[2px] box-border h-4 w-4 flex-none animate-spin-slow rounded-full border-2 border-accent border-r-transparent" />
  return <span className="mt-[2px] box-border h-4 w-4 flex-none rounded-full border-[1.5px] border-dashed border-line3" />
}

/**
 * Running checklist like in the Claude app: docked as a bar directly above the input field, so the topic and
 * current step stay visible no matter how far the history below grows. Collapsed one row
 * (current step, counter), expanded the whole list.
 */
function ChecklistDock({ items, running }: { items: ChecklistItem[]; running: boolean }) {
  const [open, setOpen] = useState(false)
  if (items.length === 0) return null
  const done = items.filter((c) => c.state === 'done').length
  const allDone = done === items.length
  const current = items.find((c) => c.state === 'doing') ?? items.find((c) => c.state === 'todo') ?? items[items.length - 1]
  return (
    <div className="relative z-0 mx-3 -mb-[9px] overflow-hidden rounded-t-[14px] border border-b-0 border-line2 bg-raised pb-[9px]">
      {open && (
        <div className="flex max-h-[38vh] flex-col gap-2 overflow-y-auto border-b border-line-soft px-3.5 pt-3 pb-2.5" aria-label={t('All steps')}>
          {items.map((c) => (
            <div key={c.id} className={cx('flex items-start gap-2.5 read-[13.5px]', c.state === 'done' ? 'text-muted line-through decoration-line3' : c.state === 'todo' ? 'text-muted' : 'text-ink')}>
              <StepIcon state={c.state} running={running} />
              <span className="min-w-0">{c.text}</span>
            </div>
          ))}
        </div>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={open ? t('Collapse steps') : t('Show all steps')}
        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left read-[13px] hover:bg-hover"
      >
        {allDone ? <StepIcon state="done" running={false} /> : <StepIcon state={current.state === 'todo' && running ? 'doing' : current.state} running={running} />}
        <span className={cx('min-w-0 flex-1 truncate', allDone ? 'text-muted' : 'text-ink')}>{allDone ? t('All steps done') : current.text}</span>
        <span className="flex-none read-[12px] leading-[1.35] text-muted tabular-nums">
          {done}/{items.length}
        </span>
        {open ? <ChevronDown size={14} className="flex-none text-muted" /> : <ChevronUp size={14} className="flex-none text-muted" />}
      </button>
    </div>
  )
}

/** Compact like in the Claude app: counter, current step, the rest behind "Show N more steps". */
function Checklist({ items, running = true }: { items: ChecklistItem[]; running?: boolean }) {
  const [open, setOpen] = useState(false)
  if (items.length === 0) return null
  const done = items.filter((c) => c.state === 'done').length
  const current = items.find((c) => c.state === 'doing') ?? items.find((c) => c.state === 'todo') ?? items[items.length - 1]
  const shown = open ? items : [current]
  const rest = items.length - 1
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line-soft bg-raised px-4 py-3">
      <span className="read-[12px] leading-[1.35] text-muted">
        {t('{done} of {total} done', { done, total: items.length })}
      </span>
      {shown.map((c) => (
        <div key={c.id} className={cx('flex items-start gap-2.5 read-[14px]', c.state === 'done' ? 'text-muted line-through decoration-line3' : c.state === 'todo' ? 'text-muted' : 'text-ink')}>
          <StepIcon state={c.state} running={running} />
          <span className="min-w-0">{c.text}</span>
        </div>
      ))}
      {rest > 0 && (
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1 self-start read-[13px] text-muted hover:text-ink">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {open ? t('Show less') : tn(rest, 'Show {count} more step', 'Show {count} more steps')}
        </button>
      )}
    </div>
  )
}

function reminderAt(kind: 'h1' | 'h3' | 'tomorrow' | 'week'): string {
  if (kind === 'tomorrow') {
    const d = new Date()
    d.setDate(d.getDate() + 1)
    d.setHours(9, 0, 0, 0)
    return d.toISOString()
  }
  const hours = kind === 'h1' ? 1 : kind === 'h3' ? 3 : 24 * 7
  return new Date(Date.now() + hours * 3600_000).toISOString()
}

export function ThreadView({ threadId }: { threadId: string }) {
  const s = useStore()
  const { project, artifacts } = useProjectData()
  // Chat without a project: no device switch, no changes view (no Git), "back" leads to the home page
  const inbox = isLooseChat(s, project.id)
  const back = inbox ? () => s.go('home') : s.closeThread
  const detail = useApi('threads.get', [threadId], (e) => (e.type === 'thread.updated' || e.type === 'checklist.updated' || e.type === 'decision.updated' || e.type === 'message.created') && 'threadId' in e && e.threadId === threadId)
  // On another computer: its harnesses, accounts and levels; changing the harness, terminal, Finder and moving only over there
  const there = project.device
  const harness = useApi('harness.list', there ? [project.id] : [], (e) => e.type === 'harness.updated')
  const quotas = useApi('quota.list', there ? [project.id] : [], (e) => e.type === 'harness.updated')
  const accounts = useApi('accounts.thread', [threadId], (e) => e.type === 'harness.updated' || (e.type === 'thread.updated' && e.threadId === threadId) || e.type === 'project.updated')
  // SSH location: last checked harness status at the target (installed/signed in) for the picker
  const sshLoc = !there && project?.location?.startsWith('ssh:') ? project.location : null
  const remoteCheck = useApi('locations.lastCheck', sshLoc && project ? [project.id, sshLoc] : null, (e) => e.type === 'harness.updated' || (e.type === 'project.updated' && e.projectId === project?.id))
  const current = detail.data?.thread.harness
  const [remoteUnavailable, remoteWarnings] = useMemo(() => {
    const out: Partial<Record<HarnessId, string>> = {}
    const warn: Partial<Record<HarnessId, string>> = {}
    if (there) {
      for (const h of HARNESS_IDS) if (h !== current) out[h] = t('Can only be switched on {device}', { device: there.name })
      return [out, warn]
    }
    const host = sshLoc?.slice(4)
    for (const h of remoteCheck.data?.harnesses ?? []) {
      if (!h.installed) out[h.harness] = t('Not installed on {host}', { host })
      // Only presumably expired: don't select automatically, but allow "try anyway" by hand
      else if (h.loggedIn === false && (h.detail?.startsWith('Login vermutlich') || h.detail?.startsWith('Sign-in probably'))) warn[h.harness] = t('On {host}: sign-in probably expired', { host })
      else if (h.loggedIn === false) out[h.harness] = t('Not signed in on {host}', { host })
    }
    // Technical limits at the remote location: keep selectable, but name them clearly
    const loc = project?.location ?? 'local'
    if (loc !== 'local') {
      const ssh = loc.startsWith('ssh:') ? loc.slice(4) : null
      const container = loc.startsWith('docker:') ? loc.slice(7) : null
      if (!out.opencode && !warn.opencode)
        warn.opencode = ssh
          ? t('OpenCode only runs locally so far – on {host} the run aborts', { host: ssh })
          : container
            ? t('OpenCode only runs locally so far – in container {name} the run aborts', { name: container })
            : t('OpenCode only runs locally so far – at {location} the run aborts', { location: loc })
      if (!out.grok && !warn.grok)
        warn.grok = ssh
          ? t('Grok on {host} without {product} tools (checklist, decisions, artifacts)', { host: ssh, product: PRODUCT_NAME })
          : container
            ? t('Grok in container {name} without {product} tools (checklist, decisions, artifacts)', { name: container, product: PRODUCT_NAME })
            : t('Grok at {location} without {product} tools (checklist, decisions, artifacts)', { location: loc, product: PRODUCT_NAME })
    }
    return [out, warn]
  }, [remoteCheck.data, sshLoc, project?.location, there?.name, current]) // eslint-disable-line react-hooks/exhaustive-deps
  const [tab, setTab] = useState<'log' | 'terminal' | 'changes'>('log')
  const costs = useApi('threads.costs', [threadId], (e) => e.type === 'thread.updated' && e.threadId === threadId)
  const [live, setLive] = useState<Record<string, string>>({})
  const [pendingSwitch, setPendingSwitch] = useState<{ harness: HarnessId; mode: 'once' | 'rule' } | null>(null)
  const [pendingModel, setPendingModel] = useState<{ model: string | null; effort: string | null } | null>(null)
  // Reply: quote into the input field once (then free again, like in the project chat)
  const [draft, setDraft] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (draft === undefined) return
    const tm = setTimeout(() => setDraft(undefined), 0)
    return () => clearTimeout(tm)
  }, [draft])
  const [preview, setPreviewDialog] = useState<Artifact | null>(null)
  const openContent = useOpenContent()
  // In a project as a tab in the content panel, otherwise as a dialog
  const setPreview = (a: Artifact) => openContent({ kind: 'artifact', artifactId: a.id, title: a.title }) || setPreviewDialog(a)
  const [moving, setMoving] = useState(false)
  const openSimulator = useSimulatorTab(threadId, openContent)
  // Details on the right: closed for chats without a project (calm column), on demand for project threads
  const [showDetails, setShowDetails] = useState(false)
  // Result files: saved tiles and – for older replies – existing files mentioned in the text (read only)
  const [filesOpen, setFilesOpen] = useState(false)
  const chatFiles = useApi('files.ofThread', [threadId], (e) => e.type === 'message.created' && e.threadId === threadId && e.message.kind === 'result_files')
  // Files mentioned in the text: on open and after every run (not on every message – reads the whole history)
  const textFiles = useApi('files.inText', [threadId], (e) => e.type === 'message.created' && e.threadId === threadId && e.message.kind === 'result_files')
  const runStatus = detail.data?.thread.status
  const reloadText = textFiles.reload
  useEffect(() => {
    if (runStatus && runStatus !== 'running' && runStatus !== 'queued') reloadText()
  }, [runStatus, reloadText])
  const retroFiles = useMemo(() => new Map((textFiles.data ?? []).map((g) => [g.messageId, g.files])), [textFiles.data])
  const markFiles = useMemo<ResultFile[]>(() => [...(chatFiles.data ?? []), ...(textFiles.data ?? []).flatMap((g) => g.files)], [chatFiles.data, textFiles.data])
  const fileCount = markFiles.length
  const projectList = useApi('projects.list', inbox ? [] : null)
  const sessions = useApi('threads.sessions', [threadId], (e) => e.type === 'thread.updated' && e.threadId === threadId)
  const scroller = useRef<HTMLDivElement>(null)
  const composer = useRef<ComposerHandle>(null)
  // Stick to the bottom as long as the user hasn't scrolled up (thread switch/tab: back to the bottom)
  const { stick, showJump, scrollProps, jumpToEnd } = useStickToBottom(scroller, threadId)
  const [openTools, setOpenTools] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    setTab(takeThreadTab(threadId) ?? 'log')
    const onTab = (e: Event) => {
      const det = (e as CustomEvent<{ threadId: string; tab: 'changes' }>).detail
      if (det?.threadId === threadId) setTab(takeThreadTab(threadId) ?? det.tab)
    }
    window.addEventListener(THREAD_TAB_EVENT, onTab)
    setPendingSwitch(null)
    setPendingModel(null)
    setLive({})
    // Start the harness for the next message already (saves the CLI start on send) – only once the thread
    // stays open for a while, so clicking through doesn't start processes and end them right away
    const warmTimer = setTimeout(() => invoke('threads.prewarm', threadId).catch(() => {}), 2500)
    return () => {
      clearTimeout(warmTimer)
      window.removeEventListener(THREAD_TAB_EVENT, onTab)
    }
  }, [threadId])

  useEffect(
    () =>
      onUiEvent((e) => {
        if (e.type === 'message.delta' && e.threadId === threadId)
          setLive((p) => {
            return { ...p, [e.messageId]: (p[e.messageId] ?? '') + e.text }
          })
        if (e.type === 'message.created' && e.threadId === threadId) {
          const streamId = typeof e.message.meta.streamId === 'string' ? e.message.meta.streamId : e.message.id
          setLive((p) => {
            if (!(streamId in p)) return p
            const n = { ...p }
            delete n[streamId]
            return n
          })
        }
      }),
    [threadId]
  )

  const d = detail.data
  // Read as soon as the chat is open in the focused window, also when a run finishes while you are watching
  const unread = !!d && d.thread.id === threadId && d.thread.unread
  const focused = useWindowFocused()
  useEffect(() => {
    if (unread && focused) invoke('threads.markRead', threadId).catch(() => {})
  }, [unread, focused, threadId])

  // Routine notes (routing, own worktree, own chat folder) are in the detail panel; warnings like
  // "works directly in the project folder" stay in the history
  const items = useMemo(
    () => group((d?.messages ?? []).filter((m) => !(inbox && m.kind === 'status' && m.meta.workdir))),
    [d?.messages, inbox]
  )
  useEffect(() => {
    stick.current = true
  }, [tab, stick])
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [items.length, live, tab])

  if (detail.error && !d)
    return (
      <div className="flex flex-col">
        <div className="flex items-center gap-2 border-b border-line-soft px-3.5 py-2.5">
          <IconButton label={inbox ? t('Go to home') : t('Back to threads')} className="h-6 w-6" onClick={back}>
            <ChevronLeft size={16} />
          </IconButton>
          <span className="text-[14px] font-medium">Thread</span>
        </div>
        <div className="p-4">
          <Empty title={detail.missing ? t('Thread view is not available yet') : t('Couldn’t load the thread')}>{detail.error}</Empty>
        </div>
      </div>
    )
  if (!d)
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    )

  const th = d.thread
  const chip = STATUS_CHIP[th.status]
  const usedDecisionIds = new Set(d.messages.filter((m) => m.kind === 'decision_card').map((m) => m.meta.decisionId as string))
  const firstCardFor = new Map<string, string>()
  for (const m of d.messages) if (m.kind === 'decision_card' && typeof m.meta.decisionId === 'string' && !firstCardFor.has(m.meta.decisionId)) firstCardFor.set(m.meta.decisionId, m.id)
  const looseDecisions = d.decisions.filter((x) => !usedDecisionIds.has(x.id) && x.status === 'open')
  const firstUserIdx = items.findIndex((i) => i.type === 'msg' && i.m.role === 'user')
  const isRunning = th.status === 'running' || th.status === 'queued'
  // Replies from the harness – not the coordinator's tasks
  const lastAnswerIdx = items.findLastIndex((i) => i.type === 'msg' && i.m.role !== 'user' && i.m.role !== 'coordinator' && i.m.kind === 'text')
  /** Text of the user message before a reply (for "Retry"). */
  const prevUserText = (idx: number): string | null => {
    for (let k = idx - 1; k >= 0; k--) {
      const it = items[k]
      if (it.type === 'msg' && it.m.role === 'user' && it.m.kind === 'text') return it.m.content
    }
    return null
  }
  // Project moved or (without a project) just this chat
  const lockedBy = project.lockedByDevice ?? th.lockedByDevice
  const canResume = !lockedBy && (th.status === 'stopped' || th.status === 'failed')
  const hl = HARNESS_LABELS[th.harness] ?? th.harness
  const nextHarness = pendingSwitch?.harness ?? th.harness
  // Several accounts: list and levels as seen by the accounts this thread uses
  const accountIds = Object.fromEntries(Object.entries(accounts.data ?? {}).map(([h, a]) => [h, a.accountId])) as Partial<Record<HarnessId, string>>
  const harnessList = harnessesFor(harness.data, accountIds)
  const levels = quotasFor(quotas.data, accountIds)
  const info = harnessList?.find((h) => h.id === nextHarness)
  const account = info?.accounts?.find((a) => a.id === accountIds[nextHarness])
  const remoteLogin = !(project.location || 'local').startsWith('local')
  const accountFixed = accounts.data?.[nextHarness]?.source === 'project'
  const switching = nextHarness !== th.harness
  const model = switching ? (pendingModel?.model ?? null) : th.model
  const effort = switching ? (pendingModel?.effort ?? null) : th.effort
  const threadArtifacts = artifacts.filter((a) => a.threadId === threadId)
  const usesBrowser = d.messages.some((m) => m.kind === 'activity' && m.meta.activity === 'browser')
  const usesApps = d.messages.some((m) => m.kind === 'activity' && m.meta.activity === 'app')
  const device = there?.name ?? s.info?.deviceName ?? t('this device', undefined, 'on')

  const send = async (text: string) => {
    // On send jump to the end and follow the stream
    stick.current = true
    const opts = pendingSwitch ? { harness: pendingSwitch.harness, switchMode: pendingSwitch.mode } : undefined
    const ok = await run('threads.send', threadId, text, opts)
    if (ok) {
      if (pendingSwitch?.mode === 'rule') toast.success(t('Remembered as a rule: {harness}', { harness: HARNESS_LABELS[pendingSwitch.harness] }))
      setPendingSwitch(null)
      setPendingModel(null)
      detail.reload()
    }
    return ok
  }
  // Limit message: go on with another account of the same harness – only on click, never on its own
  const continueWith = async (h: HarnessId, accountId: string) => {
    stick.current = true
    // The other computer takes the account on its own, not with the message
    if (there && !(await run('accounts.setThread', threadId, h, accountId))) return
    if (!(await run('threads.send', threadId, t('Continue where you left off.'), there ? undefined : { harness: h, accountId }))) return
    accounts.reload()
    detail.reload()
  }
  const lastLimitId = lockedBy ? undefined : d.messages.findLast((m) => m.kind === 'error' && m.meta.limit === true && typeof m.meta.accountId === 'string')?.id
  const applyModel = async (m: string | null, e: string | null) => {
    const res = await act('threads.setModel', th.id, m, e, nextHarness)
    if (!res) return
    if (switching) setPendingModel({ model: m, effort: e })
    else detail.reload()
  }
  const copy = (text: string, done: string) => void navigator.clipboard.writeText(text).then(() => toast.success(done))
  const setReminder = (iso: string | null) => void run('threads.setReminder', threadId, iso).then((ok) => ok && toast.success(iso ? t('Reminder set') : t('Reminder removed')))

  const moreItems = (): MenuEntry[] => [
    isRunning
      ? { label: t('Stop'), icon: <Square size={14} />, onSelect: () => void run('threads.stop', threadId) }
      : { label: t('Resume'), icon: <Play size={14} />, disabled: canResume ? false : lockedBy ? t('Running on {device}', { device: lockedBy }) : t('Only for stopped or failed threads'), onSelect: () => void run('threads.resume', threadId) },
    {
      label: t('Reminder'),
      icon: <Bell size={14} />,
      hint: th.reminderAt ? new Date(th.reminderAt).toLocaleString(localeTag(), { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : undefined,
      submenu: [
        { label: t('In 1 hour'), onSelect: () => setReminder(reminderAt('h1')) },
        { label: t('In 3 hours'), onSelect: () => setReminder(reminderAt('h3')) },
        { label: t('Tomorrow at 9 am'), onSelect: () => setReminder(reminderAt('tomorrow')) },
        { label: t('In a week'), onSelect: () => setReminder(reminderAt('week')) },
        ...(th.reminderAt ? [{ kind: 'separator' } as MenuEntry, { label: t('Remove reminder'), danger: true, onSelect: () => setReminder(null) } as MenuEntry] : [])
      ]
    },
    {
      label: t('Mark as done'),
      icon: <CircleCheck size={14} />,
      disabled: th.status === 'done' ? t('Already done') : false,
      onSelect: () => void run('threads.setStatus', threadId, 'done').then((ok) => ok && toast.success(t('Marked as done')))
    },
    ...(there ? [] : [{ label: tab === 'terminal' ? t('Show history') : t('Open terminal'), icon: <TerminalSquare size={14} />, onSelect: () => setTab(tab === 'terminal' ? 'log' : 'terminal') } as MenuEntry]),
    { kind: 'separator' },
    { label: t('Files in this chat'), icon: <Files size={14} />, hint: fileCount ? String(fileCount) : undefined, onSelect: () => setFilesOpen(true) },
    ...(there
      ? []
      : [
          {
            label: t('Working folder in Finder'),
            icon: <FolderOpen size={14} />,
            disabled: th.worktreePath ? false : t('No working folder yet'),
            onSelect: () => th.worktreePath && void invoke('ui.revealPath', th.worktreePath).then((ok) => !ok && toast.error(t('Folder not found')))
          } as MenuEntry
        ]),
    { label: t('Copy branch'), icon: <GitBranch size={14} />, disabled: th.branch ? false : t('No own branch'), onSelect: () => th.branch && copy(th.branch, t('Branch copied')) },
    { label: t('Copy thread ID'), icon: <Copy size={14} />, onSelect: () => copy(th.id, t('Thread ID copied')) },
    ...(there ? [] : [{ label: t('View routing rules'), icon: <Route size={14} />, onSelect: () => s.openSettings('routing') } as MenuEntry])
  ]
  const moveItems = (): MenuEntry[] => [
    {
      label: t('To another device'),
      description: inbox ? t('moves this chat') : t('moves the whole project'),
      icon: <Laptop size={14} />,
      // Individually shared chat (own envelope): travels to your own devices via sync, not via handoff
      disabled: lockedBy
        ? t('Currently running on {device}', { device: lockedBy })
        : inbox && project.id !== INBOX_PROJECT_ID
          ? t('Shared individually – your other devices get the chat through sync')
          : false,
      onSelect: () => s.setDialog(inbox ? { kind: 'handoff', projectId: INBOX_PROJECT_ID, threadIds: [th.id] } : { kind: 'handoff', projectId: project.id })
    } satisfies MenuEntry,
    {
      label: inbox ? t('Into a project') : t('Into another project'),
      description: t('with history, costs and artifacts'),
      icon: <FolderInput size={14} />,
      disabled: isRunning ? t('Stop first – the thread is working') : lockedBy ? t('Currently running on {device}', { device: lockedBy }) : false,
      onSelect: () => setMoving(true)
    }
  ]

  const renderMsg = (m: Message, idx: number) => {
    // Live text only while the message in the DB still counts as "streaming"; after that the finished text counts
    // (thread messages are finalized via updateMessage, without a new message.created).
    const streaming = m.meta.streaming === true && live[m.id] !== undefined && th.status === 'running'
    const content = streaming ? live[m.id] : m.content || (live[m.id] ?? '')
    // Completed checklist of an earlier run, at its place in the history
    if (m.kind === 'status' && m.meta.checklistSnapshot && Array.isArray(m.meta.items))
      return <Checklist key={m.id} items={m.meta.items as ChecklistItem[]} running={false} />
    if (m.kind === 'decision_card') {
      const dec = d.decisions.find((x) => x.id === m.meta.decisionId)
      if (!dec || firstCardFor.get(dec.id) !== m.id) return null
      return <DecisionCard key={m.id} decision={dec} onAnswered={detail.reload} />
    }
    // Created/changed artifact: card to open it (one per artifact and reply)
    if (m.kind === 'artifact') return <ArtifactCard key={m.id} m={m} />
    if (m.kind === 'result_files') {
      const meta = m.meta as unknown as ResultFilesMeta
      return <ResultFilesBlock key={m.id} files={meta.files ?? []} root={meta.root ?? null} device={meta.device} note={m.content || undefined} attached={meta.attached} />
    }
    if (m.role === 'user') {
      // Attachments as tiles above the bubble, never as path text
      // Attachments as tiles, tasks (e.g. "Design") as pills – neither ever as raw text
      const withTags = splitAttachments(content)
      const tagged = splitTags(withTags.text)
      const parts = { text: tagged.text, attachments: withSyncedFiles(withTags.attachments, m.meta) }
      return (
        <MessageShell key={m.id} m={m} text={parts.text} align="end" locked={!!lockedBy} onReply={() => setDraft(quoteFor(parts.text))}>
          <MessageTags list={tagged.tags} />
          <MessageFiles list={parts.attachments} meta={m.meta} messageId={m.id} projectId={m.projectId} />
          {parts.text.trim() && <div className="selectable max-w-[400px] rounded-[18px] bg-userbubble px-4 py-[11px] read-[15px] leading-[1.55] break-words whitespace-pre-wrap"><UserText text={parts.text} /></div>}
          <DeliveryNote meta={m.meta} />
          {idx === firstUserIdx && (m.meta.forwarded || m.meta.source === 'chat') ? (
            <span className="flex items-center gap-1 read-[12px] leading-[1.35] text-faint">
              <CornerDownRight size={12} /> {t('Forwarded from the project chat')}
            </span>
          ) : null}
        </MessageShell>
      )
    }
    if (m.kind === 'status')
      return (
        <div key={m.id} className="flex items-center gap-1.5 read-[13px] text-muted">
          <Info size={13} className="flex-none" /> <span className="min-w-0">{content}</span>
          {m.meta.interrupted === true && canResume && d.messages.at(-1)?.id === m.id && (
            <button onClick={() => void run('threads.resume', threadId)} className="inline-flex h-6 flex-none items-center gap-1 rounded-md bg-ink px-2 read-[12px] font-medium whitespace-nowrap text-surface hover:opacity-90">
              <Play size={11} /> {t('Resume')}
            </button>
          )}
        </div>
      )
    if (m.kind === 'error')
      return (
        <div key={m.id} className="selectable rounded-xl border border-[#F1D2CD] bg-[#FDF6F5] px-3 py-2.5 read-[13px] text-[#A33A31]">
          {content}
          {m.id === lastLimitId && (!there || th.harness === m.meta.harness) && <LimitAccounts message={m} current={th.harness} harness={harness.data} fixed={accounts.data} onPick={continueWith} />}
        </div>
      )
    // Task or message from the coordinator: as input on the right, marked, with the user's words to expand
    if (m.role === 'coordinator' && m.kind === 'text' && content && !streaming)
      return (
        <MessageShell key={m.id} m={m} text={content} align="end" markdown locked={!!lockedBy} onReply={() => setDraft(quoteFor(content))}>
          <FromCoordinator m={m} content={content} />
        </MessageShell>
      )
    if (streaming || !content) return <Markdown key={m.id} text={content} className={streaming ? 'caret' : undefined} />
    return (
      <MessageShell
        key={m.id}
        m={m}
        text={content}
        align="start"
        markdown
        locked={!!lockedBy}
        onReply={() => setDraft(quoteFor(content))}
        // Retry: only on the last reply and not during a run – sends the previous message again
        onRetry={
          idx === lastAnswerIdx && !isRunning && !lockedBy && prevUserText(idx) !== null ? () => void send(prevUserText(idx)!) : undefined
        }
        onContinue={
          inbox
            ? undefined
            : async () => {
                const nt = await continueInNewThread(project.id, content)
                if (nt) s.openThread(project.id, nt.id, nt.title)
              }
        }
      >
        <Markdown text={content} linkTitles />
        {retroFiles.get(m.id) && <ResultFilesBlock files={retroFiles.get(m.id)!} root={th.worktreePath ?? project.path ?? null} />}
      </MessageShell>
    )
  }

  const titleItems = (): MenuEntry[] => [
    ...moreItems(),
    ...(there
      ? []
      : ([
          { kind: 'separator' },
          { label: t('Move'), icon: <ArrowRightLeft size={14} />, submenu: moveItems() },
          { kind: 'separator' },
          { label: t('Delete'), icon: <Trash2 size={14} />, danger: true, onSelect: () => void confirmDeleteThread(th, s) }
        ] as MenuEntry[]))
  ]
  // Status pill only when it says something: never for chats without a project, for running threads the history shows the progress
  const showChip = !inbox && !isRunning
  const details = (
    <ThreadDetails
      thread={th}
      inbox={inbox}
      routing={d.routing}
      cost={costs.data}
      plan={info?.plan}
      artifacts={threadArtifacts}
      device={device}
      elsewhere={!!there}
      lockedBy={lockedBy}
      usesBrowser={usesBrowser}
      usesApps={usesApps}
      view={tab}
      onView={setTab}
      onPreview={setPreview}
      onClose={() => setShowDetails(false)}
      overlay={!inbox}
    />
  )

  return (
    <div className="relative flex min-h-0 flex-1 animate-slide-in">
    <div className="flex min-w-0 flex-1 flex-col">
      <div className={cx('flex items-center gap-1 px-2.5', inbox ? 'drag h-12 flex-none' : 'py-2')}>
        {inbox && <HeaderLead />}
        <IconButton label={inbox ? t('Go to home') : t('Back to threads')} className="h-7 w-7" onClick={back}>
          <ChevronLeft size={16} />
        </IconButton>
        <MenuButton label={t('Thread options')} items={titleItems} placement="bottom-start" width={260} className="flex min-w-0 items-center gap-1 rounded-lg px-2 py-1 text-ink hover:bg-hover">
          <h2 className="m-0 min-w-0 truncate text-[14px] font-medium" title={th.title}>
            {th.title}
          </h2>
          <ChevronDown size={13} className="flex-none text-muted" />
        </MenuButton>
        <span className="flex-1" />
        {showChip && (
          <Chip bg={chip.bg} fg={chip.fg}>
            {t(THREAD_STATUS_LABELS[th.status])}
          </Chip>
        )}
        {(lockedBy || (inbox && there)) && <span className="flex-none text-xs text-muted">{t('On {device}', { device: lockedBy || there!.name })}</span>}
        {/* Share: the whole project (plus "Share as copy"); a chat without a project is shared individually directly (own envelope) */}
        {!there && <ShareButton projectId={project.id} threadId={th.id} compact piece={inbox ? { kind: 'thread', itemId: th.id, title: th.title } : undefined} />}
        {inbox && fileCount > 0 && (
          <IconButton label={t('Files in this chat ({count})', { count: fileCount })} className="h-7 w-7" onClick={() => setFilesOpen(true)}>
            <Files size={15} />
          </IconButton>
        )}
        {openSimulator && (
          <IconButton label={t('Open simulator')} className="h-7 w-7" onClick={openSimulator}>
            <Smartphone size={15} />
          </IconButton>
        )}
        <IconButton label={showDetails ? t('Hide details') : t('Show details')} className={cx('h-7 w-7', showDetails && 'bg-hover text-ink')} aria-expanded={showDetails} onClick={() => setShowDetails(!showDetails)}>
          <PanelRight size={15} />
        </IconButton>
      </div>
      {inbox && th.lockedByDevice && (
        <div className="flex items-center gap-3 border-y border-[#E6D3A8] bg-[#FFFBF0] px-4 py-2.5 text-[13px]">
          <span className="h-[7px] w-[7px] flex-none rounded-full bg-faint" />
          <span className="flex-1">
            <b className="font-medium">{t('Now running on {device}.', { device: th.lockedByDevice })}</b> <span className="text-muted">{t('The chat is locked here so that two devices never work on the same state.')}</span>
          </span>
          <Button size="sm" onClick={() => void startWithConfirm((o) => invoke('handoff.reclaimThreads', [th.id], o)).then((ok) => ok && toast.info(t('Taking the chat back …')))}>
            {t('Take back')}
          </Button>
        </div>
      )}
      {tab !== 'log' && (
        <div className="flex items-center gap-2 border-y border-line-soft bg-sidebar px-3 py-1 text-xs">
          <button type="button" onClick={() => setTab('log')} className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-text2 hover:bg-hover hover:text-ink">
            <ChevronLeft size={13} /> {t('Back to chat')}
          </button>
          <span className="text-muted">{tab === 'terminal' ? t('Terminal') : t('Changes')}</span>
        </div>
      )}

      {tab === 'terminal' ? (
        <TerminalView threadId={threadId} />
      ) : tab === 'changes' && !inbox ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-none justify-end px-3 pt-2">
            <button
              type="button"
              onClick={() => {
                if (openContent({ kind: 'changes', threadId, title: t('Changes · {title}', { title: th.title }) })) setTab('log')
              }}
              className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink"
            >
              <Maximize2 size={13} /> {t('Open large in the panel')}
            </button>
          </div>
          <ThreadChanges thread={th} />
        </div>
      ) : (
        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-y-auto"
          {...scrollProps}
        >
          <FileMarksProvider files={markFiles} root={th.worktreePath ?? project.path ?? null}>
          <div className="mx-auto flex w-full max-w-[min(65rem,calc(50%+406px))] flex-col gap-4 px-[22px] py-[18px]">
            {items.length === 0 && <div className="read-[13px] text-muted">{t('No history yet. The thread is about to start.')}</div>}
            {items.length > 0 && (
              <VirtualList
                key={threadId}
                items={items}
                scrollRef={scroller}
                stickRef={stick}
                gap={16}
                estimate={90}
                itemKey={(it) => (it.type === 'msg' ? it.m.id : 'steps-' + it.list[0].id)}
                render={(it, i) => (
                  <div className="flex flex-col gap-4">
                    {it.type === 'steps' ? (
                      <StepsLine
                        list={it.list}
                        open={openTools.has(it.list[0].id)}
                        onToggle={() =>
                          setOpenTools((prev) => {
                            const n = new Set(prev)
                            if (n.has(it.list[0].id)) n.delete(it.list[0].id)
                            else n.add(it.list[0].id)
                            return n
                          })
                        }
                      />
                    ) : (
                      renderMsg(it.m, i)
                    )}
                  </div>
                )}
              />
            )}
            {looseDecisions.map((x) => (
              <DecisionCard key={x.id} decision={x} onAnswered={detail.reload} />
            ))}
            {Object.keys(live)
              .filter((id) => th.status === 'running' && !d.messages.some((m) => m.id === id))
              .map((id) => (
                <Markdown key={id} text={live[id]} className="caret" />
              ))}
            {th.status === 'needs_you' && (
              <div className="flex items-center gap-2 read-[13px] text-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                {t('{harness} is waiting for you', { harness: hl })}
              </div>
            )}
            {th.status === 'running' && Object.keys(live).length === 0 && (
              // Just a plain row; what exactly is running is in the run's tool calls
              <div className="flex items-center gap-2 read-[13px] text-muted">
                <HarnessLogo harness={th.harness} size={16} className="animate-pulse" /> {t('{harness} is working …', { harness: hl })}
              </div>
            )}
          </div>
          </FileMarksProvider>
          {!lockedBy && <SelectionReply key={threadId} scrollRef={scroller} composer={composer} onSend={send} />}
        </div>
      )}
      {filesOpen && <ChatFilesDialog threadId={threadId} projects={inbox && !there ? (projectList.data ?? []).filter((p) => p.id !== project.id && !p.archived && !!p.path && isLocal(p.location)) : undefined} onClose={() => setFilesOpen(false)} />}

      <div className="relative mx-auto flex w-full max-w-[min(65rem,calc(50%+406px))] flex-col gap-1.5 px-3 pt-2 pb-3">
        {showJump && tab === 'log' && (
          <button
            aria-label={t('Jump to end')}
            title={t('Jump to end')}
            className="absolute -top-11 left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-surface shadow-[0_2px_8px_rgba(0,0,0,0.08)] transition-colors duration-150 hover:bg-hover"
            onClick={jumpToEnd}
          >
            <ChevronDown size={16} />
          </button>
        )}
        {!there && <WorkdirArtifactsBar threadId={threadId} />}
        {pendingSwitch && (
          <span className="flex items-center gap-1.5 self-start rounded-md bg-[#FFFBF0] px-2 py-0.5 read-[12px] leading-[1.35] text-[#7A5B12]">
            {t('Next message: {harness}', { harness: HARNESS_LABELS[pendingSwitch.harness] })} · {pendingSwitch.mode === 'rule' ? t('as a rule') : t('just this once')} ·{' '}
            {sessions.data?.some((x) => x.harness === pendingSwitch.harness) ? t('continues the earlier session') : t('with handoff')}
            <button aria-label={t('Discard switch')} className="ml-1 hover:text-ink" onClick={() => (setPendingSwitch(null), setPendingModel(null))}>
              <X size={12} />
            </button>
          </span>
        )}
        {/* Progress docks onto the top of the input field: -mb cancels the column gap, the dock's 9px run under the composer's edge */}
        {tab !== 'terminal' && !(tab === 'changes' && !inbox) && d.checklist.length > 0 && (
          <div className="-mb-1.5">
            <ChecklistDock key={threadId} items={d.checklist} running={th.status === 'running'} />
          </div>
        )}
        <Composer
          handle={composer}
          size="sm"
          placeholder={lockedBy ? t('Currently running on {device}', { device: lockedBy }) : t('Reply in the thread')}
          disabled={!!lockedBy}
          quote={draft}
          onSend={send}
          onFocus={() => void invoke('threads.prewarm', threadId).catch(() => {})}
          busy={th.status === 'running'}
          onStop={() => void run('threads.stop', threadId)}
          projectId={project.id}
          connectorPick={{ kind: 'thread', threadId }}
          footer={
            <>
              <HarnessPicker
                harness={nextHarness}
                currentHarness={th.harness}
                model={model}
                effort={effort}
                list={harnessList}
                quotas={levels}
                accountId={accountIds[nextHarness]}
                onAccount={!accounts.data || accountFixed || remoteLogin ? undefined : (id) => void run('accounts.setThread', th.id, nextHarness, id).then((ok) => ok && accounts.reload())}
                accountDevice={there?.name}
                accountError={there ? (accounts.error ?? harness.error) : null}
                accountNote={remoteLogin ? t('Remote work locations use the login there.') : accountFixed ? t('Fixed for this project. You can change it in the project chat or the project settings.') : undefined}
                disabled={!!lockedBy}
                unavailable={remoteUnavailable}
                projectId={project.id}
                warnings={remoteWarnings}
                note={sshLoc ? (remoteCheck.data?.harnesses ? t('Status at target {host} (checked {time}).', { host: sshLoc.slice(4), time: new Date(remoteCheck.data.checkedAt).toLocaleString(localeTag(), { dateStyle: 'short', timeStyle: 'short' }) }) : t('Location {host}: harness status at the target not checked yet (Project → Location → Check).', { host: sshLoc.slice(4) })) : undefined}
                allowCustomModel
                onHarness={(h, mode) => {
                  setPendingModel(null)
                  setPendingSwitch(mode ? { harness: h, mode } : null)
                }}
                onModel={(m) => void applyModel(m, effort)}
                onEffort={(e) => void applyModel(model, e)}
              />
              <UsageRing harness={nextHarness} quota={levels?.find((q) => q.harness === nextHarness)} plan={info?.plan} account={account?.label} />
            </>
          }
        />
      </div>
    </div>
      {showDetails && details}
      {preview && <ArtifactPreview artifact={preview} elsewhere={!!there} onClose={() => setPreviewDialog(null)} />}
      {moving && <MoveThreadDialog thread={th} onClose={() => setMoving(false)} />}
    </div>
  )
}
