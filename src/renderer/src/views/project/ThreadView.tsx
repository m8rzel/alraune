import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRightLeft,
  Bell,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  Copy,
  CornerDownRight,
  FileText,
  FolderInput,
  FolderOpen,
  GitBranch,
  Globe,
  Info,
  Laptop,
  Layers,
  Monitor,
  MoreHorizontal,
  Play,
  Route,
  Square,
  TerminalSquare,
  Wrench,
  X
} from 'lucide-react'
import { WorkdirArtifactsBar } from '../../components/hub/WorkdirArtifacts'
import type { Artifact, HarnessId, Message } from '@shared/types'
import { HARNESS_LABELS, INBOX_PROJECT_ID, THREAD_STATUS_LABELS } from '@shared/types'
import { ActivityCard } from '../../components/ActivityCard'
import { ArtifactPreview } from '../../components/ArtifactPreview'
import { Composer } from '../../components/Composer'
import { HarnessPicker } from '../../components/composer/HarnessPicker'
import { UsageRing } from '../../components/composer/UsageRing'
import { DecisionCard } from '../../components/DecisionCard'
import { Markdown } from '../../components/Markdown'
import { MenuButton, type MenuEntry } from '../../components/Menu'
import { MessageShell } from '../../components/MessageActions'
import { MoveThreadDialog } from '../../components/MoveThreadDialog'
import { VirtualList } from '../../components/VirtualList'
import { TerminalView } from '../../components/TerminalView'
import { Chip, Empty, HarnessBadge, IconButton, Spinner } from '../../components/ui'
import { act, invoke, onUiEvent, run, useApi } from '../../lib/api'
import { cx, relTime, STATUS_CHIP } from '../../lib/format'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { useProjectData } from './ProjectData'
import { THREAD_TAB_EVENT, takeThreadTab, ThreadChanges } from './ThreadChanges'
import { costShort, costTitle } from '../../components/review/cost'

type Item = { type: 'msg'; m: Message } | { type: 'tools'; list: Message[] }

function group(messages: Message[]): Item[] {
  const out: Item[] = []
  for (const m of messages) {
    if (m.kind === 'tool_use' || m.kind === 'tool_result') {
      const last = out[out.length - 1]
      if (last && last.type === 'tools') last.list.push(m)
      else out.push({ type: 'tools', list: [m] })
    } else out.push({ type: 'msg', m })
  }
  return out
}

/** open/onToggle von außen: der Zustand überlebt das Aus- und Einhängen durch die Virtualisierung. */
function ToolGroup({ list, open, onToggle }: { list: Message[]; open: boolean; onToggle: () => void }) {
  const uses = list.filter((m) => m.kind === 'tool_use')
  const names = [...new Set(uses.map((m) => (typeof m.meta.name === 'string' ? m.meta.name : m.content.split(/[\s(]/)[0])))]
  const shown = names.slice(0, 3)
  return (
    <div className="flex flex-col gap-1">
      <button onClick={onToggle} aria-expanded={open} className="flex items-center gap-1.5 self-start rounded-md px-1.5 py-0.5 text-[13px] text-muted hover:bg-hover hover:text-ink">
        <Wrench size={13} />
        <span>
          Verwendet {shown.join(', ') || 'Werkzeuge'}
          {names.length > shown.length ? ` und ${names.length - shown.length} weitere` : ''}
        </span>
        <span className="text-faint">· {uses.length || list.length}×</span>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      {open && (
        <div className="flex flex-col gap-1 rounded-[10px] border border-line-soft bg-raised p-2">
          {list.map((m) => (
            <pre key={m.id} className={cx('selectable m-0 max-h-[160px] overflow-auto font-mono text-[11.5px] leading-[1.5] whitespace-pre-wrap', m.kind === 'tool_result' ? 'text-muted' : 'text-ink2')}>
              {m.kind === 'tool_use' ? '› ' : '  '}
              {m.content.length > 1200 ? m.content.slice(0, 1200) + ' …' : m.content}
            </pre>
          ))}
        </div>
      )}
    </div>
  )
}

function Checklist({ items, running = true }: { items: { id: string; text: string; state: string }[]; running?: boolean }) {
  if (items.length === 0) return null
  const done = items.filter((c) => c.state === 'done').length
  return (
    <div className="flex flex-col gap-[9px] rounded-xl border border-line-soft bg-raised px-4 py-3.5">
      <span className="text-xs text-muted">
        {done} von {items.length} erledigt
      </span>
      {items.map((c) => (
        <div key={c.id} className={cx('flex items-start gap-2.5 text-[14px]', c.state === 'done' ? 'text-muted line-through decoration-line3' : c.state === 'todo' ? 'text-muted' : 'text-ink')}>
          {c.state === 'done' ? (
            <span className="mt-[2px] flex h-4 w-4 flex-none items-center justify-center rounded-full bg-[#8A8985]">
              <Check size={10} strokeWidth={3.4} color="#fff" />
            </span>
          ) : c.state === 'doing' ? (
            <span title={running ? 'In Arbeit' : 'Angefangen, Lauf ruht'} className={cx('mt-[2px] box-border h-4 w-4 flex-none rounded-full border-2 border-accent border-r-transparent', running && 'animate-spin-slow')} />
          ) : (
            <span className="mt-[2px] box-border h-4 w-4 flex-none rounded-full border-[1.5px] border-dashed border-line3" />
          )}
          <span className="min-w-0">{c.text}</span>
        </div>
      ))}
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
  // Chat ohne Projekt: kein Gerätewechsel, keine Änderungen-Ansicht (kein Git), „zurück“ führt zur Startseite
  const inbox = project.id === INBOX_PROJECT_ID
  const back = inbox ? () => s.go('home') : s.closeThread
  const detail = useApi('threads.get', [threadId], (e) => (e.type === 'thread.updated' || e.type === 'checklist.updated' || e.type === 'decision.updated' || e.type === 'message.created') && 'threadId' in e && e.threadId === threadId)
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const quotas = useApi('quota.list', [], (e) => e.type === 'harness.updated')
  // SSH-Ort: zuletzt geprüfter Harness-Status am Ziel (installiert/angemeldet) für die Auswahl
  const sshLoc = project?.location?.startsWith('ssh:') ? project.location : null
  const remoteCheck = useApi('locations.lastCheck', sshLoc && project ? [project.id, sshLoc] : null, (e) => e.type === 'harness.updated' || (e.type === 'project.updated' && e.projectId === project?.id))
  const [remoteUnavailable, remoteWarnings] = useMemo(() => {
    const out: Partial<Record<HarnessId, string>> = {}
    const warn: Partial<Record<HarnessId, string>> = {}
    const host = sshLoc?.slice(4)
    for (const h of remoteCheck.data?.harnesses ?? []) {
      if (!h.installed) out[h.harness] = `Auf ${host} nicht installiert`
      // Nur vermutlich abgelaufen: nicht automatisch wählen, aber von Hand „trotzdem versuchen“
      else if (h.loggedIn === false && h.detail?.startsWith('Login vermutlich')) warn[h.harness] = `Auf ${host}: Login vermutlich abgelaufen`
      else if (h.loggedIn === false) out[h.harness] = `Auf ${host} nicht angemeldet`
    }
    return [out, warn]
  }, [remoteCheck.data, sshLoc])
  const [tab, setTab] = useState<'log' | 'terminal' | 'changes'>('log')
  const costs = useApi('threads.costs', [threadId], (e) => e.type === 'thread.updated' && e.threadId === threadId)
  const [live, setLive] = useState<Record<string, string>>({})
  const [pendingSwitch, setPendingSwitch] = useState<{ harness: HarnessId; mode: 'once' | 'rule' } | null>(null)
  const [pendingModel, setPendingModel] = useState<{ model: string | null; effort: string | null } | null>(null)
  const [preview, setPreview] = useState<Artifact | null>(null)
  const [moving, setMoving] = useState(false)
  const sessions = useApi('threads.sessions', [threadId], (e) => e.type === 'thread.updated' && e.threadId === threadId)
  const scroller = useRef<HTMLDivElement>(null)
  // Unten kleben, solange der Nutzer nicht nach oben gescrollt hat (Thread-Wechsel/Reiter: wieder unten)
  const stick = useRef(true)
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
    invoke('threads.markRead', threadId).catch(() => {})
    return () => window.removeEventListener(THREAD_TAB_EVENT, onTab)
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
  const items = useMemo(() => group(d?.messages ?? []), [d?.messages])
  useEffect(() => {
    stick.current = true
  }, [threadId, tab])
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [items.length, live, tab])

  if (detail.error && !d)
    return (
      <div className="flex flex-col">
        <div className="flex items-center gap-2 border-b border-line-soft px-3.5 py-2.5">
          <IconButton label={inbox ? 'Zur Startseite' : 'Zurück zu den Threads'} className="h-6 w-6" onClick={back}>
            <ChevronLeft size={16} />
          </IconButton>
          <span className="text-[14px] font-medium">Thread</span>
        </div>
        <div className="p-4">
          <Empty title={detail.missing ? 'Thread-Ansicht ist noch nicht verfügbar' : 'Thread konnte nicht geladen werden'}>{detail.error}</Empty>
        </div>
      </div>
    )
  if (!d)
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    )

  const t = d.thread
  const chip = STATUS_CHIP[t.status]
  const usedDecisionIds = new Set(d.messages.filter((m) => m.kind === 'decision_card').map((m) => m.meta.decisionId as string))
  const firstCardFor = new Map<string, string>()
  for (const m of d.messages) if (m.kind === 'decision_card' && typeof m.meta.decisionId === 'string' && !firstCardFor.has(m.meta.decisionId)) firstCardFor.set(m.meta.decisionId, m.id)
  const looseDecisions = d.decisions.filter((x) => !usedDecisionIds.has(x.id) && x.status === 'open')
  const firstUserIdx = items.findIndex((i) => i.type === 'msg' && i.m.role === 'user')
  const isRunning = t.status === 'running' || t.status === 'queued'
  const lockedBy = project.lockedByDevice
  const canResume = !lockedBy && (t.status === 'stopped' || t.status === 'failed')
  const hl = HARNESS_LABELS[t.harness] ?? t.harness
  const nextHarness = pendingSwitch?.harness ?? t.harness
  const info = harness.data?.find((h) => h.id === nextHarness)
  const switching = nextHarness !== t.harness
  const model = switching ? (pendingModel?.model ?? null) : t.model
  const effort = switching ? (pendingModel?.effort ?? null) : t.effort
  const threadArtifacts = artifacts.filter((a) => a.threadId === threadId)
  const usesBrowser = d.messages.some((m) => m.kind === 'activity' && m.meta.activity === 'browser')
  const usesApps = d.messages.some((m) => m.kind === 'activity' && m.meta.activity === 'app')
  const device = s.info?.deviceName ?? 'diesem Gerät'

  const send = async (text: string) => {
    const opts = pendingSwitch ? { harness: pendingSwitch.harness, switchMode: pendingSwitch.mode } : undefined
    const ok = await run('threads.send', threadId, text, opts)
    if (ok) {
      if (pendingSwitch?.mode === 'rule') toast.success(`Als Regel gemerkt: ${HARNESS_LABELS[pendingSwitch.harness]}`)
      setPendingSwitch(null)
      setPendingModel(null)
      detail.reload()
    }
    return ok
  }
  const applyModel = async (m: string | null, e: string | null) => {
    const res = await act('threads.setModel', t.id, m, e, nextHarness)
    if (!res) return
    if (switching) setPendingModel({ model: m, effort: e })
    else detail.reload()
  }
  const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => toast.success(`${what} kopiert`))
  const setReminder = (iso: string | null) => void run('threads.setReminder', threadId, iso).then((ok) => ok && toast.success(iso ? 'Erinnerung gesetzt' : 'Erinnerung entfernt'))

  const moreItems = (): MenuEntry[] => [
    isRunning
      ? { label: 'Stoppen', icon: <Square size={14} />, onSelect: () => void run('threads.stop', threadId) }
      : { label: 'Fortsetzen', icon: <Play size={14} />, disabled: canResume ? false : lockedBy ? `Läuft auf ${lockedBy}` : 'Nur bei gestoppten oder fehlgeschlagenen Threads', onSelect: () => void run('threads.resume', threadId) },
    {
      label: 'Erinnerung',
      icon: <Bell size={14} />,
      hint: t.reminderAt ? new Date(t.reminderAt).toLocaleString('de-DE', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : undefined,
      submenu: [
        { label: 'In 1 Stunde', onSelect: () => setReminder(reminderAt('h1')) },
        { label: 'In 3 Stunden', onSelect: () => setReminder(reminderAt('h3')) },
        { label: 'Morgen um 9 Uhr', onSelect: () => setReminder(reminderAt('tomorrow')) },
        { label: 'In einer Woche', onSelect: () => setReminder(reminderAt('week')) },
        ...(t.reminderAt ? [{ kind: 'separator' } as MenuEntry, { label: 'Erinnerung entfernen', danger: true, onSelect: () => setReminder(null) } as MenuEntry] : [])
      ]
    },
    {
      label: 'Als erledigt markieren',
      icon: <CircleCheck size={14} />,
      disabled: t.status === 'done' ? 'Schon erledigt' : false,
      onSelect: () => void run('threads.setStatus', threadId, 'done').then((ok) => ok && toast.success('Als erledigt markiert'))
    },
    { label: tab === 'terminal' ? 'Verlauf zeigen' : 'Terminal öffnen', icon: <TerminalSquare size={14} />, onSelect: () => setTab(tab === 'terminal' ? 'log' : 'terminal') },
    { kind: 'separator' },
    {
      label: 'Arbeitsordner im Finder',
      icon: <FolderOpen size={14} />,
      disabled: t.worktreePath ? false : 'Noch kein Arbeitsordner',
      onSelect: () => t.worktreePath && void invoke('ui.revealPath', t.worktreePath).then((ok) => !ok && toast.error('Ordner nicht gefunden'))
    },
    { label: 'Branch kopieren', icon: <GitBranch size={14} />, disabled: t.branch ? false : 'Kein eigener Branch', onSelect: () => t.branch && copy(t.branch, 'Branch') },
    { label: 'Thread-ID kopieren', icon: <Copy size={14} />, onSelect: () => copy(t.id, 'Thread-ID') },
    { label: 'Routing-Regeln ansehen', icon: <Route size={14} />, onSelect: () => s.go('harness') }
  ]
  const moveItems = (): MenuEntry[] => [
    ...(inbox ? [] : [{
      label: 'Auf ein anderes Gerät',
      description: 'zieht das ganze Projekt um',
      icon: <Laptop size={14} />,
      disabled: lockedBy ? `Läuft gerade auf ${lockedBy}` : false,
      onSelect: () => s.setDialog({ kind: 'handoff', projectId: project.id })
    } satisfies MenuEntry]),
    {
      label: inbox ? 'In ein Projekt' : 'In ein anderes Projekt',
      description: 'samt Verlauf, Kosten und Artefakten',
      icon: <FolderInput size={14} />,
      disabled: isRunning ? 'Erst stoppen – der Thread arbeitet gerade' : lockedBy ? `Läuft gerade auf ${lockedBy}` : false,
      onSelect: () => setMoving(true)
    }
  ]

  const renderMsg = (m: Message, idx: number) => {
    // Live-Text nur, solange die Nachricht in der DB noch als „streaming“ gilt; danach zählt der fertige Text
    // (Thread-Nachrichten werden per updateMessage abgeschlossen, ohne neues message.created).
    const streaming = m.meta.streaming === true && live[m.id] !== undefined && t.status === 'running'
    const content = streaming ? live[m.id] : m.content || (live[m.id] ?? '')
    if (m.kind === 'decision_card') {
      const dec = d.decisions.find((x) => x.id === m.meta.decisionId)
      if (!dec || firstCardFor.get(dec.id) !== m.id) return null
      return <DecisionCard key={m.id} decision={dec} onAnswered={detail.reload} />
    }
    if (m.role === 'user')
      return (
        <MessageShell key={m.id} id={m.id} text={content} align="end" reactions>
          <div className="selectable max-w-[400px] rounded-[18px] bg-userbubble px-4 py-[11px] text-[15px] leading-[1.55] whitespace-pre-wrap">{content}</div>
          {idx === firstUserIdx && (m.meta.forwarded || m.meta.source === 'chat') ? (
            <span className="flex items-center gap-1 text-xs text-faint">
              <CornerDownRight size={12} /> Aus dem Projektchat weitergeleitet
            </span>
          ) : null}
        </MessageShell>
      )
    if (m.kind === 'activity') return <ActivityCard key={m.id} message={m} />
    if (m.kind === 'status')
      return (
        <div key={m.id} className="flex items-center gap-1.5 text-[13px] text-muted">
          <Info size={13} /> {content}
        </div>
      )
    if (m.kind === 'error')
      return (
        <div key={m.id} className="selectable rounded-xl border border-[#F1D2CD] bg-[#FDF6F5] px-3 py-2.5 text-[13px] text-[#A33A31]">
          {content}
        </div>
      )
    if (streaming || !content) return <Markdown key={m.id} text={content} className={streaming ? 'caret' : undefined} />
    return (
      <MessageShell key={m.id} id={m.id} text={content} align="start">
        <Markdown text={content} />
      </MessageShell>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col animate-slide-in">
      <div className="flex items-center gap-1.5 border-b border-line-soft px-2.5 py-2">
        <IconButton label={inbox ? 'Zur Startseite' : 'Zurück zu den Threads'} className="h-7 w-7" onClick={back}>
          <ChevronLeft size={16} />
        </IconButton>
        <h2 className="m-0 min-w-0 flex-1 truncate text-[14px] font-medium" title={t.title}>
          {t.title}
        </h2>
        <span
          title={lockedBy ? `Das Projekt läuft auf ${lockedBy}` : `Läuft auf ${device}`}
          className={cx('flex flex-none items-center gap-1.5 rounded-full px-2 py-0.5 text-xs', lockedBy ? 'text-muted' : 'text-ok')}
        >
          <span className={cx('h-[7px] w-[7px] rounded-full', lockedBy ? 'bg-faint' : 'bg-[#2E7D57]')} />
          {lockedBy ? `Auf ${lockedBy}` : 'Verbunden'}
        </span>
        {usesBrowser && (
          <span title="Dieser Thread nutzt den eingebauten Browser" className="flex flex-none items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-[11px] text-text2">
            <Globe size={11} /> Browser
          </span>
        )}
        {usesApps && (
          <span title="Dieser Thread steuert Apps auf diesem Gerät" className="flex flex-none items-center gap-1 rounded-md border border-line px-1.5 py-0.5 text-[11px] text-text2">
            <Monitor size={11} /> Gerät
          </span>
        )}
        <MenuButton label="Thread verschieben" items={moveItems} placement="bottom-end" width={270} className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-text2 hover:bg-hover hover:text-ink">
          <ArrowRightLeft size={14} />
        </MenuButton>
        <MenuButton label="Weitere Thread-Optionen" items={moreItems} placement="bottom-end" width={260} className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-text2 hover:bg-hover hover:text-ink">
          <MoreHorizontal size={15} />
        </MenuButton>
      </div>
      <div className="flex items-center gap-2 border-b border-line-soft bg-sidebar px-3.5 py-[7px] text-xs text-text2">
        <Chip bg={chip.bg} fg={chip.fg}>
          {THREAD_STATUS_LABELS[t.status]}
        </Chip>
        <HarnessBadge harness={t.harness} title={d.routing?.reason} />
        <span className="min-w-0 flex-1 truncate text-muted" title={d.routing?.reason}>
          {d.routing?.reason ?? `${hl} gewählt`}
          {d.routing?.fallbackUsed ? ' · Ausweich genutzt' : ''}
        </span>
        {costShort(costs.data) && (
          <span title={costTitle(costs.data)} data-testid="thread-cost" className="flex-none text-[11.5px] whitespace-nowrap text-muted tabular-nums">
            {costShort(costs.data)}
          </span>
        )}
        {threadArtifacts.length > 0 && (
          <MenuButton
            label={`${threadArtifacts.length} ${threadArtifacts.length === 1 ? 'Artefakt' : 'Artefakte'}`}
            items={threadArtifacts.map<MenuEntry>((a) => ({ id: a.id, label: a.title, hint: relTime(a.createdAt), icon: <FileText size={14} />, onSelect: () => setPreview(a) }))}
            placement="bottom-end"
            width={260}
            className="flex flex-none items-center gap-1 rounded-full border border-line2 bg-surface px-2 py-0.5 text-[11.5px] text-ink hover:bg-hover"
          >
            <Layers size={11} /> {threadArtifacts.length} {threadArtifacts.length === 1 ? 'Artefakt' : 'Artefakte'}
          </MenuButton>
        )}
      </div>
      {(t.branch || t.worktreePath) && (
        <div className="flex items-center gap-2 border-b border-line-soft px-3.5 py-1.5 text-xs text-muted">
          <GitBranch size={12} className="flex-none" />
          {t.branch && <span className="font-mono text-[11.5px] text-ink2">{t.branch}</span>}
          {t.worktreePath && (
            <span className="min-w-0 truncate font-mono text-[11.5px]" title={t.worktreePath}>
              {t.worktreePath.replace(/^\/Users\/[^/]+/, '~')}
            </span>
          )}
        </div>
      )}
      <div className="flex gap-4 border-b border-line-soft px-4" role="tablist">
        {(inbox ? (['log', 'terminal'] as const) : (['log', 'changes', 'terminal'] as const)).map((k) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cx('-mb-px border-b-2 py-2 text-[13px]', tab === k ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink')}>
            {k === 'log' ? 'Verlauf' : k === 'changes' ? 'Änderungen' : 'Terminal'}
          </button>
        ))}
      </div>

      {tab === 'terminal' ? (
        <TerminalView threadId={threadId} />
      ) : tab === 'changes' && !inbox ? (
        <ThreadChanges thread={t} />
      ) : (
        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-y-auto"
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
          }}
        >
          <div className="flex flex-col gap-4 px-[22px] py-[18px]">
            {items.length === 0 && d.checklist.length === 0 && <div className="text-[13px] text-muted">Noch kein Verlauf. Der Thread startet gleich.</div>}
            {items.length > 0 && (
              <VirtualList
                key={threadId}
                items={items}
                scrollRef={scroller}
                stickRef={stick}
                gap={16}
                estimate={90}
                itemKey={(it) => (it.type === 'msg' ? it.m.id : 'tools-' + it.list[0].id)}
                render={(it, i) => (
                  <div className="flex flex-col gap-4">
                    {it.type === 'tools' ? (
                      <ToolGroup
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
                    {i === Math.max(0, firstUserIdx) && <Checklist items={d.checklist} running={t.status === 'running'} />}
                  </div>
                )}
              />
            )}
            {items.length === 0 && <Checklist items={d.checklist} running={t.status === 'running'} />}
            {looseDecisions.map((x) => (
              <DecisionCard key={x.id} decision={x} onAnswered={detail.reload} />
            ))}
            {Object.keys(live)
              .filter((id) => t.status === 'running' && !d.messages.some((m) => m.id === id))
              .map((id) => (
                <Markdown key={id} text={live[id]} className="caret" />
              ))}
            {t.status === 'needs_you' && (
              <div className="flex items-center gap-2 text-[13px] text-muted">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                {hl} wartet auf dich
              </div>
            )}
            {t.status === 'running' && Object.keys(live).length === 0 && (
              <div className="flex items-center gap-2 text-[13px] text-muted">
                <Spinner /> {hl} arbeitet{t.stepText ? `: ${t.stepText}` : ' …'}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-1.5 px-3 pt-2 pb-3">
        <WorkdirArtifactsBar threadId={threadId} />
        {pendingSwitch && (
          <span className="flex items-center gap-1.5 self-start rounded-md bg-[#FFFBF0] px-2 py-0.5 text-xs text-[#7A5B12]">
            Nächste Nachricht: {HARNESS_LABELS[pendingSwitch.harness]} · {pendingSwitch.mode === 'rule' ? 'als Regel' : 'nur diesmal'} ·{' '}
            {sessions.data?.some((x) => x.harness === pendingSwitch.harness) ? 'setzt frühere Sitzung fort' : 'mit Übergabe'}
            <button aria-label="Wechsel verwerfen" className="ml-1 hover:text-ink" onClick={() => (setPendingSwitch(null), setPendingModel(null))}>
              <X size={12} />
            </button>
          </span>
        )}
        <Composer
          size="sm"
          placeholder={lockedBy ? `Läuft gerade auf ${lockedBy}` : 'Im Thread antworten'}
          disabled={!!lockedBy}
          onSend={send}
          busy={t.status === 'running'}
          onStop={() => void run('threads.stop', threadId)}
          projectId={project.id}
          footer={
            <>
              <HarnessPicker
                harness={nextHarness}
                currentHarness={t.harness}
                model={model}
                effort={effort}
                list={harness.data}
                quotas={quotas.data}
                disabled={!!lockedBy}
                unavailable={remoteUnavailable}
                warnings={remoteWarnings}
                note={sshLoc ? (remoteCheck.data?.harnesses ? `Status am Ziel ${sshLoc.slice(4)} (geprüft ${new Date(remoteCheck.data.checkedAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}).` : `Arbeitsort ${sshLoc.slice(4)}: Harness-Status am Ziel noch nicht geprüft (Projekt → Arbeitsort → Prüfen).`) : undefined}
                allowCustomModel
                onHarness={(h, mode) => {
                  setPendingModel(null)
                  setPendingSwitch(mode ? { harness: h, mode } : null)
                }}
                onModel={(m) => void applyModel(m, effort)}
                onEffort={(e) => void applyModel(model, e)}
              />
              <UsageRing harness={nextHarness} quota={quotas.data?.find((q) => q.harness === nextHarness)} plan={info?.plan} />
            </>
          }
        />
      </div>
      {preview && <ArtifactPreview artifact={preview} onClose={() => setPreview(null)} />}
      {moving && <MoveThreadDialog thread={t} onClose={() => setMoving(false)} />}
    </div>
  )
}
