// Coordinator: one agent per project that talks to you, starts threads, summarizes and maintains memory.
// It runs with any harness via its CLI adapter (like threads) and works exclusively through the tools of the
// local Leitstand MCP server in coordinator scope. It only reads itself; work on the project goes through threads.
//
// Harness switch: the project chat stays. If there already was a session with the new harness, it is resumed
// (with a summary of what has happened since); otherwise a new session starts with the history as handover.
import { isThreadNote, wholeText } from '@shared/thread-result'
import { connectorAccountsNote } from '@shared/connector-accounts'
import { neutralizeForeign } from '../sync/authorship'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { HarnessId, Message, Project } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import type { CoordinatorChoice } from '@shared/api/coordinator'
import { HARNESS_EFFORTS } from '@shared/api/phase2'
import { harnessPickability } from '@shared/harness-pick'
import { emitUi, internal } from '../bus'
import { getCtx, getRepo } from '../context'
import { newId, nowIso } from '../db/db'
import { AUTH_ERROR_RE, accountLabel, extraAccounts, lastRunAccount, noteThreadRun, resolveAccount, runAccount } from '../harness/accounts'
import { cachedHarness, cachedHarnessFor, getAdapter } from '../harness/registry'
import type { HarnessEvent, HarnessRun, HarnessRunInput } from '../harness/types'
import { connectorProxyUrl, getMcpEndpoint } from '../mcp/endpoint'
import { coordinatorConnectors, setCoordinatorHarnessResolver } from '../hub/connectors'
import { activeSkills, setSkillsCoordinatorHarnessResolver, skillsContextNote } from '../hub/skills'
import { buildCatchUpNote } from '../routing/handover'
import { markHarnessLimited } from '../routing/availability'
import { buildProjectContext } from '../services/memory'
import { assertProjectUnlocked } from '../services/locks'
import { forgetRun, leftoverGone, noteRun, noteRunProcess, noteSpawn, readLocal, writeLocal } from '../threads/run-record'
import { harnessPolicyBlock } from '../sync/harness-policy'
import { postMessage, pushCoordinatorNote, takeCoordinatorNotes } from './chat'
import { clearThreadWorking, settleRoutedReactions, takeReactionHints } from '../messages/reactions'
import { buildCoordinatorSystemContext } from './prompt'
import { beginTurnOrigin, clearQueuedOrigins, endTurnOrigin, queueTurnOrigin, turnOriginIds, type VIA_BUDDY } from './turn-origin'
import { coordinatorToolsSignature } from './tools'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

export { coordinatorRole } from './prompt'

/** Coordinator sessions per harness (for display and tests). */
export function coordinatorSessions(projectId: string): SessionMap {
  return loadSessions(projectId)
}

// ---------------------------------------------------------------------------------------------
// Settings: harness, model, effort – per project, otherwise global default

export type { CoordinatorChoice }

const DEFAULT_KEY = 'coordinator.default'
const FALLBACK_CHOICE: CoordinatorChoice = { harness: 'claude-code', model: null, effort: null }
const sessionsKey = (projectId: string) => `coordinator.sessions.${projectId}`
const lastHarnessKey = (projectId: string) => `coordinator.lastHarness.${projectId}`

function validEffort(h: HarnessId, e: string | null | undefined): string | null {
  return e && HARNESS_EFFORTS[h].includes(e) ? e : null
}

function assertChoice(c: CoordinatorChoice): CoordinatorChoice {
  if (!HARNESS_IDS.includes(c.harness)) throw new Error(t('Unknown harness: {harness}', { harness: c.harness }))
  // Only what really doesn't work is blocked (not installed or not signed in according to the last detection)
  const pick = harnessPickability(c.harness, cachedHarness(c.harness))
  if (!pick.pickable) throw new Error(`${pick.reason}. ${pick.hint ?? ''}`.trim())
  const effort = c.effort?.trim() || null
  if (effort && !validEffort(c.harness, effort))
    throw new Error(t('Effort “{effort}” is not available for {harness} (possible: {options})', { effort, harness: HARNESS_LABELS[c.harness], options: HARNESS_EFFORTS[c.harness].join(', ') || t('none', undefined, 'effort') }))
  return { harness: c.harness, model: c.model?.trim() || null, effort }
}

/** Global default for projects without their own choice. */
export function getCoordinatorDefault(): CoordinatorChoice {
  const raw = getRepo().getSetting<Partial<CoordinatorChoice> | null>(DEFAULT_KEY, null)
  if (!raw?.harness || !HARNESS_IDS.includes(raw.harness)) return { ...FALLBACK_CHOICE }
  return { harness: raw.harness, model: raw.model ?? null, effort: validEffort(raw.harness, raw.effort) }
}

export function setCoordinatorDefault(choice: CoordinatorChoice): CoordinatorChoice {
  const c = assertChoice(choice)
  getRepo().setSetting(DEFAULT_KEY, c)
  getRepo().addEvent('coordinator.default', { ...c })
  emitUi({ type: 'projects.changed' })
  return c
}

/** Effective choice of a project: its own harness (with its own model/effort) or the global default. */
export function coordinatorChoiceFor(project: Pick<Project, 'coordinatorHarness' | 'coordinatorModel' | 'coordinatorEffort'>): CoordinatorChoice & { inherited: boolean } {
  if (project.coordinatorHarness && HARNESS_IDS.includes(project.coordinatorHarness))
    return { harness: project.coordinatorHarness, model: project.coordinatorModel, effort: validEffort(project.coordinatorHarness, project.coordinatorEffort), inherited: false }
  return { ...getCoordinatorDefault(), inherited: true }
}

/**
 * Configure a project's coordinator. harness null = follow the global default again.
 * A harness switch appears as a status line in the chat; the history stays and goes along as handover with the next turn.
 */
export function setProjectCoordinator(projectId: string, choice: { harness: HarnessId | null; model?: string | null; effort?: string | null }): Project {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  const before = coordinatorChoiceFor(project)
  let patch: Partial<Project>
  if (choice.harness === null) patch = { coordinatorHarness: null, coordinatorModel: null, coordinatorEffort: null }
  else {
    const c = assertChoice({ harness: choice.harness, model: choice.model ?? null, effort: choice.effort ?? null })
    patch = { coordinatorHarness: c.harness, coordinatorModel: c.model, coordinatorEffort: c.effort }
  }
  const updated = repo.updateProject(projectId, patch)
  const after = coordinatorChoiceFor(updated)
  repo.addEvent('coordinator.choice', { harness: after.harness, model: after.model, effort: after.effort, inherited: after.inherited }, projectId)
  // Different model/harness: a prewarmed process no longer fits – end it right away instead of holding a slot
  if (after.harness !== before.harness || after.model !== before.model || after.effort !== before.effort)
    void Promise.all(HARNESS_IDS.map((id) => getAdapter(id).discardWarm?.(`coordinator:${projectId}`))).catch(() => undefined)
  // Status line only if there is already a history that gets handed over
  if (after.harness !== before.harness && repo.listMessages(projectId, null, 1).length) {
    const known = loadSessions(projectId)[after.harness]
    postMessage({
      projectId,
      role: 'system',
      kind: 'status',
      content: known
        ? t('Coordinator switches from {from} to {to}. The earlier session continues with a summary of what happened in between.', { from: HARNESS_LABELS[before.harness], to: HARNESS_LABELS[after.harness] })
        : t('Coordinator switches from {from} to {to}. The history of this chat is handed over with the next turn.', { from: HARNESS_LABELS[before.harness], to: HARNESS_LABELS[after.harness] }),
      meta: { coordinatorSwitch: true, from: before.harness, to: after.harness }
    })
  }
  emitUi({ type: 'project.updated', projectId })
  emitUi({ type: 'projects.changed' })
  return updated
}

// ---------------------------------------------------------------------------------------------
// Sessions per harness

type SessionMap = Partial<Record<HarnessId, { sessionId: string; updatedAt: string }>>

function loadSessions(projectId: string): SessionMap {
  const repo = getRepo()
  const map = { ...repo.getSetting<SessionMap>(sessionsKey(projectId), {}) }
  // Legacy: previously only one Claude session per project
  // The project field moves along on device switch and wins (the settings stay on the device)
  const legacy = repo.getProject(projectId)?.coordinatorSessionId
  if (legacy && map['claude-code']?.sessionId !== legacy) map['claude-code'] = { sessionId: legacy, updatedAt: map['claude-code']?.updatedAt ?? repo.getProject(projectId)!.updatedAt }
  return map
}

function saveSession(projectId: string, harness: HarnessId, sessionId: string): void {
  const repo = getRepo()
  const map = loadSessions(projectId)
  map[harness] = { sessionId, updatedAt: nowIso() }
  repo.setSetting(toolsSigKey(projectId, harness), coordinatorToolsSignature())
  repo.setSetting(sessionsKey(projectId), map)
  // Project field only for Claude Code: the device switch takes its transcript along (handoff/bundle.ts)
  if (harness === 'claude-code' && repo.getProject(projectId)?.coordinatorSessionId !== sessionId) {
    repo.updateProject(projectId, { coordinatorSessionId: sessionId })
    emitUi({ type: 'project.updated', projectId })
  }
}

function dropSession(projectId: string, harness: HarnessId): void {
  const repo = getRepo()
  const map = loadSessions(projectId)
  delete map[harness]
  repo.setSetting(sessionsKey(projectId), map)
  if (harness === 'claude-code') repo.updateProject(projectId, { coordinatorSessionId: null })
}

// ---------------------------------------------------------------------------------------------
// History as handover

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Summary of the project chat for a new session (different harness or lost session). */
export function buildCoordinatorHistory(messages: Message[], maxChars = 9000): string {
  const lines: string[] = []
  for (const m of messages) {
    if (m.kind === 'result_files' && Array.isArray(m.meta.files)) {
      const names = (m.meta.files as { path?: unknown }[]).map((f) => String(f.path ?? '').split('/').pop()).filter(Boolean)
      lines.push(`(files attached${m.meta.threadTitle ? ` by thread "${String(m.meta.threadTitle)}"` : ''}) ${clip([names.join(', '), m.content.trim()].filter(Boolean).join(' – '), 300)}`)
      continue
    }
    if (!m.content.trim()) continue
    if (m.kind === 'text') {
      const who = m.meta.runa ? 'Runa (second opinion, not the user)' : m.role === 'user' ? 'User' : m.role === 'coordinator' ? 'Coordinator' : m.role === 'thread' ? 'Thread' : PRODUCT_NAME
      lines.push(`${who}: ${clip(m.content.trim(), 900)}`)
    } else if (m.kind === 'thread_card') lines.push(`(thread started) ${clip(m.content, 200)}${m.meta.threadId ? ` [${String(m.meta.threadId)}]` : ''}`)
    else if (m.kind === 'decision_card') lines.push(`(decision) ${clip(m.content, 300)}`)
    else if (m.kind === 'routing_card') lines.push(`(routing) ${clip(m.content, 200)}`)
    else if (m.kind === 'error') lines.push(`(error) ${clip(m.content, 300)}`)
  }
  let text = lines.join('\n')
  if (text.length > maxChars) text = '[… older entries cut]\n' + text.slice(text.length - maxChars)
  return text
}

// ---------------------------------------------------------------------------------------------
// Run

interface ProjectRun {
  busy: boolean
  run: HarnessRun | null
  queue: string[]
  /** User messages the running turn answers. */
  answering: string[]
  /** Messages from Runa (src/main/runa): each gets a turn of its own, without the origin of a user message. */
  fromRuna: { text: string; done: () => void }[]
  /** Hash of the last sent context (only resend when changed) – applies to the running session. */
  contextHash: string | null
  /** Harness that contextHash applies to. */
  contextHarness: HarnessId | null
  stopped: boolean
  /** The next turn repeats one that was cut off from outside. */
  interrupted?: boolean
}

export const coordinatorRetry = { pauseMs: 1000 }

const runs = new Map<string, ProjectRun>()
const getRun = (projectId: string): ProjectRun => {
  let r = runs.get(projectId)
  if (!r) {
    r = { busy: false, run: null, queue: [], answering: [], fromRuna: [], contextHash: null, contextHarness: null, stopped: false }
    runs.set(projectId, r)
  }
  return r
}

export function isCoordinatorBusy(projectId: string): boolean {
  return runs.get(projectId)?.busy ?? false
}

/** For tests: waits until the project's coordinator is done. */
export async function waitForCoordinatorIdle(projectId: string, timeoutMs = 20_000): Promise<void> {
  const t0 = Date.now()
  while (isCoordinatorBusy(projectId) && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 10))
}

function setBusy(projectId: string, busy: boolean): void {
  getRun(projectId).busy = busy
  emitUi({ type: 'coordinator.busy', projectId, busy })
}

// Unanswered user messages survive the end of the app: the next start answers them (resumeCoordinatorTurns).
const openTurnKey = (projectId: string) => `coordinator.openTurn.${projectId}`
interface OpenTurn {
  texts: string[]
  /** Message IDs of the texts (origin of the turn). */
  ids: string[]
  /** How many starts have already tried to answer (loop protection). */
  tries: number
}
/** Continued by itself this often, then the user has to write again. */
const OPEN_TURN_TRIES = 2

function saveOpenTurn(projectId: string): void {
  const run = getRun(projectId)
  const texts = [...run.answering, ...run.queue]
  if (!texts.length) return getRepo().deleteSetting(openTurnKey(projectId))
  const tries = readLocal<OpenTurn | null>(openTurnKey(projectId), null)?.tries ?? 0
  writeLocal(openTurnKey(projectId), { texts, ids: turnOriginIds(projectId), tries } satisfies OpenTurn)
}

/** On start: answer what the coordinator had not answered yet when the app ended (crash or quit). */
export function resumeCoordinatorTurns(): number {
  const repo = getRepo()
  let n = 0
  for (const p of repo.listProjects()) {
    const open = readLocal<OpenTurn | null>(openTurnKey(p.id), null)
    const run = getRun(p.id)
    // Written again meanwhile: that turn has the history anyway
    if (!open?.texts?.length || run.busy) continue
    if (p.lockedByDevice || open.tries >= OPEN_TURN_TRIES) {
      repo.deleteSetting(openTurnKey(p.id))
      postMessage({ projectId: p.id, role: 'system', kind: 'status', content: t('The coordinator was interrupted before it could reply. Write again to continue.') })
      continue
    }
    writeLocal(openTurnKey(p.id), { ...open, tries: open.tries + 1 })
    for (const id of open.ids) queueTurnOrigin(p.id, id)
    run.queue.push(...open.texts)
    run.interrupted = true
    postMessage({ projectId: p.id, role: 'system', kind: 'status', content: t('The coordinator was interrupted and continues by itself.') })
    void drain(p.id)
    n++
  }
  return n
}

/** Note for a turn that starts a second time: its first attempt may already have done something. */
const INTERRUPTED_NOTE =
  'Your previous turn on the following message was cut off from outside. Part of it may already be done: check with thread_list before you start or message a thread, and do not do anything twice.'

/** User message in the project chat. Starts the coordinator (or queues if it is currently working). */
export function sendChat(projectId: string, text: string, via?: typeof VIA_BUDDY): void {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  assertProjectUnlocked(projectId)
  const body = text.trim()
  if (!body) return
  const m = postMessage({ projectId, role: 'user', content: body, ...(via ? { meta: { via } } : {}) })
  queueTurnOrigin(projectId, m.id)
  const run = getRun(projectId)
  run.queue.push(body)
  saveOpenTurn(projectId)
  if (!run.busy) void drain(projectId)
}

/**
 * Message from Runa to the coordinator: a turn that no user message triggered. The tools that need the user's word
 * (thread_merge, thread_discard) therefore refuse. Resolves when the turn is over.
 */
export function sendFromRuna(projectId: string, text: string): Promise<void> {
  assertProjectUnlocked(projectId)
  const run = getRun(projectId)
  return new Promise((done) => {
    run.fromRuna.push({ text, done })
    if (!run.busy) void drain(projectId)
  })
}

/** Aborts the running turn and discards waiting messages. */
export function stopChat(projectId: string): void {
  const run = runs.get(projectId)
  if (!run) return
  run.queue = []
  run.fromRuna.splice(0).forEach((x) => x.done())
  clearQueuedOrigins(projectId)
  run.answering = []
  saveOpenTurn(projectId)
  // busy without a process: between an interruption and the second attempt
  if (run.busy) run.stopped = true
  if (run.run) void run.run.stop().catch(() => undefined)
}

async function drain(projectId: string): Promise<void> {
  const run = getRun(projectId)
  if (run.busy) return
  setBusy(projectId, true)
  try {
    while (run.queue.length || run.fromRuna.length) {
      // The user goes first; Runa's messages never share a turn with theirs
      const fromRuna = run.queue.length ? undefined : run.fromRuna.shift()
      const texts = fromRuna ? [fromRuna.text] : run.queue.splice(0)
      // Origin of the turn: thread_start/thread_message record on this user message where it went
      if (!fromRuna) {
        beginTurnOrigin(projectId)
        run.answering = texts
      }
      try {
        await runTurn(projectId, texts)
      } catch (err) {
        console.error('[koordinator] Turn failed:', err)
        postMessage({ projectId, role: 'system', kind: 'error', content: t('The coordinator could not reply: {error}', { error: (err as Error).message }) })
      } finally {
        endTurnOrigin(projectId)
        fromRuna?.done()
        run.answering = []
        saveOpenTurn(projectId)
      }
    }
  } finally {
    setBusy(projectId, false)
  }
  // Next turn starts without waiting (prewarm errors don't matter: the turn then starts normally)
  try {
    prewarmChat(projectId)
  } catch (err) {
    console.warn('[koordinator] Prewarming failed:', (err as Error).message)
  }
}

/** Builds the prompt of a turn: notes, context (if changed), user messages. */
export function buildTurnPrompt(projectId: string, texts: string[], run: Pick<ProjectRun, 'contextHash'>): { prompt: string; contextHash: string | null } {
  const parts: string[] = []
  const notes = [...takeCoordinatorNotes(projectId), ...takeReactionHints(projectId, null)]
  if (notes.length) parts.push(`<notes>\n${notes.map((n) => `- ${n}`).join('\n')}\n</notes>`)
  const ctx = buildProjectContext(projectId)
  const hash = createHash('sha1').update(ctx).digest('hex')
  if (hash !== run.contextHash) parts.push(`<context>\n${ctx}\n</context>`)
  parts.push(texts.join('\n\n'))
  return { prompt: parts.join('\n\n'), contextHash: hash }
}

interface TurnPlan {
  resumeSessionId: string | null
  /** Prepended summary (return to an earlier session after a switch). */
  catchUp: string | null
  /** History as handover (new session). */
  history: string | null
}

const toolsSigKey = (projectId: string, harness: HarnessId) => `coordinator.toolsSig.${projectId}.${harness}`

/**
 * Project chat as the coordinator gets it: what threads wrote to it in full (the user only sees the short version).
 * Expanded before the marking of foreign messages, so that details of other people are marked and cleaned as well.
 */
export const coordinatorView = (messages: Message[], me?: string | null): Message[] => neutralizeForeign(messages.map((m) => (isThreadNote(m) ? { ...m, content: wholeText(m) } : m)), me)

/** How does the turn start with this harness: resume the session (possibly with summary) or fresh with handover? */
function planTurn(projectId: string, harness: HarnessId, pending: string[]): TurnPlan {
  const repo = getRepo()
  const sessions = loadSessions(projectId)
  const last = repo.getSetting<HarnessId | null>(lastHarnessKey(projectId), null)
  // The messages just sent are the task itself, not part of the history (remove the most recent matching ones)
  const history = coordinatorView(repo.listMessages(projectId, null, 100_000))
  const open = [...pending]
  for (let i = history.length - 1; i >= 0 && open.length; i--) {
    const m = history[i]
    const k = m.role === 'user' ? open.lastIndexOf(m.content) : -1
    if (k >= 0) {
      open.splice(k, 1)
      history.splice(i, 1)
    }
  }
  // Tools changed since this session (Leitstand update): the session still knows the old schemas from its history and
  // relies on them ("the tool has no parameter harness") – then start over, with the history as handover
  const prev = repo.getSetting<string | null>(toolsSigKey(projectId, harness), null) === coordinatorToolsSignature() ? sessions[harness] : undefined
  if (prev) {
    // Everything this session hasn't seen yet: turns of another harness or on another device
    const since = history.filter((m) => m.createdAt > prev.updatedAt)
    if (since.length) return { resumeSessionId: prev.sessionId, catchUp: buildCatchUpNote(last && last !== harness ? last : harness, since, 12).replace('in this thread', 'in the project chat') || null, history: null }
    return { resumeSessionId: prev.sessionId, catchUp: null, history: null }
  }
  const text = buildCoordinatorHistory(history)
  return { resumeSessionId: null, catchUp: null, history: text || null }
}

/** Project folder missing (e.g. SSH project): empty own folder instead of home – keys and ~/.claude settings would be there. */
function emptyCoordinatorDir(projectId: string): string {
  const dir = join(getCtx().dataDir, 'coordinator-cwd', projectId.replace(/[^A-Za-z0-9_-]/g, '_'))
  mkdirSync(dir, { recursive: true })
  return dir
}

/** The coordinator follows the project's fixed account, otherwise the default. */
export const coordinatorAccount = (projectId: string, harness: HarnessId): string => resolveAccount(harness, { projectId, local: true }).accountId

/** Run input of a coordinator turn; turn and prewarm build it the same way so the prewarmed process fits. */
function coordinatorRunInput(project: Project, choice: CoordinatorChoice, accountId: string, plan: TurnPlan, mcp: { url: string; token: string }, prompt: string): HarnessRunInput {
  // Skills are instructions (not tools): the coordinator gets them like threads, deselectable in the plus menu
  const skills = activeSkills({ kind: 'coordinator', projectId: project.id }, choice.harness)
  // Only web connectors explicitly switched on in the plus menu, via the proxy and read-only there
  const extraMcp = mcp.url ? coordinatorConnectors(project.id, choice.harness, (id) => ({ url: connectorProxyUrl(mcp.url, id), token: mcp.token })) : []
  const ctx = [buildCoordinatorSystemContext(choice.harness, plan.history), connectorAccountsNote(extraMcp)].filter(Boolean).join('\n\n')
  return {
    threadId: `coordinator:${project.id}`,
    projectId: project.id,
    role: 'coordinator',
    // The coordinator always runs on this Mac (read-only); threads go to the project's work location
    location: { kind: 'local', cwd: existsSync(project.path) ? project.path : emptyCoordinatorDir(project.id) },
    prompt,
    systemContext: choice.harness === 'claude-code' || !skills.length ? ctx : `${ctx}\n\n${skillsContextNote(skills)}`,
    skills,
    model: choice.model,
    effort: choice.effort,
    resumeSessionId: plan.resumeSessionId,
    mcp,
    extraMcp,
    account: runAccount(choice.harness, accountId)
  }
}

/**
 * Starts the coordinator process for the next turn in advance (only harnesses with prewarm, e.g. Claude Code):
 * on focus of the input field and after each turn. If something no longer fits on send (harness, model, session),
 * the turn starts fresh as before.
 */
export function prewarmChat(projectId: string): void {
  const project = getRepo().getProject(projectId)
  const run = runs.get(projectId)
  // Locked (runs on another device): no turn possible, so no prewarm either
  if (!project || project.lockedByDevice || run?.busy || run?.queue.length || run?.fromRuna.length) return
  const choice = coordinatorChoiceFor(project)
  const adapter = getAdapter(choice.harness)
  const accountId = coordinatorAccount(projectId, choice.harness)
  if (!adapter.prewarm || !harnessPickability(choice.harness, cachedHarnessFor(choice.harness, accountId)).pickable) return
  if (harnessPolicyBlock(getRepo(), projectId, choice.harness)) return
  let mcp: { url: string; token: string }
  try {
    mcp = getMcpEndpoint({ projectId, role: 'coordinator' })
  } catch {
    return
  }
  adapter.prewarm(coordinatorRunInput(project, choice, accountId, planTurn(projectId, choice.harness, []), mcp, ''))
}

async function runTurn(projectId: string, texts: string[]): Promise<void> {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  if (!project) return
  const run = getRun(projectId)
  run.stopped = false
  const repeats = !!run.interrupted
  run.interrupted = false
  const choice = coordinatorChoiceFor(project)
  const harness = choice.harness
  // Kept for the whole turn, also when it is tried again: a switch during the reply applies from the next message on
  const accountId = coordinatorAccount(projectId, harness)

  // Only what really doesn't work holds up the turn: not installed or not signed in
  const pick = harnessPickability(harness, cachedHarnessFor(harness, accountId))
  if (!pick.pickable) {
    postMessage({ projectId, role: 'system', kind: 'error', content: t('The coordinator cannot reply: {reason}. {hint}', { reason: pick.reason, hint: pick.hint ?? '' }).trim(), meta: { harness } })
    return
  }
  // Organization policy "Erlaubte Harnesses"
  const policyBlock = harnessPolicyBlock(repo, projectId, harness)
  if (policyBlock) {
    postMessage({ projectId, role: 'system', kind: 'error', content: t('The coordinator cannot reply: {harness} is blocked. {policy}. Please choose an allowed harness for this project.', { harness: HARNESS_LABELS[harness], policy: policyBlock }), meta: { harness } })
    return
  }

  let mcp: { url: string; token: string }
  try {
    mcp = getMcpEndpoint({ projectId, role: 'coordinator' })
  } catch {
    postMessage({ projectId, role: 'system', kind: 'error', content: t('The {product} tools (MCP) are currently unreachable – without them the coordinator cannot start threads. Please try again in a moment.', { product: PRODUCT_NAME }) })
    return
  }

  // Context hash only applies within the same harness session
  if (run.contextHarness !== harness) {
    run.contextHash = null
    run.contextHarness = harness
  }

  const attempt = async (plan: TurnPlan, again = repeats): Promise<{ ok: boolean; error?: string; sessionLost?: boolean; killed?: boolean }> => {
    // Never by itself next to the old process of a crashed app
    const leftover = leftoverGone(`coordinator:${projectId}`)
    const gone = leftover ? await leftover : true
    if (run.stopped) return { ok: true }
    if (!gone && again) return { ok: false, killed: true }
    if (!plan.resumeSessionId) run.contextHash = null
    const { prompt, contextHash } = buildTurnPrompt(projectId, texts, run)
    const fullPrompt = [plan.catchUp, again ? INTERRUPTED_NOTE : '', prompt].filter(Boolean).join('\n\n')
    const adapter = getAdapter(harness)
    noteRun(`coordinator:${projectId}`)
    noteSpawn(`coordinator:${projectId}`)
    const handle = adapter.start(coordinatorRunInput(project, choice, accountId, plan, mcp, fullPrompt))
    run.run = handle
    noteRunProcess(`coordinator:${projectId}`, () => (run.run === handle ? handle.pid : undefined))

    let streamId: string | null = null
    let streamBuf = ''
    let lastPosted = ''
    let retryNoted = false
    let limitNoted = false
    let result: { text: string; isError: boolean; costUsd?: number; inputTokens?: number; outputTokens?: number } | null = null
    const errors: string[] = []
    let exitCode: number | null = null
    let killed = false
    const flush = (finalText?: string, stopped = false) => {
      const content = (finalText ?? streamBuf).trim() ? (finalText ?? streamBuf) : ''
      if (content) {
        postMessage({ projectId, role: 'coordinator', content, meta: { harness, ...(streamId ? { streamId } : {}), ...(stopped ? { stopped: true } : {}) } })
        lastPosted = content
      }
      streamId = null
      streamBuf = ''
    }
    const onEvent = (e: HarnessEvent) => {
      switch (e.type) {
        case 'session':
          if (e.sessionId) saveSession(projectId, harness, e.sessionId)
          break
        case 'text':
          if (e.partial) {
            if (!streamId) streamId = newId('stm')
            streamBuf += e.text
            emitUi({ type: 'message.delta', projectId, threadId: null, messageId: streamId, text: e.text })
          } else flush(e.text)
          break
        case 'tool_use':
          // Tool calls show through their effects (thread card, routing card, decision); finish the text before them
          if (streamBuf.trim()) flush()
          break
        case 'retry':
          if (!retryNoted) {
            retryNoted = true
            postMessage({
              projectId,
              role: 'system',
              kind: 'status',
              content: e.maxRetries
                ? t('The coordinator cannot reach the API right now and is retrying (up to {count}×). Check your network, VPN or proxy – Stop cancels.', { count: e.maxRetries })
                : t('The coordinator cannot reach the API right now and is retrying. Check your network, VPN or proxy – Stop cancels.'),
              meta: { retry: true }
            })
          }
          break
        case 'limit':
          if (!limitNoted) {
            limitNoted = true
            try {
              markHarnessLimited(harness, e.resetsAt, accountId)
            } catch {
              /* Routing optional */
            }
            postMessage({
              projectId,
              role: 'system',
              kind: 'error',
              content: extraAccounts(harness).length
                ? t('{harness} has hit the limit of the account “{account}”: {message}. Choose another account or harness below – the history comes along.', { harness: HARNESS_LABELS[harness], account: accountLabel(harness, accountId), message: e.message })
                : t('{harness} has hit its limit: {message}. Choose another harness for the coordinator below – the history comes along.', { harness: HARNESS_LABELS[harness], message: e.message }),
              meta: { limit: true, harness, resetsAt: e.resetsAt ?? null }
            })
          }
          break
        case 'error':
          errors.push(e.message)
          break
        case 'result':
          result = { text: e.text, isError: !!e.isError, costUsd: e.costUsd, inputTokens: e.inputTokens, outputTokens: e.outputTokens }
          break
        case 'exit':
          exitCode = e.code
          killed = !!e.killed
          break
        default:
          break
      }
    }
    try {
      for await (const e of handle.events) {
        try {
          onEvent(e)
        } catch (err) {
          console.error('[koordinator] Event not handled:', e.type, err)
        }
      }
    } finally {
      run.run = null
      forgetRun(`coordinator:${projectId}`)
    }
    if (run.stopped) {
      flush(undefined, true)
      return { ok: true }
    }
    const res = result as { text: string; isError: boolean; costUsd?: number; inputTokens?: number; outputTokens?: number } | null
    if (res && !res.isError && res.text.trim() && res.text.trim() !== lastPosted.trim() && !streamBuf.trim()) flush(res.text)
    else flush()
    if (killed && !res && !limitNoted) return { ok: false, killed }
    const failed = res ? res.isError : exitCode !== 0 || errors.length > 0
    if (failed) {
      if (limitNoted) return { ok: true } // Limit has already been reported
      const error = [res?.isError ? res.text : '', ...errors].filter((x) => x?.trim()).join('; ') || t('{harness} exited with code {code}', { harness: HARNESS_LABELS[harness], code: exitCode })
      return { ok: false, error, sessionLost: !!plan.resumeSessionId && (/session|resume|conversation|thread .*not found|no rollout/i.test(error) || (accountChanged && !AUTH_ERROR_RE.test(error))) }
    }
    run.contextHash = contextHash
    repo.addEvent('coordinator.turn', { messages: texts.length, harness, model: choice.model, costUsd: res?.costUsd, inputTokens: res?.inputTokens, outputTokens: res?.outputTokens }, projectId)
    return { ok: true }
  }

  const accountChanged = lastRunAccount(`coordinator:${projectId}`, harness) !== accountId
  let plan = planTurn(projectId, harness, texts.map((x) => x.trim()))
  let res = await attempt(plan)
  // Session can no longer be resumed (e.g. after device switch) → start fresh once, with the history as handover
  if (!res.ok && res.sessionLost && !run.stopped) {
    dropSession(projectId, harness)
    plan = planTurn(projectId, harness, texts.map((x) => x.trim()))
    res = await attempt(plan)
  }
  // Ended from outside (not by the app): once more right away, the user is waiting for the reply
  if (res.killed && !run.stopped) {
    await new Promise((r) => setTimeout(r, coordinatorRetry.pauseMs))
    if (!run.stopped) res = await attempt(planTurn(projectId, harness, texts.map((x) => x.trim())), true)
  }
  repo.setSetting(lastHarnessKey(projectId), harness)
  noteThreadRun(`coordinator:${projectId}`, harness, accountId)
  // Session state: it has seen everything up to here (otherwise its own answer would come as an addendum next turn)
  const seen = loadSessions(projectId)[harness]
  if (seen) saveSession(projectId, harness, seen.sessionId)
  if (run.stopped) {
    postMessage({ projectId, role: 'system', kind: 'status', content: t('Stopped.') })
    return
  }
  if (res.killed) {
    postMessage({ projectId, role: 'system', kind: 'status', content: t('The coordinator was interrupted before it could reply. Write again to continue.') })
    return
  }
  if (!res.ok) {
    console.error('[koordinator] Turn failed:', res.error)
    postMessage({ projectId, role: 'system', kind: 'error', content: t('The coordinator ({harness}) could not reply: {error}', { harness: HARNESS_LABELS[harness], error: res.error ?? t('unknown error') }), meta: { harness } })
  }
}

// ---------- Internal events ----------
export interface ThreadFinishedEvent {
  projectId: string
  threadId: string
  status: string
  /** Summary of the result (last answer of the harness), optional. */
  summary?: string
  /** Who started the run (threads/manager threadRunOrigin); missing = unknown. */
  origin?: 'user' | 'coordinator'
}

let initialized = false
/** Subscribes to internal events (see docs/ARCHITECTURE.md, "Interne Events"). */
export function initCoordinator(): void {
  const harnessOf = (projectId: string) => {
    const p = getRepo().getProject(projectId)
    return p ? coordinatorChoiceFor(p).harness : null
  }
  setCoordinatorHarnessResolver(harnessOf)
  setSkillsCoordinatorHarnessResolver(harnessOf)
  if (initialized) return
  initialized = true
  internal.on('thread.finished', (e: ThreadFinishedEvent) => {
    try {
      const t = getRepo().getThread(e.threadId)
      const title = t?.title ?? e.threadId
      const summary = e.summary?.trim() ? `: ${e.summary.trim().slice(0, 4000)}` : ''
      // threadId + finished: if a user turn takes this note along, the own reply about this thread is dropped
      pushCoordinatorNote(e.projectId, `Thread "${title}" (${e.threadId}) has ended, status ${e.status}${e.status === 'review' ? ' (if it changed files, the chat asks the user whether to apply them)' : ''}${summary}`, { threadId: e.threadId, finished: true })
    } catch (err) {
      console.warn('[koordinator] thread.finished not handled:', err)
    }
    try {
      settleRoutedReactions(e.projectId, e.threadId, e.status)
      clearThreadWorking(e.projectId, e.threadId)
    } catch (err) {
      console.warn('[koordinator] Status reaction not updated:', err)
    }
  })
}
