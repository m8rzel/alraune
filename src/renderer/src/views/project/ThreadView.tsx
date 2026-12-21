import { DeliveryNote } from '../../components/DeliveryNote'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toolLabel } from '@shared/tool-labels'
import { HarnessLogo } from '../../components/HarnessLogo'
import { splitAttachments } from '@shared/attachments'
import { withSyncedFiles } from '@shared/synced-files'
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
  Square,
  TerminalSquare,
  Trash2,
  Wrench,
  X
} from 'lucide-react'
import { WorkdirArtifactsBar } from '../../components/hub/WorkdirArtifacts'
import type { Artifact, HarnessId, Message } from '@shared/types'
import { HARNESS_LABELS, INBOX_PROJECT_ID, THREAD_STATUS_LABELS } from '@shared/types'
import { ActivityCard } from '../../components/ActivityCard'
import { FromCoordinator } from '../../components/FromCoordinator'
import { ArtifactPreview } from '../../components/ArtifactPreview'
import { useOpenContent } from '../../lib/contentTabs'
import { Composer } from '../../components/Composer'
import { HarnessPicker } from '../../components/composer/HarnessPicker'
import { UsageRing } from '../../components/composer/UsageRing'
import { DecisionCard } from '../../components/DecisionCard'
import { Markdown } from '../../components/Markdown'
import { MenuButton, type MenuEntry } from '../../components/Menu'
import { continueInNewThread, MessageShell, quoteFor } from '../../components/MessageActions'
import { MoveThreadDialog } from '../../components/MoveThreadDialog'
import { confirmDeleteThread } from '../../components/deleteThread'
import { VirtualList } from '../../components/VirtualList'
import { TerminalView } from '../../components/TerminalView'
import { Button, Chip, Empty, IconButton, Spinner } from '../../components/ui'
import { act, invoke, onUiEvent, run, useApi } from '../../lib/api'
import { useStickToBottom } from '../../lib/stickToBottom'
import { cx, STATUS_CHIP } from '../../lib/format'
import { useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { useProjectData } from './ProjectData'
import { ArtifactCard } from './ArtifactCard'
import { THREAD_TAB_EVENT, takeThreadTab, ThreadChanges } from './ThreadChanges'
import { ThreadDetails } from './ThreadDetails'
import { PRODUCT_NAME } from '@shared/brand'
import { HeaderLead } from '../../components/HeaderLead'
import { ShareButton } from '../../components/share/ShareDialog'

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
  // Lesbare Namen („Dateien auflisten“) statt roher Befehle; die Befehle selbst erst beim Aufklappen
  const labelOf = (m: Message) => toolLabel(typeof m.meta.name === 'string' ? m.meta.name : m.content.split(/[\s(]/)[0], m.meta.input)
  const names = [...new Set(uses.map(labelOf))]
  const shown = names.slice(0, 3)
  return (
    <div className="flex flex-col gap-1">
      <button onClick={onToggle} aria-expanded={open} title={names.join(', ')} className="flex max-w-full items-center gap-1.5 self-start rounded-md px-1.5 py-0.5 text-left text-[13px] text-muted hover:bg-hover hover:text-ink">
        <Wrench size={13} className="flex-none" />
        <span className="min-w-0 truncate">
          {shown.join(', ') || 'Werkzeuge'}
          {names.length > shown.length ? ` und ${names.length - shown.length} weitere` : ''}
        </span>
        <span className="flex-none text-faint">· {uses.length || list.length}×</span>
        {open ? <ChevronDown size={12} className="flex-none" /> : <ChevronRight size={12} className="flex-none" />}
      </button>
      {open && (
        <div className="flex flex-col gap-1 rounded-[10px] border border-line-soft bg-raised p-2">
          {list.map((m) => (
            <div key={m.id} className="flex flex-col gap-0.5">
              {m.kind === 'tool_use' && <span className="text-[12px] font-medium text-text2">{labelOf(m)}</span>}
              <pre className={cx('selectable m-0 max-h-[160px] overflow-auto font-mono text-[11.5px] leading-[1.5] break-words whitespace-pre-wrap', m.kind === 'tool_result' ? 'text-muted' : 'text-ink2')}>
                {m.content.length > 1200 ? m.content.slice(0, 1200) + ' …' : m.content}
              </pre>
            </div>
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
  if (state === 'doing')
    return <span title={running ? 'In Arbeit' : 'Angefangen, Lauf ruht'} className={cx('mt-[2px] box-border h-4 w-4 flex-none rounded-full border-2 border-accent border-r-transparent', running && 'animate-spin-slow')} />
  return <span className="mt-[2px] box-border h-4 w-4 flex-none rounded-full border-[1.5px] border-dashed border-line3" />
}

/**
 * Laufende Checkliste wie in der Claude-App: als Leiste direkt über dem Eingabefeld angedockt, damit Thema und
 * aktueller Schritt sichtbar bleiben, egal wie weit der Verlauf darunter wächst. Zugeklappt eine Zeile
 * (aktueller Schritt, Zähler), aufgeklappt die ganze Liste.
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
        <div className="flex max-h-[38vh] flex-col gap-2 overflow-y-auto border-b border-line-soft px-3.5 pt-3 pb-2.5" aria-label="Alle Schritte">
          {items.map((c) => (
            <div key={c.id} className={cx('flex items-start gap-2.5 text-[13.5px]', c.state === 'done' ? 'text-muted line-through decoration-line3' : c.state === 'todo' ? 'text-muted' : 'text-ink')}>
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
        title={open ? 'Schritte zuklappen' : 'Alle Schritte anzeigen'}
        className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left text-[13px] hover:bg-hover"
      >
        {allDone ? <StepIcon state="done" running={false} /> : <StepIcon state={current.state === 'todo' && running ? 'doing' : current.state} running={running} />}
        <span className={cx('min-w-0 flex-1 truncate', allDone ? 'text-muted' : 'text-ink')}>{allDone ? 'Alle Schritte erledigt' : current.text}</span>
        <span className="flex-none text-xs text-muted tabular-nums">
          {done}/{items.length}
        </span>
        {open ? <ChevronDown size={14} className="flex-none text-muted" /> : <ChevronUp size={14} className="flex-none text-muted" />}
      </button>
    </div>
  )
}

/** Kompakt wie in der Claude-App: Zähler, aktueller Schritt, Rest hinter „N weitere Schritte anzeigen“. */
function Checklist({ items, running = true }: { items: ChecklistItem[]; running?: boolean }) {
  const [open, setOpen] = useState(false)
  if (items.length === 0) return null
  const done = items.filter((c) => c.state === 'done').length
  const current = items.find((c) => c.state === 'doing') ?? items.find((c) => c.state === 'todo') ?? items[items.length - 1]
  const shown = open ? items : [current]
  const rest = items.length - 1
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line-soft bg-raised px-4 py-3">
      <span className="text-xs text-muted">
        {done} von {items.length} erledigt
      </span>
      {shown.map((c) => (
        <div key={c.id} className={cx('flex items-start gap-2.5 text-[14px]', c.state === 'done' ? 'text-muted line-through decoration-line3' : c.state === 'todo' ? 'text-muted' : 'text-ink')}>
          <StepIcon state={c.state} running={running} />
          <span className="min-w-0">{c.text}</span>
        </div>
      ))}
      {rest > 0 && (
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-1 self-start text-[13px] text-muted hover:text-ink">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          {open ? 'Weniger anzeigen' : `${rest} weitere ${rest === 1 ? 'Schritt' : 'Schritte'} anzeigen`}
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
    // Technische Grenzen am entfernten Ort: wählbar lassen, aber klar benennen
    const loc = project?.location ?? 'local'
    if (loc !== 'local') {
      const where = loc.startsWith('ssh:') ? `auf ${loc.slice(4)}` : loc.startsWith('docker:') ? `im Container ${loc.slice(7)}` : loc
      if (!out.opencode && !warn.opencode) warn.opencode = `OpenCode läuft bisher nur lokal – ${where} bricht der Lauf ab`
      if (!out.grok && !warn.grok) warn.grok = `Grok ${where} ohne ${PRODUCT_NAME}-Werkzeuge (Checkliste, Entscheidungen, Artefakte)`
    }
    return [out, warn]
  }, [remoteCheck.data, sshLoc, project?.location])
  const [tab, setTab] = useState<'log' | 'terminal' | 'changes'>('log')
  const costs = useApi('threads.costs', [threadId], (e) => e.type === 'thread.updated' && e.threadId === threadId)
  const [live, setLive] = useState<Record<string, string>>({})
  const [pendingSwitch, setPendingSwitch] = useState<{ harness: HarnessId; mode: 'once' | 'rule' } | null>(null)
  const [pendingModel, setPendingModel] = useState<{ model: string | null; effort: string | null } | null>(null)
  // Antworten: Zitat einmalig ins Eingabefeld (danach wieder frei, wie im Projekt-Chat)
  const [draft, setDraft] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (draft === undefined) return
    const tm = setTimeout(() => setDraft(undefined), 0)
    return () => clearTimeout(tm)
  }, [draft])
  const [preview, setPreviewDialog] = useState<Artifact | null>(null)
  const openContent = useOpenContent()
  // Im Projekt als Tab im Inhalts-Panel, sonst als Dialog
  const setPreview = (a: Artifact) => openContent({ kind: 'artifact', artifactId: a.id, title: a.title }) || setPreviewDialog(a)
  const [moving, setMoving] = useState(false)
  // Details rechts: bei Chats ohne Projekt zu (ruhige Spalte), bei Projekt-Threads auf Abruf
  const [showDetails, setShowDetails] = useState(false)
  // Ergebnis-Dateien: gespeicherte Kacheln und – für ältere Antworten – im Text genannte, vorhandene Dateien (nur gelesen)
  const [filesOpen, setFilesOpen] = useState(false)
  const chatFiles = useApi('files.ofThread', [threadId], (e) => e.type === 'message.created' && e.threadId === threadId && e.message.kind === 'result_files')
  // Im Text genannte Dateien: beim Öffnen und nach jedem Lauf neu (nicht bei jeder Nachricht – liest den ganzen Verlauf)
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
  // Unten kleben, solange der Nutzer nicht nach oben gescrollt hat (Thread-Wechsel/Reiter: wieder unten)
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
    invoke('threads.markRead', threadId).catch(() => {})
    // Harness für die nächste Nachricht schon starten (spart den CLI-Start beim Absenden) – erst wenn der Thread
    // eine Weile offen bleibt, damit Durchklicken keine Prozesse startet und gleich wieder beendet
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
  // Routine-Hinweise (Routing, eigener Worktree, eigener Chat-Ordner) stehen im Detail-Panel; Warnungen wie
  // „arbeitet direkt im Projektordner“ bleiben im Verlauf
  const items = useMemo(
    () => group((d?.messages ?? []).filter((m) => !(m.kind === 'status' && (m.meta.routing || m.meta.workdir === 'worktree' || (inbox && m.meta.workdir))))),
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
  // Antworten der Harness – nicht die Aufträge des Koordinators
  const lastAnswerIdx = items.findLastIndex((i) => i.type === 'msg' && i.m.role !== 'user' && i.m.role !== 'coordinator' && i.m.kind === 'text')
  /** Text der Nutzernachricht vor einer Antwort (für „Erneut versuchen“). */
  const prevUserText = (idx: number): string | null => {
    for (let k = idx - 1; k >= 0; k--) {
      const it = items[k]
      if (it.type === 'msg' && it.m.role === 'user' && it.m.kind === 'text') return it.m.content
    }
    return null
  }
  // Projekt umgezogen oder (ohne Projekt) nur dieser Chat
  const lockedBy = project.lockedByDevice ?? t.lockedByDevice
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
    // Beim Absenden ans Ende springen und dem Strom folgen
    stick.current = true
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
    { label: 'Dateien dieses Chats', icon: <Files size={14} />, hint: fileCount ? String(fileCount) : undefined, onSelect: () => setFilesOpen(true) },
    {
      label: 'Arbeitsordner im Finder',
      icon: <FolderOpen size={14} />,
      disabled: t.worktreePath ? false : 'Noch kein Arbeitsordner',
      onSelect: () => t.worktreePath && void invoke('ui.revealPath', t.worktreePath).then((ok) => !ok && toast.error('Ordner nicht gefunden'))
    },
    { label: 'Branch kopieren', icon: <GitBranch size={14} />, disabled: t.branch ? false : 'Kein eigener Branch', onSelect: () => t.branch && copy(t.branch, 'Branch') },
    { label: 'Thread-ID kopieren', icon: <Copy size={14} />, onSelect: () => copy(t.id, 'Thread-ID') },
    { label: 'Routing-Regeln ansehen', icon: <Route size={14} />, onSelect: () => s.openSettings('routing') }
  ]
  const moveItems = (): MenuEntry[] => [
    {
      label: 'Auf ein anderes Gerät',
      description: inbox ? 'zieht diesen Chat um' : 'zieht das ganze Projekt um',
      icon: <Laptop size={14} />,
      disabled: lockedBy ? `Läuft gerade auf ${lockedBy}` : false,
      onSelect: () => s.setDialog(inbox ? { kind: 'handoff', projectId: INBOX_PROJECT_ID, threadIds: [t.id] } : { kind: 'handoff', projectId: project.id })
    } satisfies MenuEntry,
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
    // Abgeschlossene Checkliste eines früheren Durchgangs, an ihrer Stelle im Verlauf
    if (m.kind === 'status' && m.meta.checklistSnapshot && Array.isArray(m.meta.items))
      return <Checklist key={m.id} items={m.meta.items as ChecklistItem[]} running={false} />
    if (m.kind === 'decision_card') {
      const dec = d.decisions.find((x) => x.id === m.meta.decisionId)
      if (!dec || firstCardFor.get(dec.id) !== m.id) return null
      return <DecisionCard key={m.id} decision={dec} onAnswered={detail.reload} />
    }
    // Angelegtes/geändertes Artefakt: Karte zum Öffnen (eine je Artefakt und Antwort)
    if (m.kind === 'artifact') return <ArtifactCard key={m.id} m={m} />
    if (m.kind === 'result_files') {
      const meta = m.meta as unknown as ResultFilesMeta
      return <ResultFilesBlock key={m.id} files={meta.files ?? []} root={meta.root ?? null} device={meta.device} note={m.content || undefined} />
    }
    if (m.role === 'user') {
      // Anhänge als Kacheln über der Blase, nie als Pfad-Text
      // Anhänge als Kacheln, Aufträge (z. B. „Design“) als Pillen – beides nie als Rohtext
      const withTags = splitAttachments(content)
      const tagged = splitTags(withTags.text)
      const parts = { text: tagged.text, attachments: withSyncedFiles(withTags.attachments, m.meta) }
      return (
        <MessageShell key={m.id} m={m} text={parts.text} align="end" locked={!!lockedBy} onReply={() => setDraft(quoteFor(parts.text))}>
          <MessageTags list={tagged.tags} />
          <MessageFiles list={parts.attachments} meta={m.meta} messageId={m.id} projectId={m.projectId} />
          {parts.text.trim() && <div className="selectable max-w-[400px] rounded-[18px] bg-userbubble px-4 py-[11px] text-[15px] leading-[1.55] break-words whitespace-pre-wrap">{parts.text}</div>}
          <DeliveryNote meta={m.meta} />
          {idx === firstUserIdx && (m.meta.forwarded || m.meta.source === 'chat') ? (
            <span className="flex items-center gap-1 text-xs text-faint">
              <CornerDownRight size={12} /> Aus dem Projektchat weitergeleitet
            </span>
          ) : null}
        </MessageShell>
      )
    }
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
    // Auftrag bzw. Nachricht des Koordinators: als Eingabe rechts, gekennzeichnet, mit den Worten des Nutzers zum Aufklappen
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
        // Erneut versuchen: nur an der letzten Antwort und nicht während eines Laufs – schickt die vorige Nachricht noch einmal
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
        {retroFiles.get(m.id) && <ResultFilesBlock files={retroFiles.get(m.id)!} root={t.worktreePath ?? project.path ?? null} />}
      </MessageShell>
    )
  }

  const titleItems = (): MenuEntry[] => [
    ...moreItems(),
    { kind: 'separator' },
    { label: 'Verschieben', icon: <ArrowRightLeft size={14} />, submenu: moveItems() },
    { kind: 'separator' },
    { label: 'Löschen', icon: <Trash2 size={14} />, danger: true, onSelect: () => void confirmDeleteThread(t, s) }
  ]
  // Status-Pille nur, wenn sie etwas sagt: bei Chats ohne Projekt nie, bei laufenden Threads zeigt der Verlauf den Fortschritt
  const showChip = !inbox && !isRunning
  const details = (
    <ThreadDetails
      thread={t}
      inbox={inbox}
      routing={d.routing}
      cost={costs.data}
      plan={info?.plan}
      artifacts={threadArtifacts}
      device={device}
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
        <IconButton label={inbox ? 'Zur Startseite' : 'Zurück zu den Threads'} className="h-7 w-7" onClick={back}>
          <ChevronLeft size={16} />
        </IconButton>
        <MenuButton label="Thread-Optionen" items={titleItems} placement="bottom-start" width={260} className="flex min-w-0 items-center gap-1 rounded-lg px-2 py-1 text-ink hover:bg-hover">
          <h2 className="m-0 min-w-0 truncate text-[14px] font-medium" title={t.title}>
            {t.title}
          </h2>
          <ChevronDown size={13} className="flex-none text-muted" />
        </MenuButton>
        <span className="flex-1" />
        {showChip && (
          <Chip bg={chip.bg} fg={chip.fg}>
            {THREAD_STATUS_LABELS[t.status]}
          </Chip>
        )}
        {lockedBy && <span className="flex-none text-xs text-muted">Auf {lockedBy}</span>}
        {/* Teilen gilt dem ganzen Projekt; aus dem Thread heraus zusätzlich „Als Kopie teilen“. Chat ohne Projekt: der Dialog
            fragt zuerst nach einem Projekt und verschiebt den Chat dorthin */}
        <ShareButton
          projectId={project.id}
          threadId={t.id}
          compact
          movingThreadId={inbox ? t.id : undefined}
          moveTo={async (pid) => {
            const res = await act('threads.move', t.id, pid)
            if (!res) return false
            s.reloadProjects()
            s.openThread(pid, t.id, t.title)
            return true
          }}
        />
        {inbox && fileCount > 0 && (
          <IconButton label={`Dateien dieses Chats (${fileCount})`} className="h-7 w-7" onClick={() => setFilesOpen(true)}>
            <Files size={15} />
          </IconButton>
        )}
        <IconButton label={showDetails ? 'Details ausblenden' : 'Details zeigen'} className={cx('h-7 w-7', showDetails && 'bg-hover text-ink')} aria-expanded={showDetails} onClick={() => setShowDetails(!showDetails)}>
          <PanelRight size={15} />
        </IconButton>
      </div>
      {inbox && t.lockedByDevice && (
        <div className="flex items-center gap-3 border-y border-[#E6D3A8] bg-[#FFFBF0] px-4 py-2.5 text-[13px]">
          <span className="h-[7px] w-[7px] flex-none rounded-full bg-[#2F6FEB]" />
          <span className="flex-1">
            <b className="font-medium">Läuft jetzt auf {t.lockedByDevice}.</b> <span className="text-muted">Hier ist der Chat gesperrt, damit nie zwei Geräte am selben Stand arbeiten.</span>
          </span>
          <Button size="sm" onClick={() => void run('handoff.reclaimThreads', [t.id]).then((ok) => ok && toast.info('Chat wird zurückgeholt …'))}>
            Zurückholen
          </Button>
        </div>
      )}
      {tab !== 'log' && (
        <div className="flex items-center gap-2 border-y border-line-soft bg-sidebar px-3 py-1 text-xs">
          <button type="button" onClick={() => setTab('log')} className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-text2 hover:bg-hover hover:text-ink">
            <ChevronLeft size={13} /> Zurück zum Chat
          </button>
          <span className="text-muted">{tab === 'terminal' ? 'Terminal' : 'Änderungen'}</span>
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
                if (openContent({ kind: 'changes', threadId, title: `Änderungen · ${t.title}` })) setTab('log')
              }}
              className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted hover:bg-hover hover:text-ink"
            >
              <Maximize2 size={13} /> Groß im Panel öffnen
            </button>
          </div>
          <ThreadChanges thread={t} />
        </div>
      ) : (
        <div
          ref={scroller}
          className="min-h-0 flex-1 overflow-y-auto"
          {...scrollProps}
        >
          <FileMarksProvider files={markFiles} root={t.worktreePath ?? project.path ?? null}>
          <div className="mx-auto flex w-full max-w-[48rem] flex-col gap-4 px-[22px] py-[18px]">
            {items.length === 0 && <div className="text-[13px] text-muted">Noch kein Verlauf. Der Thread startet gleich.</div>}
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
                  </div>
                )}
              />
            )}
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
              // Nur eine schlichte Zeile; was konkret läuft, steht in den Werkzeugaufrufen des Durchgangs
              <div className="flex items-center gap-2 text-[13px] text-muted">
                <HarnessLogo harness={t.harness} size={16} className="animate-pulse" /> {hl} arbeitet …
              </div>
            )}
          </div>
          </FileMarksProvider>
        </div>
      )}
      {filesOpen && <ChatFilesDialog threadId={threadId} projects={inbox ? (projectList.data ?? []).filter((p) => p.id !== project.id && !p.archived && !!p.path && isLocal(p.location)) : undefined} onClose={() => setFilesOpen(false)} />}

      <div className="relative mx-auto flex w-full max-w-[48rem] flex-col gap-1.5 px-3 pt-2 pb-3">
        {showJump && tab === 'log' && (
          <button
            aria-label="Zum Ende"
            title="Zum Ende"
            className="absolute -top-11 left-1/2 flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-line bg-surface shadow-[0_2px_8px_rgba(0,0,0,0.08)] transition-colors duration-150 hover:bg-hover"
            onClick={jumpToEnd}
          >
            <ChevronDown size={16} />
          </button>
        )}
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
        {/* Fortschritt dockt oben am Eingabefeld an: -mb hebt den Spaltenabstand auf, die 9px des Docks laufen unter den Rand des Composers */}
        {tab !== 'terminal' && !(tab === 'changes' && !inbox) && d.checklist.length > 0 && (
          <div className="-mb-1.5">
            <ChecklistDock key={threadId} items={d.checklist} running={t.status === 'running'} />
          </div>
        )}
        <Composer
          size="sm"
          placeholder={lockedBy ? `Läuft gerade auf ${lockedBy}` : 'Im Thread antworten'}
          disabled={!!lockedBy}
          quote={draft}
          onSend={send}
          onFocus={() => void invoke('threads.prewarm', threadId).catch(() => {})}
          busy={t.status === 'running'}
          onStop={() => void run('threads.stop', threadId)}
          projectId={project.id}
          connectorPick={{ kind: 'thread', threadId }}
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
                projectId={project.id}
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
    </div>
      {showDetails && details}
      {preview && <ArtifactPreview artifact={preview} onClose={() => setPreviewDialog(null)} />}
      {moving && <MoveThreadDialog thread={t} onClose={() => setMoving(false)} />}
    </div>
  )
}
