// The coordinator speaks up on its own: when a thread finishes, has a question or fails, the
// coordinator writes a short line into the project chat – without the user having to write anything (as on claude.ai).
//
// Sparing:
// - Events are batched (window from the first event, default 25 s); per thread only the last one counts.
// - Only for runs the coordinator started (thread_start/thread_message/thread_resume). What the user started or wrote
//   in the thread themselves, they follow there – for that it stays with the done notice (origin:
//   threads/manager threadRunOrigin).
// - No turn while the user has a coordinator turn running – try again afterwards. If a turn of the
//   user takes the note "Thread … ist beendet" along (takeCoordinatorNotes), the own reply about exactly
//   this thread is dropped. The same if the turn sees the ended thread via thread_list (noteThreadsSeen); questions via decision_request leave no note and remain.
// - Cap per hour and project; above it, it stays with the done notice.
// - Can be switched off per project (project settings → Notifications → "Koordinator meldet sich").
// - Short context (only the batched events and a brief project status), own throwaway session, small model.
// Loop protection: the turn runs WITHOUT Leitstand tools (no thread_start/thread_message) – its answer cannot
// start a thread and thus cannot trigger a new event. If the turn fails (limit, offline), it stays silent.
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Decision, HarnessId } from '@shared/types'
import { HARNESS_LABELS, INBOX_PROJECT_ID } from '@shared/types'
import { HARNESS_EFFORTS } from '@shared/api/phase2'
import { PRODUCT_NAME } from '@shared/brand'
import { harnessPickability } from '@shared/harness-pick'
import { plainInline, plainTitle } from '@shared/notice-text'
import { shortQuestion } from '@shared/decision-card'
import { stripArtifactLinks } from '@shared/artifact-links'
import { composeDigest, parseDigestWords, type DigestItem, type DigestWords } from '@shared/thread-digest'
import { briefResult, detailsOf, latestThreadNotices, threadResultState } from '@shared/thread-result'
import { firstSentence } from '@shared/thread-routing'
import { internal } from '../bus'
import { getCtx, getRepo } from '../context'
import { nowIso } from '../db/db'
import { resolveAccount, runAccount } from '../harness/accounts'
import { cachedHarness, cachedHarnessFor, getAdapter } from '../harness/registry'
import type { HarnessEvent, HarnessRunInput } from '../harness/types'
import { isCommandStep } from '../harness/util'
import { getNotifyPrefs } from '../projects/notify-prefs'
import { markHarnessLimited } from '../routing/availability'
import { isRuleUsable } from '../routing/router'
import { onDecisionCreated } from '../services/decisions'
import { harnessPolicyBlock } from '../sync/harness-policy'
import { threadRunOrigin } from '../threads/manager'
import { type CoordinatorNote, onCoordinatorNotesTaken, postMessage } from './chat'
import { coordinatorChoiceFor, isCoordinatorBusy, type ThreadFinishedEvent } from './coordinator'
import { threadDiff } from '../review/diff'
import { t as tr, userLanguageRule } from '@shared/i18n'

export type AutoEventKind = 'finished' | 'failed' | 'question'

export interface AutoEvent {
  kind: AutoEventKind
  threadId: string
  title: string
  /** Result, question or failure reason (summary). */
  text: string
  /** Question via decision_request: only valid while the decision is open. */
  decisionId?: string
  /** Who started the run; 'user' = no own reply. */
  origin?: 'user' | 'coordinator'
}

export interface AutoReplyOptions {
  /** Collection window from the first event. */
  windowMs: number
  /** At most this many own turns per hour and project. */
  maxPerHour: number
}

export const AUTO_REPLY_DEFAULTS: AutoReplyOptions = { windowMs: 25_000, maxPerHour: 6 }
const HOUR = 3_600_000

export interface AutoReplyDeps {
  now: () => number
  setTimer: (fn: () => void, ms: number) => unknown
  clearTimer: (handle: unknown) => void
  /** Off switch in the project settings. */
  enabled: (projectId: string) => boolean
  /** Is a coordinator turn of the user currently running? */
  busy: (projectId: string) => boolean
  /** Is the event still worth mentioning when firing (question still open, thread still there)? */
  relevant: (projectId: string, e: AutoEvent) => boolean
  /** The actual turn; true = answer is in the chat. */
  run: (projectId: string, events: AutoEvent[]) => Promise<boolean>
}

interface ProjectState {
  pending: Map<string, AutoEvent>
  timer: unknown
  running: boolean
  /** Start times of own turns (for the per-hour cap). */
  starts: number[]
}

/** Batching, throttling and off switch – without Electron and without a harness, testable with a swappable clock. */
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
    // Started by the user directly in the thread: they see the result there, the coordinator stays silent
    if (e.origin === 'user') return
    if (!this.deps.enabled(projectId)) return
    const s = this.state(projectId)
    // Per thread the last event counts (question, then done → only "done")
    s.pending.delete(e.threadId)
    s.pending.set(e.threadId, e)
    this.arm(projectId, s)
  }

  /**
   * A user turn took along the done notes of these threads: no own reply for them anymore.
   * Only events from thread.finished (without decisionId) – an open question via decision_request left no note
   * and remains. Empty list: discard nothing.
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

  /** Window expired: start a turn (or postpone/discard). Returns whether a turn ran. */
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
    // The user is currently talking to the coordinator: don't interrupt, try again after the window
    if (this.deps.busy(projectId)) {
      this.arm(projectId, s)
      return false
    }
    const events = [...s.pending.values()].filter((e) => this.deps.relevant(projectId, e))
    s.pending.clear()
    if (!events.length) return false
    const now = this.deps.now()
    s.starts = s.starts.filter((t) => now - t < HOUR)
    if (s.starts.length >= this.opts.maxPerHour) return false // Cap reached: it stays with the done notice
    s.starts.push(now)
    s.running = true
    try {
      return await this.deps.run(projectId, events)
    } catch (err) {
      console.warn('[koordinator] Auto reply failed:', (err as Error).message)
      return false
    } finally {
      s.running = false
      // Whatever arrived during the turn gets its own window
      if (s.pending.size) this.arm(projectId, s)
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Model: cheap per routing rule, otherwise the smallest known model of the coordinator harness

/** Model names that hint at a small/cheap model (from the model list of harness detection). */
const SMALL_MODEL_RE = /(^|[-/_.:])(haiku|flash|mini|nano|lite|small)(\b|[-_.])/i
/** First small model from the harness detection list (word part, not substring: "gemini" is not "mini"). */
export function pickSmallModel(models: readonly string[]): string | undefined {
  return models.find((m) => SMALL_MODEL_RE.test(m))
}
/** Fixed fallback when detection yields no models (alias the CLI resolves itself). */
const SMALL_MODEL_FALLBACK: Partial<Record<HarnessId, string>> = { 'claude-code': 'haiku', gemini: 'gemini-2.5-flash' }
/** A routing rule "Kurze Rückmeldung" (name or keyword) explicitly sets model and effort. */
const AUTO_RULE_RE = /rückmeldung|kurzmeldung|auto[- ]?repl|short (reply|update)|status update/i

export function autoReplyModel(projectId: string, harness: HarnessId): { model: string | null; effort: string | null; source: 'rule' | 'detected' | 'fallback' | 'default' } {
  const lowest = HARNESS_EFFORTS[harness][0] ?? null
  const rule = getRepo()
    .listRules(projectId)
    .find((r) => isRuleUsable(r) && r.harness === harness && AUTO_RULE_RE.test([r.label ?? '', ...(r.match.keywords ?? [])].join(' ')))
  // Claude Code with Haiku: no --effort (whether Haiku accepts effort is unverified); a rule with effort still applies
  const implicitEffort = (model: string | null) => (harness === 'claude-code' && model && /haiku/i.test(model) ? null : lowest)
  if (rule && (rule.model || rule.effort)) return { model: rule.model, effort: rule.effort ?? implicitEffort(rule.model), source: 'rule' }
  const detected = pickSmallModel(cachedHarness(harness)?.models ?? [])
  if (detected) return { model: detected, effort: implicitEffort(detected), source: 'detected' }
  const fallback = SMALL_MODEL_FALLBACK[harness]
  if (fallback) return { model: fallback, effort: implicitEffort(fallback), source: 'fallback' }
  return { model: null, effort: lowest, source: 'default' }
}

// ---------------------------------------------------------------------------------------------
// The turn

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

const KIND_TEXT: Record<AutoEventKind, string> = { finished: 'is done', failed: 'has failed', question: 'needs a decision' }

/** The user reads these messages in passing; everything technical is in the thread. */
const PLAIN_WORDS = 'Leave out paths, commands, file, branch and commit names, numbers of tests and intermediate steps; whoever wants details opens the thread.'

/** Role of the auto reply. A function: the language rule depends on the app language at the time of the run. */
export function autoReplyRole(): string {
  return `You are the coordinator of this project in ${PRODUCT_NAME} and report on your own in the project chat because threads are done, have a question or have failed. ${userLanguageRule()}
- Write one, at most two short sentences in total: the result in plain words and, only if there is something, what the user has to do or your suggestion for the next step.
- ${PLAIN_WORDS}
- The thread's title is already shown above your message: do not repeat it and do not write that the thread is done.
- If a thread changed files, the chat already asks the user whether to apply them. Do not ask that again.
- No headings, no lists, no IDs, no questions to yourself, no tools. Do not make up anything that is not in the events.`
}

/** From this many events on, the message is a grouped update instead of a short text. */
export const DIGEST_MIN_EVENTS = 2

/** Role for a grouped update: the model only writes the sentences as JSON, grouping and links come from the app. */
export function digestRole(): string {
  return `You are the coordinator of this project in ${PRODUCT_NAME} and report on several threads at once in the project chat. ${userLanguageRule()}
Answer only with JSON, no code block, no other text:
{"intro": "…", "updates": [{"event": 1, "text": "…"}], "recommendation": "…"}
- intro: one sentence with the most important news across all events. No thread titles, no greeting.
- updates: exactly one entry per event, "event" is its number. text: one short sentence, two only if the user has to do something – what came out of it, why it failed, or which question the user has to answer. Do not repeat the title; it is already in front of the text.
- If a thread changed files, ${PRODUCT_NAME} adds the question whether to apply them itself. Do not ask it.
- recommendation: one sentence on what you suggest to the user next; empty string if the events do not support one.
- ${PLAIN_WORDS}
- Plain text without Markdown and without IDs, no tools. Do not make up anything that is not in the events.`
}

/** Prompt of the turn: only the batched events and a brief project status (no history). */
export function buildAutoReplyPrompt(projectId: string, events: AutoEvent[]): string {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  const digest = events.length >= DIGEST_MIN_EVENTS
  const lines = events.map((e, i) => `${digest ? `${i + 1}.` : '-'} Thread "${plainTitle(e.title)}" ${KIND_TEXT[e.kind]}${e.text.trim() ? `: ${clip(plainInline(stripArtifactLinks(e.text)), 700)}` : ''}`)
  const open = repo
    .listThreads(projectId)
    .filter((t) => ['running', 'queued', 'needs_you'].includes(t.status) && !events.some((e) => e.threadId === t.id))
    .slice(0, 5)
    .map((t) => `"${plainTitle(t.title)}" (${t.status.replace(/_/g, ' ')})`)
  const state = [`Project: ${project?.name ?? projectId}`, open.length ? `Still open: ${open.join(', ')}` : 'Nothing else is running right now.'].join('\n')
  return `<events>\n${lines.join('\n')}\n</events>\n\n<project_state>\n${state}\n</project_state>\n\n${digest ? 'Now write the JSON for the grouped update.' : 'Now write the short update for the project chat.'}`
}

/** Run input: own throwaway session, read-only, without Leitstand tools and without connectors (loop protection). */
export function autoReplyRunInput(projectId: string, cwd: string, harness: HarnessId, prompt: string, systemContext = autoReplyRole()): HarnessRunInput {
  const m = autoReplyModel(projectId, harness)
  return {
    threadId: `coordinator-auto:${projectId}`,
    projectId,
    role: 'coordinator',
    location: { kind: 'local', cwd },
    prompt,
    systemContext,
    skills: [],
    model: m.model,
    effort: m.effort,
    resumeSessionId: null,
    mcp: { url: '', token: '' },
    extraMcp: [],
    account: runAccount(harness, resolveAccount(harness, { projectId, local: true }).accountId)
  }
}

const RUN_TIMEOUT_MS = 120_000

/** Notice that a message about a single thread replaces; null = there is none, 'skip' = leave it at the notice. */
function coverSingle(projectId: string, e: AutoEvent, startedAt: string): string | null | 'skip' {
  if (e.kind === 'question') return null
  const repo = getRepo()
  const messages = repo.recentMessages(projectId, null, 200).reverse()
  const latest = latestThreadNotices(messages)
  const notice = messages.find((m) => latest.has(m.id) && m.meta.threadId === e.threadId)
  if (!notice) return null
  const working = ['running', 'queued'].includes(repo.getThread(e.threadId)?.status ?? '')
  const talked = messages.some((m) => m.role === 'user' && m.createdAt >= startedAt)
  return working || talked || notice.createdAt >= startedAt ? 'skip' : notice.id
}

/** Current step for the grouped update; a raw command says nothing to the user, then only the title stands there. */
const stepWords = (step: string | null): string => (step && !isCommandStep(step) ? plainInline(step) : '')

/**
 * Sorts the threads of a grouped update by their status now, not by the status when the event came in: a thread that is
 * working again is not "done", an answered question is gone. Also lists what else is running or waiting for the user.
 */
export async function buildDigest(projectId: string, events: AutoEvent[], words: DigestWords, startedAt: string): Promise<{ content: string; meta: Record<string, unknown> } | null> {
  const repo = getRepo()
  const messages = repo.recentMessages(projectId, null, 200).reverse()
  // The user wrote in the meantime: they may be answering a notice, so the notices stay and keep asking
  const talked = messages.some((m) => m.role === 'user' && m.createdAt >= startedAt)
  const latest = latestThreadNotices(messages)
  const covers: string[] = []
  const items: Array<DigestItem & { id: string }> = []
  for (const [i, e] of events.entries()) {
    const th = repo.getThread(e.threadId)
    if (!th || th.projectId !== projectId) continue
    const item = { id: th.id, title: plainTitle(th.title), text: words.updates.get(i + 1) ?? firstSentence(plainInline(stripArtifactLinks(e.text))) }
    if (e.kind === 'question') {
      if (relevantNow(projectId, e)) items.push({ ...item, group: 'needs_you' })
      else if (th.status === 'running' || th.status === 'queued') items.push({ ...item, group: 'working', text: stepWords(th.stepText) })
      continue
    }
    const notice = messages.find((m) => latest.has(m.id) && m.meta.threadId === th.id)
    // Started again since the event: its notice belongs to the earlier run and stays where it is
    if (th.status === 'running' || th.status === 'queued') {
      items.push({ ...item, group: 'working', text: stepWords(th.stepText) })
      continue
    }
    const covered = !talked && !!notice && notice.createdAt < startedAt
    if (covered) covers.push(notice.id)
    if (e.kind === 'failed') {
      items.push({ ...item, group: 'needs_you' })
      continue
    }
    const diff = covered ? await threadDiff(th.id).catch(() => undefined) : undefined
    const ask = covered && threadResultState(th.status, diff, notice.createdAt) === 'ask'
    items.push({ ...item, group: ask ? 'needs_you' : 'done', text: ask ? `${item.text} ${tr('Should I apply the changes to the project?')}`.trim() : item.text })
  }
  if (!items.length) return null
  const seen = new Set(events.map((e) => e.threadId))
  const others = repo.listThreads(projectId).filter((x) => !seen.has(x.id))
  const waiting = others.filter((x) => x.status === 'needs_you').slice(0, 5)
  const working = others.filter((x) => x.status === 'running' || x.status === 'queued').slice(0, 5)
  const open = repo.listDecisions(projectId, true)
  const questionOf = (threadId: string) => {
    const d = open.find((x) => x.threadId === threadId)
    return d ? shortQuestion(d) : ''
  }
  for (const x of waiting) items.push({ id: x.id, group: 'needs_you', title: plainTitle(x.title), text: questionOf(x.id) })
  for (const x of working) items.push({ id: x.id, group: 'working', title: plainTitle(x.title), text: stepWords(x.stepText) })
  return { content: composeDigest(words, items), meta: { digest: true, covers, threadIds: items.map((x) => x.id), threadTitles: items.map((x) => x.title) } }
}

/** Runs the turn and writes the answer into the project chat. Failures stay silent (log only). */
export async function runAutoReply(projectId: string, events: AutoEvent[]): Promise<boolean> {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project || project.lockedByDevice) return false
  const { harness } = coordinatorChoiceFor(project)
  const accountId = resolveAccount(harness, { projectId, local: true }).accountId
  if (!harnessPickability(harness, cachedHarnessFor(harness, accountId)).pickable) return false
  if (harnessPolicyBlock(repo, projectId, harness)) return false
  let cwd = project.path
  if (!existsSync(cwd)) {
    cwd = join(getCtx().dataDir, 'coordinator-cwd', projectId.replace(/[^A-Za-z0-9_-]/g, '_'))
    mkdirSync(cwd, { recursive: true })
  }
  const grouped = events.length >= DIGEST_MIN_EVENTS
  const startedAt = nowIso()
  const input = autoReplyRunInput(projectId, cwd, harness, buildAutoReplyPrompt(projectId, events), grouped ? digestRole() : undefined)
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
          markHarnessLimited(harness, e.resetsAt, accountId)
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
  // A thread that has disappeared meanwhile gets no reference
  const threads = events.map((e) => repo.getThread(e.threadId)).filter((t): t is NonNullable<typeof t> => !!t && t.projectId === projectId)
  const words = grouped ? parseDigestWords(text) : null
  const digest = words && (await buildDigest(projectId, events, words, startedAt))
  // Broken JSON is not worth showing; a model that wrote plain sentences instead still gives a usable short message
  if (grouped && !digest && (words || text.includes('{'))) {
    console.warn('[koordinator] Grouped update not usable; keeping the done notices.')
    return false
  }
  // One result, one message: a single update replaces the thread's own notice. If that is not possible (the user wrote in
  // the meantime, the thread is working again), the notice is enough.
  const single = grouped ? null : coverSingle(projectId, events[0], startedAt)
  if (single === 'skip') return false
  const reply = briefResult(text, 400)
  // The covered notices disappear from the chat, their details stay one click away
  const covered = (digest ? (digest.meta.covers as string[]) : single ? [single] : []).flatMap((id) => {
    const notice = repo.getMessage(id)
    const rest = notice && detailsOf(notice)
    return rest ? [grouped ? `**${plainTitle(String(notice.meta.threadTitle ?? ''))}**\n\n${rest}` : rest] : []
  })
  const details = [...(grouped || reply === text ? [] : [text]), ...covered].join('\n\n')
  postMessage({
    projectId,
    role: 'coordinator',
    content: digest ? digest.content : grouped ? clip(text, 1500) : reply,
    meta: { auto: true, harness, ...(details ? { details } : {}), ...(single ? { covers: [single] } : {}), ...(digest ? digest.meta : { threadIds: threads.map((t) => t.id), threadTitles: threads.map((t) => plainTitle(t.title)) }) }
  })
  repo.addEvent('coordinator.auto', { events: events.length, harness, model: input.model, effort: input.effort, costUsd: res?.costUsd, inputTokens: res?.inputTokens, outputTokens: res?.outputTokens }, projectId)
  return true
}

// ---------------------------------------------------------------------------------------------
// Wiring

function relevantNow(projectId: string, e: AutoEvent): boolean {
  const repo = getRepo()
  const t = repo.getThread(e.threadId)
  if (!t || t.projectId !== projectId) return false
  if (e.kind !== 'question') return true
  // Questions only while they are open (the user may already have answered)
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

/** Event from thread.finished into the batch (stopped threads aren't worth a notice: that was intentional). */
export function autoEventFromFinished(e: ThreadFinishedEvent): AutoEvent | null {
  const kind: AutoEventKind | null = e.status === 'review' || e.status === 'done' ? 'finished' : e.status === 'failed' ? 'failed' : e.status === 'needs_you' ? 'question' : null
  if (!kind) return null
  const t = getRepo().getThread(e.threadId)
  return { kind, threadId: e.threadId, title: t?.title ?? 'Thread', text: e.summary ?? '', origin: e.origin ?? threadRunOrigin(e.threadId) }
}

/** Event from a new decision of a thread (decision_request); permission requests don't count. */
export function autoEventFromDecision(d: Decision): AutoEvent | null {
  if (!d.threadId || d.kind !== 'choice') return null
  const t = getRepo().getThread(d.threadId)
  return { kind: 'question', threadId: d.threadId, title: t?.title ?? 'Thread', text: d.question, decisionId: d.id, origin: threadRunOrigin(d.threadId) }
}

/** Threads whose done note a user turn took along. */
export function finishedThreadsOf(taken: CoordinatorNote[]): string[] {
  return [...new Set(taken.filter((n) => n.finished && n.threadId).map((n) => n.threadId!))]
}

/** Once at startup (registerCoordinatorIpc); tests can set their own options and dependencies. */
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
