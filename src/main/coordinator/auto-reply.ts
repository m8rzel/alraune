// Koordinator meldet sich von selbst: Ist ein Thread fertig, hat er eine Frage oder scheitert er, schreibt der
// Koordinator eine kurze Zeile in den Projekt-Chat – ohne dass der Nutzer etwas schreiben muss (wie bei claude.ai).
//
// Sparsam:
// - Ereignisse werden gebündelt (Fenster ab dem ersten Ereignis, Standard 25 s); je Thread zählt nur das letzte.
// - Nur für Läufe, die der Koordinator angestoßen hat (thread_start/thread_message/thread_resume). Was der Nutzer selbst
//   im Thread gestartet oder geschrieben hat, verfolgt er dort – dafür bleibt es bei der Fertig-Meldung (Herkunft:
//   threads/manager threadRunOrigin).
// - Kein Zug, solange der Nutzer gerade einen Koordinator-Zug laufen hat – danach neu versuchen. Nimmt ein Zug des
//   Nutzers den Hinweis „Thread … ist beendet“ mit (takeCoordinatorNotes), entfällt die eigene Rückmeldung zu genau
//   diesem Thread; Fragen per decision_request legen keinen Hinweis ab und bleiben stehen.
// - Obergrenze je Stunde und Projekt; darüber bleibt es bei der Fertig-Meldung.
// - Abschaltbar je Projekt (Projekteinstellungen → Mitteilungen → „Koordinator meldet sich“).
// - Kurzer Kontext (nur die gebündelten Ereignisse und ein knapper Projektstand), eigene Wegwerf-Sitzung, kleines Modell.
// Schleifenschutz: Der Zug läuft OHNE Leitstand-Werkzeuge (kein thread_start/thread_message) – seine Antwort kann
// keinen Thread anstoßen und damit kein neues Ereignis auslösen. Fällt der Zug aus (Limit, offline), bleibt es still.
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Decision, HarnessId } from '@shared/types'
import { HARNESS_LABELS, INBOX_PROJECT_ID } from '@shared/types'
import { HARNESS_EFFORTS } from '@shared/api/phase2'
import { PRODUCT_NAME } from '@shared/brand'
import { harnessPickability } from '@shared/harness-pick'
import { plainInline, plainTitle } from '@shared/notice-text'
import { stripArtifactLinks } from '@shared/artifact-links'
import { internal } from '../bus'
import { getCtx, getRepo } from '../context'
import { cachedHarness, getAdapter } from '../harness/registry'
import type { HarnessEvent, HarnessRunInput } from '../harness/types'
import { getNotifyPrefs } from '../projects/notify-prefs'
import { markHarnessLimited } from '../routing/availability'
import { isRuleUsable } from '../routing/router'
import { onDecisionCreated } from '../services/decisions'
import { harnessPolicyBlock } from '../sync/harness-policy'
import { threadRunOrigin } from '../threads/manager'
import { type CoordinatorNote, onCoordinatorNotesTaken, postMessage } from './chat'
import { coordinatorChoiceFor, isCoordinatorBusy, type ThreadFinishedEvent } from './coordinator'
import { userLanguageRule } from '@shared/i18n'

export type AutoEventKind = 'finished' | 'failed' | 'question'

export interface AutoEvent {
  kind: AutoEventKind
  threadId: string
  title: string
  /** Ergebnis, Frage oder Fehlergrund (Kurzfassung). */
  text: string
  /** Frage per decision_request: gilt nur, solange die Entscheidung offen ist. */
  decisionId?: string
  /** Wer den Lauf angestoßen hat; 'user' = keine eigene Rückmeldung. */
  origin?: 'user' | 'coordinator'
}

export interface AutoReplyOptions {
  /** Sammelfenster ab dem ersten Ereignis. */
  windowMs: number
  /** Höchstens so viele eigene Züge je Stunde und Projekt. */
  maxPerHour: number
}

export const AUTO_REPLY_DEFAULTS: AutoReplyOptions = { windowMs: 25_000, maxPerHour: 6 }
const HOUR = 3_600_000

export interface AutoReplyDeps {
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  /** Abschalter in den Projekteinstellungen. */
  enabled: (projectId: string) => boolean
  /** Läuft gerade ein Koordinator-Zug des Nutzers? */
  busy: (projectId: string) => boolean
  /** Ist das Ereignis beim Auslösen noch der Rede wert (Frage noch offen, Thread noch da)? */
  relevant: (projectId: string, e: AutoEvent) => boolean
  /** Der eigentliche Zug; true = Antwort steht im Chat. */
  run: (projectId: string, events: AutoEvent[]) => Promise<boolean>
}

interface ProjectState {
  pending: Map<string, AutoEvent>
  timer: unknown
  running: boolean
  /** Startzeiten der eigenen Züge (für die Obergrenze je Stunde). */
  starts: number[]
}

/** Bündelung, Drosselung und Abschalter – ohne Electron und ohne Harness, mit austauschbarer Uhr testbar. */
export class AutoReplyScheduler {
  private states = new Map<string, ProjectState>()
  constructor(
    private deps: AutoReplyDeps,
    private opts: AutoReplyOptions = AUTO_REPLY_DEFAULTS
  ) {}

  private state(projectId: string): ProjectState {
    let s = this.states.get(projectId)
    if (!s) {
      s = { pending: new Map(), timer: null, running: false, starts: [] }
      this.states.set(projectId, s)
    }
    return s
  }

  private arm(projectId: string, s: ProjectState): void {
    if (s.timer !== null || s.running) return
    s.timer = this.deps.setTimer(() => {
      s.timer = null
      void this.fire(projectId)
    }, this.opts.windowMs)
  }

  push(projectId: string, e: AutoEvent): void {
    if (projectId === INBOX_PROJECT_ID) return
    // Vom Nutzer direkt im Thread angestoßen: er sieht das Ergebnis dort, der Koordinator schweigt
    if (e.origin === 'user') return
    if (!this.deps.enabled(projectId)) return
    const s = this.state(projectId)
    // Je Thread zählt das letzte Ereignis (Frage, dann fertig → nur „fertig“)
    s.pending.delete(e.threadId)
    s.pending.set(e.threadId, e)
    this.arm(projectId, s)
  }

  /**
   * Ein Zug des Nutzers hat die Fertig-Hinweise dieser Threads mitgenommen: für sie keine eigene Rückmeldung mehr.
   * Nur Ereignisse aus thread.finished (ohne decisionId) – eine offene Frage per decision_request hat keinen Hinweis
   * abgelegt und bleibt stehen. Leere Liste: nichts verwerfen.
   */
  cancel(projectId: string, threadIds: string[]): void {
    const s = this.states.get(projectId)
    if (!s || !threadIds.length) return
    for (const id of threadIds) {
      const e = s.pending.get(id)
      if (e && !e.decisionId) s.pending.delete(id)
    }
    if (!s.pending.size && s.timer !== null) {
      this.deps.clearTimer(s.timer)
      s.timer = null
    }
  }

  pendingCount(projectId: string): number {
    return this.states.get(projectId)?.pending.size ?? 0
  }

  isArmed(projectId: string): boolean {
    return (this.states.get(projectId)?.timer ?? null) !== null
  }

  /** Fenster abgelaufen: Zug starten (oder verschieben/verwerfen). Gibt zurück, ob ein Zug lief. */
  async fire(projectId: string): Promise<boolean> {
    const s = this.state(projectId)
    if (s.timer !== null) {
      this.deps.clearTimer(s.timer)
      s.timer = null
    }
    if (!s.pending.size || s.running) return false
    if (!this.deps.enabled(projectId)) {
      s.pending.clear()
      return false
    }
    // Der Nutzer spricht gerade mit dem Koordinator: nicht dazwischenreden, nach dem Fenster neu versuchen
    if (this.deps.busy(projectId)) {
      this.arm(projectId, s)
      return false
    }
    const events = [...s.pending.values()].filter((e) => this.deps.relevant(projectId, e))
    s.pending.clear()
    if (!events.length) return false
    const now = this.deps.now()
    s.starts = s.starts.filter((t) => now - t < HOUR)
    if (s.starts.length >= this.opts.maxPerHour) return false // Obergrenze: es bleibt bei der Fertig-Meldung
    s.starts.push(now)
    s.running = true
    try {
      return await this.deps.run(projectId, events)
    } catch (err) {
      console.warn('[koordinator] Auto reply failed:', (err as Error).message)
      return false
    } finally {
      s.running = false
      // Was während des Zugs dazukam, bekommt ein eigenes Fenster
      if (s.pending.size) this.arm(projectId, s)
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Modell: günstig nach Routing-Regel, sonst das kleinste bekannte Modell der Koordinator-Harness

/** Modellnamen, die auf ein kleines/günstiges Modell hindeuten (aus der Modell-Liste der Harness-Erkennung). */
const SMALL_MODEL_RE = /(^|[-/_.:])(haiku|flash|mini|nano|lite|small)(\b|[-_.])/i
/** Erstes kleines Modell aus der Liste der Harness-Erkennung (Wortteil, nicht Teilwort: „gemini“ ist kein „mini“). */
export function pickSmallModel(models: readonly string[]): string | undefined {
  return models.find((m) => SMALL_MODEL_RE.test(m))
}
/** Fester Rückfall, wenn die Erkennung keine Modelle liefert (Alias, den die CLI selbst auflöst). */
const SMALL_MODEL_FALLBACK: Partial<Record<HarnessId, string>> = { 'claude-code': 'haiku', gemini: 'gemini-2.5-flash' }
/** Eine Routing-Regel „Kurze Rückmeldung“ (Name oder Stichwort) legt Modell und Aufwand ausdrücklich fest. */
const AUTO_RULE_RE = /rückmeldung|kurzmeldung|auto[- ]?repl|short (reply|update)|status update/i

export function autoReplyModel(projectId: string, harness: HarnessId): { model: string | null; effort: string | null; source: 'rule' | 'detected' | 'fallback' | 'default' } {
  const lowest = HARNESS_EFFORTS[harness][0] ?? null
  const rule = getRepo()
    .listRules(projectId)
    .find((r) => isRuleUsable(r) && r.harness === harness && AUTO_RULE_RE.test([r.label ?? '', ...(r.match.keywords ?? [])].join(' ')))
  // Claude Code mit Haiku: kein --effort (ob Haiku den Aufwand annimmt, ist ungeprüft); eine Regel mit Aufwand gilt trotzdem
  const implicitEffort = (model: string | null) => (harness === 'claude-code' && model && /haiku/i.test(model) ? null : lowest)
  if (rule && (rule.model || rule.effort)) return { model: rule.model, effort: rule.effort ?? implicitEffort(rule.model), source: 'rule' }
  const detected = pickSmallModel(cachedHarness(harness)?.models ?? [])
  if (detected) return { model: detected, effort: implicitEffort(detected), source: 'detected' }
  const fallback = SMALL_MODEL_FALLBACK[harness]
  if (fallback) return { model: fallback, effort: implicitEffort(fallback), source: 'fallback' }
  return { model: null, effort: lowest, source: 'default' }
}

// ---------------------------------------------------------------------------------------------
// Der Zug

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

const KIND_TEXT: Record<AutoEventKind, string> = { finished: 'is done', failed: 'has failed', question: 'needs a decision' }

/** Role of the auto reply. A function: the language rule depends on the app language at the time of the run. */
export function autoReplyRole(): string {
  return `You are the coordinator of this project in ${PRODUCT_NAME} and report on your own in the project chat because threads are done, have a question or have failed. ${userLanguageRule()}
- Write a short message: one, at most two sentences per event – what came out of it or what is needed – and, if obvious, the next step as a suggestion.
- Refer to threads by their title in quotation marks, without IDs. ${PRODUCT_NAME} adds the links to the threads itself.
- If a thread changed files, the chat already asks the user whether to apply them. Do not ask that again.
- No headings, no lists for a single event, no questions to yourself, no tools. Do not make up anything that is not in the events.`
}

/** Prompt des Zugs: nur die gebündelten Ereignisse und ein knapper Projektstand (keine Historie). */
export function buildAutoReplyPrompt(projectId: string, events: AutoEvent[]): string {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  const lines = events.map((e) => `- Thread "${plainTitle(e.title)}" ${KIND_TEXT[e.kind]}${e.text.trim() ? `: ${clip(plainInline(stripArtifactLinks(e.text)), 700)}` : ''}`)
  const open = repo
    .listThreads(projectId)
    .filter((t) => ['running', 'queued', 'needs_you'].includes(t.status) && !events.some((e) => e.threadId === t.id))
    .slice(0, 5)
    .map((t) => `"${plainTitle(t.title)}" (${t.status.replace(/_/g, ' ')})`)
  const state = [`Project: ${project?.name ?? projectId}`, open.length ? `Still open: ${open.join(', ')}` : 'Nothing else is running right now.'].join('\n')
  return `<events>\n${lines.join('\n')}\n</events>\n\n<project_state>\n${state}\n</project_state>\n\nNow write the short update for the project chat.`
}

/** Lauf-Eingabe: eigene Wegwerf-Sitzung, nur lesend, ohne Leitstand-Werkzeuge und ohne Connectors (Schleifenschutz). */
export function autoReplyRunInput(projectId: string, cwd: string, harness: HarnessId, prompt: string): HarnessRunInput {
  const m = autoReplyModel(projectId, harness)
  return {
    threadId: `coordinator-auto:${projectId}`,
    projectId,
    role: 'coordinator',
    location: { kind: 'local', cwd },
    prompt,
    systemContext: autoReplyRole(),
    skills: [],
    model: m.model,
    effort: m.effort,
    resumeSessionId: null,
    mcp: { url: '', token: '' },
    extraMcp: []
  }
}

const RUN_TIMEOUT_MS = 120_000

/** Führt den Zug aus und schreibt die Antwort in den Projekt-Chat. Ausfälle bleiben still (nur Protokoll). */
export async function runAutoReply(projectId: string, events: AutoEvent[]): Promise<boolean> {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project || project.lockedByDevice) return false
  const { harness } = coordinatorChoiceFor(project)
  if (!harnessPickability(harness, cachedHarness(harness)).pickable) return false
  if (harnessPolicyBlock(repo, projectId, harness)) return false
  let cwd = project.path
  if (!existsSync(cwd)) {
    cwd = join(getCtx().dataDir, 'coordinator-cwd', projectId.replace(/[^A-Za-z0-9_-]/g, '_'))
    mkdirSync(cwd, { recursive: true })
  }
  const input = autoReplyRunInput(projectId, cwd, harness, buildAutoReplyPrompt(projectId, events))
  const handle = getAdapter(harness).start(input)
  const timer = setTimeout(() => void handle.stop().catch(() => undefined), RUN_TIMEOUT_MS)
  let last = ''
  let result: { text: string; isError: boolean; costUsd?: number; inputTokens?: number; outputTokens?: number } | null = null
  let failed = false
  try {
    for await (const e of handle.events as AsyncIterable<HarnessEvent>) {
      if (e.type === 'text' && !e.partial) last = e.text
      else if (e.type === 'result') result = { text: e.text, isError: !!e.isError, costUsd: e.costUsd, inputTokens: e.inputTokens, outputTokens: e.outputTokens }
      else if (e.type === 'error') failed = true
      else if (e.type === 'limit') {
        failed = true
        try {
          markHarnessLimited(harness, e.resetsAt)
        } catch {
          /* Routing optional */
        }
      } else if (e.type === 'exit' && e.code !== 0) failed = true
    }
  } finally {
    clearTimeout(timer)
  }
  const res = result as typeof result
  const text = (res && !res.isError ? res.text : '').trim() || last.trim()
  if (!text || res?.isError || (failed && !res)) {
    console.warn(`[koordinator] Auto reply failed (${HARNESS_LABELS[harness]}); keeping the done notice.`)
    return false
  }
  // Ein Thread, der inzwischen verschwunden ist, bekommt keinen Verweis
  const threads = events.map((e) => repo.getThread(e.threadId)).filter((t): t is NonNullable<typeof t> => !!t && t.projectId === projectId)
  postMessage({
    projectId,
    role: 'coordinator',
    content: clip(text, 1500),
    meta: { auto: true, harness, threadIds: threads.map((t) => t.id), threadTitles: threads.map((t) => plainTitle(t.title)) }
  })
  repo.addEvent('coordinator.auto', { events: events.length, harness, model: input.model, effort: input.effort, costUsd: res?.costUsd, inputTokens: res?.inputTokens, outputTokens: res?.outputTokens }, projectId)
  return true
}

// ---------------------------------------------------------------------------------------------
// Verdrahtung

function relevantNow(projectId: string, e: AutoEvent): boolean {
  const repo = getRepo()
  const t = repo.getThread(e.threadId)
  if (!t || t.projectId !== projectId) return false
  if (e.kind !== 'question') return true
  // Fragen nur, solange sie offen sind (der Nutzer hat vielleicht schon geantwortet)
  if (e.decisionId) return repo.getDecision(e.decisionId)?.status === 'open'
  return t.status === 'needs_you'
}

function realDeps(): AutoReplyDeps {
  return {
    now: () => Date.now(),
    setTimer: (fn, ms) => {
      const h = setTimeout(fn, ms)
      h.unref?.()
      return h
    },
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    enabled: (projectId) => getNotifyPrefs(projectId).coordinatorAuto,
    busy: (projectId) => isCoordinatorBusy(projectId),
    relevant: relevantNow,
    run: runAutoReply
  }
}

let scheduler: AutoReplyScheduler | null = null
const offs: Array<() => void> = []

/** Ereignis aus thread.finished in die Bündelung (gestoppte Threads sind keine Meldung wert: das war Absicht). */
export function autoEventFromFinished(e: ThreadFinishedEvent): AutoEvent | null {
  const kind: AutoEventKind | null = e.status === 'review' || e.status === 'done' ? 'finished' : e.status === 'failed' ? 'failed' : e.status === 'needs_you' ? 'question' : null
  if (!kind) return null
  const t = getRepo().getThread(e.threadId)
  return { kind, threadId: e.threadId, title: t?.title ?? 'Thread', text: e.summary ?? '', origin: e.origin ?? threadRunOrigin(e.threadId) }
}

/** Ereignis aus einer neuen Entscheidung eines Threads (decision_request); Rechte-Anfragen zählen nicht. */
export function autoEventFromDecision(d: Decision): AutoEvent | null {
  if (!d.threadId || d.kind !== 'choice') return null
  const t = getRepo().getThread(d.threadId)
  return { kind: 'question', threadId: d.threadId, title: t?.title ?? 'Thread', text: d.question, decisionId: d.id, origin: threadRunOrigin(d.threadId) }
}

/** Threads, deren Fertig-Hinweis ein Zug des Nutzers mitgenommen hat. */
export function finishedThreadsOf(taken: CoordinatorNote[]): string[] {
  return [...new Set(taken.filter((n) => n.finished && n.threadId).map((n) => n.threadId!))]
}

/** Einmalig beim Start (registerCoordinatorIpc); Tests können eigene Optionen und Abhängigkeiten setzen. */
export function initAutoReply(opts: Partial<AutoReplyOptions> = {}, deps: Partial<AutoReplyDeps> = {}): AutoReplyScheduler {
  stopAutoReply()
  const s = new AutoReplyScheduler({ ...realDeps(), ...deps }, { ...AUTO_REPLY_DEFAULTS, ...opts })
  scheduler = s
  const onFinished = (e: ThreadFinishedEvent) => {
    try {
      const ev = autoEventFromFinished(e)
      if (ev) s.push(e.projectId, ev)
    } catch (err) {
      console.warn('[koordinator] Event for the auto reply not handled:', err)
    }
  }
  internal.on('thread.finished', onFinished)
  offs.push(() => internal.off('thread.finished', onFinished))
  let live = true
  onDecisionCreated((d) => {
    if (!live) return
    const ev = autoEventFromDecision(d)
    if (ev) s.push(d.projectId, ev)
  })
  offs.push(() => (live = false))
  offs.push(onCoordinatorNotesTaken((projectId, taken) => s.cancel(projectId, finishedThreadsOf(taken))))
  return s
}

export function stopAutoReply(): void {
  offs.splice(0).forEach((o) => o())
  scheduler = null
}

export function autoReplyScheduler(): AutoReplyScheduler | null {
  return scheduler
}
