// Vertrag des Thread-Managers. Das Thread-Modul füllt die Rümpfe; die Signaturen bleiben stabil.
//
// Ablauf eines Threads: anlegen → Routing → Worktree → Harness-Lauf. Die HarnessEvents werden zu Nachrichten,
// Status, Schritt-Text und Checkliste. Folge-Nachrichten starten einen neuen Lauf mit resumeSessionId;
// läuft gerade einer, warten sie in einer Warteschlange.
//
// Live-Text: Teil-Text erzeugt einmal message.created (leere Nachricht) und danach message.delta mit dem
// jeweils NEUEN Textstück (anhängen). Der fertige Text steht anschließend in der DB, dazu kommt thread.updated.
import type { SendToThreadOptions, StartThreadInput } from '@shared/ipc'
import type { ChecklistState, HarnessId, Message, MessageKind, MessageRole, RoutingResolution, Thread, ThreadStatus } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { emitUi, internal } from '../bus'
import { getCtx, getRepo } from '../context'
import { getAdapter } from '../harness/registry'
import { type HarnessEvent, type HarnessRun, UnsupportedLocationError, workLocationFor } from '../harness/types'
import { getMcpEndpoint } from '../mcp/endpoint'
import { markHarnessLimited } from '../routing/availability'
import { assertProjectUnlocked } from '../services/locks'
import { recordHarnessSwitch, recordRoutingDecision, resolveRouting } from '../routing/service'
import { onDecisionAnswered } from '../services/decisions'
import { buildProjectContext } from '../services/memory'
import { emitThreadAttention } from './events'
import { prepareWorkdir } from './worktree'

export interface StartThreadOptions extends StartThreadInput {
  /** Bereits getroffene Routing-Entscheidung (sonst löst der Manager selbst auf). */
  routing?: RoutingResolution
  /** Wer hat gestartet: 'user' (direkt in der Oberfläche) oder 'coordinator'. */
  startedBy?: 'user' | 'coordinator'
}

// ---------------------------------------------------------------------------------------------
// Interner Zustand

interface ActiveRun {
  threadId: string
  projectId: string
  run: HarnessRun | null
  /** Nachrichten, die nach dem aktuellen Lauf gesendet werden. */
  queue: string[]
  stopping: boolean
  /** Promise, das nach Ende des Laufs (inkl. Warteschlange) auflöst. */
  done: Promise<void>
}

const active = new Map<string, ActiveRun>()
const HANDOFF_KEY = 'threads.pausedForHandoff'
const TOOL_OUTPUT_MAX = 1200
let hooksInstalled = false

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const firstLine = (s: string, n = 160) => clip((s.trim().split('\n').find((l) => l.trim()) ?? '').trim(), n)

function addMsg(input: { projectId: string; threadId: string | null; role: MessageRole; kind?: MessageKind; content: string; meta?: Record<string, unknown> }): Message {
  const m = getRepo().addMessage(input)
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: m })
  return m
}

function patchThread(threadId: string, patch: Partial<Thread>): Thread {
  const t = getRepo().updateThread(threadId, patch)
  emitUi({ type: 'thread.updated', projectId: t.projectId, threadId })
  return t
}

/** Internes Event für den Koordinator (siehe ARCHITEKTUR.md „Interne Events“). */
function emitFinished(t: Pick<Thread, 'projectId' | 'id'>, status: ThreadStatus, summary?: string): void {
  internal.emit('thread.finished', { projectId: t.projectId, threadId: t.id, status, summary: summary ? clip(summary, 2000) : undefined })
}

function statusLine(t: Pick<Thread, 'projectId' | 'id'>, text: string, meta: Record<string, unknown> = {}): void {
  addMsg({ projectId: t.projectId, threadId: t.id, role: 'system', kind: 'status', content: text, meta })
}

/** Einmalig: auf beantwortete Entscheidungen reagieren (Thread arbeitet weiter → Status zurück auf 'running'). */
export function initThreadManager(): void {
  if (hooksInstalled) return
  hooksInstalled = true
  onDecisionAnswered((d) => {
    if (!d.threadId) return
    const t = getRepo().getThread(d.threadId)
    if (!t || t.status !== 'needs_you') return
    if (active.has(t.id)) patchThread(t.id, { status: 'running' })
  })
}

/** Beim App-Start: Threads, die beim Absturz noch liefen, auf 'stopped' setzen. */
export function recoverCrashedThreads(): number {
  const repo = getRepo()
  const crashed = repo.listThreadsByStatus(['running'])
  for (const t of crashed) {
    if (active.has(t.id)) continue
    patchThread(t.id, { status: 'stopped', stepText: 'Unterbrochen (App wurde beendet)' })
    statusLine(t, 'Lauf wurde unterbrochen, weil Leitstand beendet wurde. Mit „Fortsetzen“ geht es weiter.')
  }
  return crashed.length
}

// ---------------------------------------------------------------------------------------------
// System-Kontext

const THREAD_RULES = `# Regeln für diesen Thread (Leitstand)
- Du arbeitest als Thread im Leitstand. Der Nutzer sieht deinen Fortschritt in einer Übersicht.
- Lege zu Beginn eine kurze Checkliste mit dem Werkzeug mcp__leitstand__checklist_set an und halte sie aktuell (todo/doing/done).
- Wenn du eine Entscheidung oder Information vom Nutzer brauchst, nutze mcp__leitstand__decision_request statt im Text zu fragen.
- Wichtige, dauerhafte Erkenntnisse über das Projekt kannst du mit mcp__leitstand__memory_write festhalten.
- Beende deine Arbeit mit einer kurzen Zusammenfassung (2–5 Sätze): was erledigt ist, was offen bleibt.
- Antworte auf Deutsch.`

const THREAD_RULES_NO_MCP = `# Regeln für diesen Thread (Leitstand)
- Du arbeitest als Thread im Leitstand. Der Nutzer sieht deinen Fortschritt in einer Übersicht.
- Die Leitstand-Werkzeuge (mcp__leitstand__*) sind in diesem Lauf nicht verfügbar. Führe deine Checkliste mit deinem eigenen Todo-Werkzeug, falls vorhanden.
- Beende deine Arbeit mit einer kurzen Zusammenfassung (2–5 Sätze): was erledigt ist, was offen bleibt.
- Antworte auf Deutsch.`

function buildSystemContext(t: Thread, opts: { reason?: string | null; workdirNote?: string | null; history?: string | null; withMcp: boolean }): string {
  const parts = [buildProjectContext(t.projectId), opts.withMcp ? THREAD_RULES : THREAD_RULES_NO_MCP]
  const info = [`Thread: ${t.title}`]
  if (t.worktreePath) info.push(`Arbeitsordner: ${t.worktreePath}`)
  if (t.branch) info.push(`Branch: ${t.branch}`)
  if (opts.workdirNote) info.push(opts.workdirNote)
  if (opts.reason) info.push(`Routing: ${opts.reason}`)
  parts.push(`## Thread\n${info.join('\n')}`)
  if (opts.history) parts.push(`## Bisheriger Verlauf (Übergabe von einer anderen Harness)\n${opts.history}`)
  return parts.filter(Boolean).join('\n\n')
}

/** Kurze Verlaufszusammenfassung für Harness-Wechsel und Neustart ohne Sitzung. */
export function buildHistorySummary(threadId: string, maxChars = 8000): string {
  const t = getRepo().getThread(threadId)
  if (!t) return ''
  const msgs = getRepo().listMessages(t.projectId, threadId, 2000)
  const lines: string[] = []
  for (const m of msgs) {
    if (m.kind === 'text') {
      const who = m.role === 'user' ? 'Nutzer' : m.role === 'coordinator' ? 'Koordinator' : m.role === 'thread' ? 'Agent' : 'System'
      lines.push(`${who}: ${clip(m.content.trim(), 1500)}`)
    } else if (m.kind === 'tool_use') lines.push(`(Werkzeug) ${m.content}`)
    else if (m.kind === 'error') lines.push(`(Fehler) ${clip(m.content, 300)}`)
  }
  const checklist = getRepo().getChecklist(threadId)
  if (checklist.length) lines.push('Checkliste:\n' + checklist.map((c) => `- [${c.state === 'done' ? 'x' : c.state === 'doing' ? '~' : ' '}] ${c.text}`).join('\n'))
  let text = lines.join('\n')
  if (text.length > maxChars) text = '[… ältere Einträge gekürzt]\n' + text.slice(text.length - maxChars)
  return text
}

// ---------------------------------------------------------------------------------------------
// Checkliste aus Harness-eigenen Todo-Werkzeugen (Claude TodoWrite, Codex todo_list, OpenCode todowrite)

export function checklistFromTool(name: string, input: unknown): { text: string; state: ChecklistState }[] | null {
  const n = name.toLowerCase()
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, any>
  const mapState = (s: unknown, completed?: unknown): ChecklistState =>
    completed === true || s === 'completed' || s === 'done' ? 'done' : s === 'in_progress' || s === 'doing' ? 'doing' : 'todo'
  if ((n === 'todowrite' || n === 'write_todos') && Array.isArray(i.todos))
    return i.todos.map((x: any) => ({ text: String(x.content ?? x.description ?? x.text ?? ''), state: mapState(x.status) })).filter((x: any) => x.text)
  if (n === 'todo_list' && Array.isArray(i.items)) return i.items.map((x: any) => ({ text: String(x.text ?? ''), state: mapState(undefined, x.completed) })).filter((x: any) => x.text)
  return null
}

// ---------------------------------------------------------------------------------------------
// Lauf

interface RunOptions {
  prompt: string
  resume: boolean
  history?: string | null
  reason?: string | null
  workdirNote?: string | null
}

function launch(threadId: string, opts: RunOptions): ActiveRun {
  const t = getRepo().getThread(threadId)!
  let resolveDone!: () => void
  const ar: ActiveRun = { threadId, projectId: t.projectId, run: null, queue: [], stopping: false, done: new Promise((r) => (resolveDone = r)) }
  active.set(threadId, ar)
  void (async () => {
    let next: RunOptions | null = opts
    try {
      while (next) {
        await runOnce(ar, next)
        const q = ar.queue.shift()
        next = !ar.stopping && q !== undefined ? { prompt: q, resume: true } : null
      }
    } catch (err) {
      console.error('[threads] Lauf fehlgeschlagen:', err)
      const cur = getRepo().getThread(threadId)
      if (cur) {
        addMsg({ projectId: cur.projectId, threadId, role: 'system', kind: 'error', content: `Interner Fehler: ${(err as Error).message}` })
        patchThread(threadId, { status: 'failed', stepText: 'Interner Fehler', unread: true })
      }
    } finally {
      active.delete(threadId)
      resolveDone()
    }
  })()
  return ar
}

async function runOnce(ar: ActiveRun, opts: RunOptions): Promise<void> {
  const repo = getRepo()
  let t = repo.getThread(ar.threadId)!
  const project = repo.getProject(t.projectId)!
  const adapter = getAdapter(t.harness)

  let mcp = { url: '', token: '' }
  try {
    mcp = getMcpEndpoint({ projectId: t.projectId, threadId: t.id })
  } catch {
    statusLine(t, 'Leitstand-Werkzeuge (MCP) sind gerade nicht erreichbar – der Thread läuft ohne Checkliste und Entscheidungen.')
  }

  const location = workLocationFor(project.location, t.worktreePath ?? project.path)
  // Entfernte Orte (VPS/Cloud) kommen später; nie still lokal ausführen.
  if (location.kind !== 'local') throw new UnsupportedLocationError(location)
  const resumeSessionId = opts.resume ? t.sessionId : null
  t = patchThread(t.id, { status: 'running', stepText: resumeSessionId ? 'Setzt fort …' : 'Startet …' })
  const run = adapter.start({
    threadId: t.id,
    projectId: t.projectId,
    location,
    prompt: opts.prompt,
    systemContext: buildSystemContext(t, { reason: opts.reason, workdirNote: opts.workdirNote, history: opts.history, withMcp: !!mcp.url }),
    model: t.model,
    effort: t.effort,
    resumeSessionId,
    mcp
  })
  ar.run = run

  // Zustand dieses Laufs
  let streamMsg: { id: string; text: string } | null = null
  let lastText = ''
  let result: { text: string; isError: boolean } | null = null
  let exitCode: number | null = null
  const errors: string[] = []
  let limitHit = false
  const toolNames = new Map<string, string>()
  /** Werkzeug-Aufrufe ohne eigene Nachricht (Checkliste) – deren Ergebnis auch nicht zeigen. */
  const silentTools = new Set<string>()

  const finalizeStream = (finalText?: string) => {
    if (!streamMsg) return
    const text = finalText ?? streamMsg.text
    repo.updateMessage(streamMsg.id, { content: text })
    lastText = text
    streamMsg = null
    emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
  }

  const handle = (e: HarnessEvent) => {
    switch (e.type) {
      case 'session':
        if (e.sessionId && e.sessionId !== repo.getThread(t.id)?.sessionId) repo.updateThread(t.id, { sessionId: e.sessionId })
        break
      case 'text':
        if (e.partial) {
          if (!streamMsg) {
            const m = addMsg({ projectId: t.projectId, threadId: t.id, role: 'thread', kind: 'text', content: '', meta: { harness: t.harness, streaming: true } })
            streamMsg = { id: m.id, text: '' }
            patchThread(t.id, { stepText: 'Schreibt …' })
          }
          streamMsg.text += e.text
          emitUi({ type: 'message.delta', projectId: t.projectId, threadId: t.id, messageId: streamMsg.id, text: e.text })
        } else if (streamMsg) {
          finalizeStream(e.text)
        } else {
          addMsg({ projectId: t.projectId, threadId: t.id, role: 'thread', kind: 'text', content: e.text, meta: { harness: t.harness } })
          lastText = e.text
        }
        break
      case 'tool_use': {
        finalizeStream()
        toolNames.set(e.id, e.name)
        const items = checklistFromTool(e.name, e.input)
        if (items || e.name.endsWith('checklist_set')) silentTools.add(e.id)
        if (items) {
          repo.setChecklist(t.id, items)
          emitUi({ type: 'checklist.updated', projectId: t.projectId, threadId: t.id })
          const doing = items.find((i) => i.state === 'doing')
          if (doing) patchThread(t.id, { stepText: clip(doing.text, 120) })
          break
        }
        if (e.name.endsWith('checklist_set')) break // erledigt der MCP-Server
        let input = ''
        try {
          input = clip(JSON.stringify(e.input), 2000)
        } catch {
          /* egal */
        }
        addMsg({ projectId: t.projectId, threadId: t.id, role: 'thread', kind: 'tool_use', content: e.summary, meta: { toolId: e.id, name: e.name, input } })
        patchThread(t.id, { stepText: clip(e.summary, 120) })
        break
      }
      case 'tool_result': {
        const name = toolNames.get(e.id) ?? ''
        if (silentTools.has(e.id)) break
        if (!e.output.trim() && !e.isError) break
        addMsg({
          projectId: t.projectId,
          threadId: t.id,
          role: 'thread',
          kind: 'tool_result',
          content: clip(e.output, TOOL_OUTPUT_MAX),
          meta: { toolId: e.id, name, isError: !!e.isError, truncated: e.output.length > TOOL_OUTPUT_MAX }
        })
        break
      }
      case 'file_changed':
        break // steht schon in der tool_use-Zeile
      case 'question':
        finalizeStream()
        addMsg({ projectId: t.projectId, threadId: t.id, role: 'thread', kind: 'text', content: e.text, meta: { question: true } })
        t = patchThread(t.id, { status: 'needs_you', unread: true, stepText: clip(e.text, 120) })
        emitThreadAttention({ kind: 'needs_you', thread: t, text: e.text })
        emitFinished(t, 'needs_you', e.text)
        break
      case 'result':
        finalizeStream()
        result = { text: e.text, isError: !!e.isError }
        if (e.costUsd !== undefined || e.durationMs !== undefined) repo.addEvent('thread.run', { costUsd: e.costUsd, durationMs: e.durationMs, harness: t.harness }, t.projectId, t.id)
        break
      case 'error':
        finalizeStream()
        errors.push(e.message)
        addMsg({ projectId: t.projectId, threadId: t.id, role: 'system', kind: 'error', content: e.message })
        break
      case 'limit':
        finalizeStream()
        limitHit = true
        try {
          markHarnessLimited(t.harness, e.resetsAt)
        } catch {
          /* Routing-Modul optional */
        }
        addMsg({ projectId: t.projectId, threadId: t.id, role: 'system', kind: 'error', content: `Limit erreicht: ${e.message}`, meta: { limit: true, resetsAt: e.resetsAt ?? null } })
        repo.addEvent('harness.limit', { harness: t.harness, message: e.message, resetsAt: e.resetsAt ?? null }, t.projectId, t.id)
        break
      case 'exit':
        exitCode = e.code
        break
    }
  }

  for await (const e of run.events) {
    try {
      handle(e)
    } catch (err) {
      console.error('[threads] Event nicht verarbeitet:', e.type, err)
    }
  }
  finalizeStream()
  ar.run = null

  // Abschluss
  const cur = repo.getThread(t.id)!
  if (ar.stopping) return // stopThread setzt Status selbst
  // Weitere Nachricht in der Warteschlange → kein Abschluss, nächster Lauf folgt
  if (ar.queue.length) return

  const res = result as { text: string; isError: boolean } | null
  const failed = res ? res.isError : exitCode !== 0 || errors.length > 0
  const summary = (res?.text?.trim() || lastText.trim() || (failed ? errors.at(-1) ?? 'Lauf fehlgeschlagen' : '')).trim()
  // Ergebnis-Text steht meist schon als letzte Nachricht im Thread; sonst ergänzen
  if (res?.text?.trim() && res.text.trim() !== lastText.trim() && !res.isError)
    addMsg({ projectId: t.projectId, threadId: t.id, role: 'thread', kind: 'text', content: res.text, meta: { harness: t.harness, result: true } })
  if (res?.isError && res.text.trim() && !errors.includes(res.text)) addMsg({ projectId: t.projectId, threadId: t.id, role: 'system', kind: 'error', content: res.text })

  const status: ThreadStatus = failed ? 'failed' : 'review'
  const done = patchThread(t.id, {
    status: cur.status === 'needs_you' && !failed ? 'needs_you' : status,
    stepText: failed ? (limitHit ? 'Limit erreicht' : 'Fehlgeschlagen') : 'Fertig – Review bereit',
    unread: true
  })
  addMsg({
    projectId: t.projectId,
    threadId: null,
    role: 'thread',
    kind: 'text',
    content: failed ? `**${t.title}** ist fehlgeschlagen: ${clip(summary, 600)}` : `**${t.title}** ist fertig.\n\n${clip(summary, 1500)}`,
    meta: { threadId: t.id, threadTitle: t.title, status: done.status, harness: t.harness }
  })
  emitThreadAttention({ kind: failed ? 'failed' : 'finished', thread: done, text: firstLine(summary) || (failed ? 'Fehlgeschlagen' : 'Fertig') })
  emitFinished(done, done.status, summary)
}

// ---------------------------------------------------------------------------------------------
// Öffentliche Funktionen (Vertrag)

export async function startThread(opts: StartThreadOptions): Promise<Thread> {
  initThreadManager()
  const repo = getRepo()
  const project = repo.getProject(opts.projectId)
  if (!project) throw new Error('Projekt nicht gefunden')
  assertProjectUnlocked(project.id)
  // Entfernte Arbeitsorte früh ablehnen, bevor Thread und Worktree angelegt werden
  const loc = workLocationFor(project.location, project.path)
  if (loc.kind !== 'local') throw new UnsupportedLocationError(loc)

  const routing =
    opts.routing ??
    (await resolveRouting({ projectId: opts.projectId, prompt: opts.prompt, taskKind: opts.taskKind, explicitHarness: opts.harness, explicitModel: opts.model }))
  let t = repo.createThread({
    projectId: opts.projectId,
    title: opts.title.trim() || clip(opts.prompt.trim(), 60) || 'Neuer Thread',
    harness: routing.harness,
    model: routing.model ?? opts.model ?? null,
    effort: routing.effort,
    taskKind: routing.taskKind ?? opts.taskKind ?? null
  })
  try {
    recordRoutingDecision(t.id, t.projectId, routing)
  } catch (err) {
    console.error('[threads] Routing-Entscheidung nicht gespeichert:', err)
  }
  emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
  statusLine(t, routing.reason || `${HARNESS_LABELS[routing.harness]} gewählt`, { routing: true, ruleId: routing.ruleId, fallbackUsed: routing.fallbackUsed })
  addMsg({ projectId: t.projectId, threadId: t.id, role: opts.startedBy === 'coordinator' ? 'coordinator' : 'user', kind: 'text', content: opts.prompt })
  if (opts.startedBy !== 'coordinator') {
    // Direkt in der Oberfläche gestartet: Verweis im Projekt-Chat (der Koordinator legt seinen eigenen an)
    addMsg({ projectId: t.projectId, threadId: null, role: 'system', kind: 'thread_card', content: t.title, meta: { threadId: t.id, threadTitle: t.title, harness: t.harness, reason: routing.reason } })
  }

  const wd = await prepareWorkdir({ projectPath: project.path, dataDir: getCtx().dataDir, projectId: t.projectId, threadId: t.id, title: t.title })
  t = patchThread(t.id, { worktreePath: wd.path, branch: wd.branch })
  statusLine(t, wd.note, { workdir: wd.kind, path: wd.path, branch: wd.branch })

  launch(t.id, { prompt: opts.prompt, resume: false, reason: routing.reason, workdirNote: wd.kind === 'project' ? wd.note : null })
  return repo.getThread(t.id)!
}

export async function sendToThread(threadId: string, text: string, opts?: SendToThreadOptions & { from?: 'user' | 'coordinator' }): Promise<void> {
  initThreadManager()
  const repo = getRepo()
  let t = repo.getThread(threadId)
  if (!t) throw new Error('Thread nicht gefunden')
  assertProjectUnlocked(t.projectId)
  addMsg({ projectId: t.projectId, threadId, role: opts?.from === 'coordinator' ? 'coordinator' : 'user', kind: 'text', content: text })
  patchThread(threadId, { unread: false })

  // Harness-Wechsel: neue Sitzung, Verlauf als Kontext
  if (opts?.harness && opts.harness !== t.harness) {
    const from = t.harness
    const to: HarnessId = opts.harness
    const mode = opts.switchMode ?? 'once'
    if (active.has(threadId)) await stopRun(threadId)
    try {
      recordHarnessSwitch(threadId, to, mode)
    } catch (err) {
      console.error('[threads] Harness-Wechsel nicht gespeichert:', err)
    }
    const history = buildHistorySummary(threadId)
    t = patchThread(threadId, { harness: to, sessionId: null, model: null })
    statusLine(t, `Wechsel von ${HARNESS_LABELS[from]} zu ${HARNESS_LABELS[to]}${mode === 'rule' ? ' – als Regel gemerkt' : ' – nur diesmal'}. Verlauf wird übergeben.`, {
      switch: true,
      from,
      to,
      mode
    })
    launch(threadId, { prompt: text, resume: false, history })
    return
  }

  const ar = active.get(threadId)
  if (ar && !ar.stopping) {
    ar.queue.push(text)
    patchThread(threadId, { stepText: 'Neue Nachricht wartet auf den laufenden Schritt' })
    return
  }
  if (ar) await ar.done
  t = repo.getThread(threadId)!
  launch(threadId, t.sessionId ? { prompt: text, resume: true } : { prompt: text, resume: false, history: buildHistorySummary(threadId) })
}

async function stopRun(threadId: string): Promise<boolean> {
  const ar = active.get(threadId)
  if (!ar) return false
  ar.stopping = true
  ar.queue.length = 0
  try {
    await ar.run?.stop()
  } catch (err) {
    console.error('[threads] Stoppen fehlgeschlagen:', err)
  }
  await ar.done
  return true
}

export async function stopThread(threadId: string, opts?: { reason?: string; /** true = für Gerätewechsel anhalten, später fortsetzen */ forHandoff?: boolean }): Promise<void> {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) throw new Error('Thread nicht gefunden')
  const wasRunning = await stopRun(threadId)
  if (!wasRunning && !['running', 'queued', 'needs_you'].includes(t.status)) return
  if (opts?.forHandoff) {
    const paused = new Set(repo.getSetting<string[]>(HANDOFF_KEY, []))
    paused.add(threadId)
    repo.setSetting(HANDOFF_KEY, [...paused])
  }
  const u = patchThread(threadId, { status: 'stopped', stepText: opts?.forHandoff ? 'Angehalten für Gerätewechsel' : 'Gestoppt' })
  emitFinished(u, 'stopped', opts?.reason)
  statusLine(u, opts?.reason ? `Gestoppt: ${opts.reason}` : opts?.forHandoff ? 'Angehalten für den Gerätewechsel.' : 'Gestoppt.', { forHandoff: !!opts?.forHandoff })
}

export async function resumeThread(threadId: string, note?: string): Promise<void> {
  initThreadManager()
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) throw new Error('Thread nicht gefunden')
  assertProjectUnlocked(t.projectId)
  const paused = repo.getSetting<string[]>(HANDOFF_KEY, [])
  if (paused.includes(threadId)) repo.setSetting(HANDOFF_KEY, paused.filter((id) => id !== threadId))
  if (active.has(threadId)) return
  const prompt = note?.trim() || 'Mach dort weiter, wo du aufgehört hast.'
  statusLine(t, note?.trim() ? `Fortgesetzt: ${note.trim()}` : 'Fortgesetzt.')
  if (!t.worktreePath) {
    const project = repo.getProject(t.projectId)
    if (project) patchThread(threadId, { worktreePath: project.path })
  }
  launch(threadId, t.sessionId ? { prompt, resume: true } : { prompt, resume: false, history: buildHistorySummary(threadId) })
}

/** Threads, die für den Gerätewechsel angehalten wurden (für das Fortsetzen auf dem Zielgerät). */
export function threadsPausedForHandoff(projectId?: string): string[] {
  const repo = getRepo()
  const ids = repo.getSetting<string[]>(HANDOFF_KEY, [])
  return projectId ? ids.filter((id) => repo.getThread(id)?.projectId === projectId) : ids
}

/** Alle laufenden Threads eines Projekts (für Gerätewechsel). */
export function runningThreadIds(projectId: string): string[] {
  return [...active.values()].filter((a) => a.projectId === projectId && !a.stopping).map((a) => a.threadId)
}

/** Für Tests: wartet, bis der Thread keinen Lauf mehr hat. */
export async function waitForThreadIdle(threadId: string): Promise<void> {
  for (let ar = active.get(threadId); ar; ar = active.get(threadId)) await ar.done
}

/** Beim Beenden der App: alle Läufe anhalten (Status 'stopped', später fortsetzbar). */
export async function stopAllThreads(reason = 'Leitstand wurde beendet'): Promise<void> {
  await Promise.all([...active.keys()].map((id) => stopThread(id, { reason }).catch(() => {})))
}

/** Anzahl aktiver Läufe (alle Projekte). */
export function runningCount(): number {
  return active.size
}
