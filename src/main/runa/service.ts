// Runa: second opinion in the project chat, mandates with rounds, heartbeat, conversation across all projects.
// The model only answers (run.ts); every consequence is decided here. Limits that keep her from running away:
// rounds per mandate, runs per day, quiet hours, one run per project at a time, and she can never approve anything
// (her turns with the coordinator have no user origin, see sendFromRuna).
import { INBOX_PROJECT_ID, type HarnessId, type Message, type Project } from '@shared/types'
import { runaMeta, type RunaBrief, type RunaMandate, type RunaMandateInput, type RunaMessageMeta, type RunaOverview, type RunaSettings } from '@shared/api/runa'
import { t } from '@shared/i18n'
import { shortQuestion } from '@shared/decision-card'
import { emitUi, internal } from '../bus'
import { getRepo } from '../context'
import { postMessage } from '../coordinator/chat'
import { coordinatorChoiceFor, isCoordinatorBusy, sendFromRuna, type ThreadFinishedEvent } from '../coordinator/coordinator'
import { assertProjectUnlocked } from '../services/locks'
import { emitRunaAttention } from './events'
import { readGoal, writeGoal } from './goal'
import { fingerprint, lookMaterial, threadsRunning, workThread } from './material'
import { buildCoordinatorMessage, buildLookPrompt, chatText, languageBlock, parseOverviewAnswer, parseRunaAnswer, runaOverviewRole, runaRole, type RunaAnswer } from './prompt'
import { OVERVIEW, reviewerHarnesses, runRuna, RunaStopped, stopRun } from './run'
import { dayStart, nextBeat, withinHours } from './schedule'
import { addLog, getMandate, getRunaSettings, listLog, listMandates, ownRunsSince, patchMandate, removeMandate, runaChanged, saveMandate, saveRunaSettings, storedFingerprint } from './store'

/** After a finished thread: first the coordinator's own report (window 25 s), then Runa. */
const TIMING = { afterThreadMs: 40_000, retryMs: 15_000, afterReplyMs: 3000, firstBeatMs: 60_000 }
export type RunaTiming = typeof TIMING
let timing: RunaTiming = TIMING

interface Job {
  reason: string
  threadId: string | null
  /** Question of the user; null with called = "what do you think?" */
  question: string | null
  /** Called by the user, not on her own. */
  called: boolean
}

const queues = new Map<string, Job[]>()
const busy = new Set<string>()
const timers = new Map<string, NodeJS.Timeout>()
let beatAt: Date | null = null

function projectOf(projectId: string): Project {
  const p = getRepo().getProject(projectId)
  if (!p || p.id === INBOX_PROJECT_ID) throw new Error(t('Project not found'))
  return p
}

function setBusy(key: string, on: boolean): void {
  if (on) busy.add(key)
  else busy.delete(key)
  runaChanged(key === OVERVIEW ? null : key)
}

// ---------------------------------------------------------------------------------------------
// Looking at a project

function enqueue(projectId: string, job: Job): void {
  const list = queues.get(projectId) ?? []
  queues.set(projectId, list)
  // One waiting look of her own is enough: it sees the newest state anyway
  const own = list.findIndex((j) => !j.called)
  if (!job.called && own >= 0) list[own] = job
  else list.push(job)
  if (!busy.has(projectId)) void work(projectId)
}

async function work(projectId: string): Promise<void> {
  setBusy(projectId, true)
  try {
    for (let job = queues.get(projectId)?.shift(); job; job = queues.get(projectId)?.shift()) await look(projectId, job)
  } finally {
    setBusy(projectId, false)
  }
}

async function look(projectId: string, job: Job): Promise<void> {
  const project = getRepo().getProject(projectId)
  if (!project || project.archived || project.lockedByDevice) return
  const mandate = getMandate(projectId)
  if (!job.called && (mandate?.status !== 'active' || !mayRunAlone())) return
  // Taken before the run: what happens meanwhile counts as new next time
  const seen = fingerprint(projectId)
  const settings = getRunaSettings()
  try {
    const thread = workThread(projectId, job.threadId)
    const harnesses = reviewerHarnesses(project, thread?.harness ?? coordinatorChoiceFor(project).harness, settings.harness)
    const prompt = buildLookPrompt(await lookMaterial(project, mandate, thread, job))
    const { answer: full, harness } = await runRuna({ project, harnesses, system: runaRole(mandate), prompt, parse: parseRunaAnswer })
    if (!getRepo().getProject(projectId)) return
    const { met, ...answer } = full
    // Only for the list she was shown: it can have changed meanwhile
    if (mandate?.done.length && met.length === mandate.done.length && getMandate(projectId)?.done.join('\n') === mandate.done.join('\n')) patchMandate(projectId, { met })
    const post = (handedOver: boolean): Message =>
      postMessage({
        projectId,
        role: 'coordinator',
        content: chatText(answer),
        meta: { runa: { ...answer, handedOver, role: mandate?.role ?? null, harness, called: job.called } satisfies RunaMessageMeta }
      })
    if (job.called) {
      post(false)
      addLog(projectId, answer.verdict === 'reached' ? 'fine' : answer.verdict, diaryText(answer))
    } else applyVerdict(projectId, answer, seen, post)
  } catch (err) {
    if (err instanceof RunaStopped) return
    const error = (err as Error).message
    if (job.called) postMessage({ projectId, role: 'system', kind: 'error', content: t('Runa could not answer: {error}', { error }) })
    addLog(projectId, 'error', error, { ownRun: !job.called })
    // Not again and again for the same state; the next change is a new attempt
    if (!job.called) patchMandate(projectId, { fingerprint: seen, lastLookAt: new Date().toISOString() })
  }
}

/** First line = what the diary shows; the rest is what she says about the project in her own view. */
const diaryText = (a: Pick<RunaAnswer, 'headline' | 'text'>): string => [a.headline, a.text].filter(Boolean).join('\n')

function applyVerdict(projectId: string, answer: Omit<RunaAnswer, 'met'>, seen: string, post: (handedOver: boolean) => Message): void {
  const say = answer.headline || answer.text
  const log = (kind: 'fine' | 'back' | 'ask' | 'reached' | 'next') => addLog(projectId, kind, diaryText(answer), { ownRun: true })
  // Paused or ended while she was looking
  const mandate = getMandate(projectId)
  if (mandate?.status !== 'active') return log('fine')
  const base = { fingerprint: seen, lastLookAt: new Date().toISOString() }
  const wait = (note: string) => {
    patchMandate(projectId, { ...base, status: 'waiting', note })
    emitRunaAttention({ projectId, text: note, reached: false })
  }

  if (answer.verdict === 'reached') {
    post(false)
    patchMandate(projectId, { ...base, status: 'reached', note: say })
    log('reached')
    emitRunaAttention({ projectId, text: say, reached: true })
    return
  }
  if (answer.verdict === 'ask') {
    post(false)
    log('ask')
    return wait(say)
  }
  const next = answer.verdict === 'fine' && mandate.rights === 'lead' && !!answer.toCoordinator && !threadsRunning(projectId)
  if (answer.verdict === 'fine' && !next) {
    // Nothing to object: only the diary, no message in the chat
    patchMandate(projectId, { ...base, note: say })
    return log('fine')
  }
  if (mandate.rights === 'watch') {
    post(false)
    patchMandate(projectId, { ...base, note: say })
    return log('back')
  }
  if (mandate.round >= mandate.maxRounds) {
    post(false)
    log('ask')
    return wait(t('{n} rounds are used up and the goal is not reached yet: {text}', { n: mandate.maxRounds, text: say }))
  }
  post(true)
  patchMandate(projectId, { ...base, round: mandate.round + 1, note: say })
  log(next ? 'next' : 'back')
  void handToCoordinator(projectId, answer, false)
}

/** Gives it to the coordinator. If it starts no thread, she looks at its answer; otherwise the finished thread calls her. */
async function handToCoordinator(projectId: string, a: Pick<RunaMessageMeta, 'headline' | 'objections' | 'toCoordinator'>, byUser: boolean): Promise<void> {
  try {
    await sendFromRuna(projectId, buildCoordinatorMessage({ ...a, byUser }))
    if (getMandate(projectId)?.status === 'active' && !threadsRunning(projectId)) lookLater(projectId, { reason: 'The coordinator has answered your last message.', threadId: null }, timing.afterReplyMs)
  } catch (err) {
    addLog(projectId, 'error', (err as Error).message)
  }
}

// ---------------------------------------------------------------------------------------------
// On her own

let limitNoted = ''
function mayRunAlone(now = new Date()): boolean {
  const s = getRunaSettings()
  if (!withinHours(s, now)) return false
  const day = dayStart(now).toISOString()
  if (ownRunsSince(day) < s.maxRunsPerDay) return true
  if (limitNoted !== day) {
    limitNoted = day
    addLog(null, 'limit', t('{n} looks for today are used up. Tomorrow she goes on by herself.', { n: s.maxRunsPerDay }))
  }
  return false
}

function lookLater(projectId: string, job: Pick<Job, 'reason' | 'threadId'>, ms: number): void {
  clearTimeout(timers.get(projectId))
  const timer = setTimeout(() => {
    timers.delete(projectId)
    if (getMandate(projectId)?.status !== 'active') return
    // Never into the middle of a turn: what the coordinator is saying right now belongs to the picture
    if (isCoordinatorBusy(projectId)) return lookLater(projectId, job, timing.retryMs)
    enqueue(projectId, { ...job, question: null, called: false })
  }, ms)
  timer.unref?.()
  timers.set(projectId, timer)
}

function onThreadFinished(e: ThreadFinishedEvent): void {
  if (e.status === 'stopped' || getMandate(e.projectId)?.status !== 'active') return
  lookLater(e.projectId, { reason: 'A thread has just ended. Check its result against the goal.', threadId: e.threadId }, timing.afterThreadMs)
}

/** Heartbeat: compares the state without a model; only something new costs a run. */
export function heartbeat(now = new Date()): void {
  if (!withinHours(getRunaSettings(), now)) return
  for (const m of listMandates()) {
    const p = getRepo().getProject(m.projectId)
    if (m.status !== 'active' || !p || p.archived || p.lockedByDevice) continue
    if (busy.has(m.projectId) || timers.has(m.projectId) || isCoordinatorBusy(m.projectId)) continue
    const same = fingerprint(m.projectId) === storedFingerprint(m.projectId)
    if (same) {
      patchMandate(m.projectId, { lastLookAt: now.toISOString() })
      addLog(m.projectId, 'idle')
    } else if (!threadsRunning(m.projectId)) enqueue(m.projectId, { reason: 'Something has changed in the project since your last look.', threadId: null, question: null, called: false })
  }
}

// ---------------------------------------------------------------------------------------------
// Called by the user

/** Message with "@Runa" in the project chat, or the button there (without text). */
export function askRuna(projectId: string, text?: string): void {
  projectOf(projectId)
  assertProjectUnlocked(projectId)
  const question = text?.trim() || null
  if (question) postMessage({ projectId, role: 'user', content: question })
  noteUserMessage(projectId)
  enqueue(projectId, { reason: 'The user calls you in: what do you think of the current state, does it lead to the goal?', threadId: null, question, called: true })
}

/** The user has written: a mandate that was waiting for them goes on with fresh rounds. */
export function noteUserMessage(projectId: string): void {
  if (getMandate(projectId)?.status === 'waiting') patchMandate(projectId, { status: 'active', round: 0, note: '' })
}

function messageOfRuna(messageId: string): { m: Message; meta: RunaMessageMeta } {
  const m = getRepo().getMessage(messageId)
  const meta = m && runaMeta(m.meta)
  if (!m || !meta) throw new Error(t('Message not found'))
  assertProjectUnlocked(m.projectId)
  return { m, meta }
}

function patchMeta(m: Message, runa: RunaMessageMeta): void {
  getRepo().updateMessage(m.id, { meta: { ...m.meta, runa } })
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: getRepo().getMessage(m.id)! })
}

export function handOver(messageId: string): void {
  const { m, meta } = messageOfRuna(messageId)
  if (meta.handedOver) return
  patchMeta(m, { ...meta, handedOver: true })
  noteUserMessage(m.projectId)
  void handToCoordinator(m.projectId, { ...meta, headline: meta.headline || meta.text }, true)
}

export function acceptGoal(messageId: string): void {
  const { m, meta } = messageOfRuna(messageId)
  if (!meta.goalProposal || meta.goalSaved) return
  writeGoal(m.projectId, meta.goalProposal)
  patchMeta(m, { ...meta, goalSaved: true })
  runaChanged(m.projectId)
}

/** Conversation in Runa's own view. What she passes on, the user has asked for here. */
export function tellRuna(text: string): void {
  const question = text.trim()
  if (!question) return
  if (busy.has(OVERVIEW)) throw new Error(t('Runa is still answering'))
  void converse(question)
}

async function converse(question: string): Promise<void> {
  const talk = listLog(new Date(Date.now() - 86_400_000).toISOString())
    .filter((e) => e.kind === 'question' || (e.kind === 'answer' && !e.projectId))
    .slice(0, 10)
    .reverse()
  addLog(null, 'question', question)
  setBusy(OVERVIEW, true)
  try {
    const projects = getRepo().listProjects().filter((p) => p.id !== INBOX_PROJECT_ID && !p.lockedByDevice)
    const prompt = [
      `<projects>\n${projects.map(describeProject).join('\n\n') || '(none)'}\n</projects>`,
      talk.length ? `<conversation>\n${talk.map((e) => `${e.kind === 'question' ? 'User' : 'Runa'}: ${e.text}`).join('\n')}\n</conversation>` : '',
      languageBlock([question, ...talk.filter((e) => e.kind === 'question').map((e) => e.text).reverse()]),
      `Message from the user:\n${question}`
    ]
    const { answer } = await runRuna({
      project: null,
      harnesses: reviewerHarnesses(null, null, getRunaSettings().harness),
      system: runaOverviewRole(),
      prompt: prompt.filter(Boolean).join('\n\n'),
      parse: (raw) => parseOverviewAnswer(raw, projects.map((p) => p.id))
    })
    const names: string[] = []
    for (const a of answer.actions) {
      const p = projects.find((x) => x.id === a.projectId)!
      const harness = coordinatorChoiceFor(p).harness
      postMessage({
        projectId: p.id,
        role: 'coordinator',
        content: chatText({ headline: a.message, text: '', objections: [] }),
        meta: { runa: { verdict: 'fine', headline: '', text: a.message, objections: [], toCoordinator: a.message, handedOver: true, goalProposal: '', role: null, harness, called: true } satisfies RunaMessageMeta }
      })
      addLog(p.id, 'next', a.message)
      noteUserMessage(p.id)
      void handToCoordinator(p.id, { headline: a.message, objections: [], toCoordinator: '' }, true)
      names.push(p.name)
    }
    const passed = names.length ? t('Passed on to: {names}', { names: names.join(', ') }) : ''
    addLog(null, 'answer', [answer.headline, answer.text, passed].filter(Boolean).join('\n'))
  } catch (err) {
    if (!(err instanceof RunaStopped)) addLog(null, 'error', (err as Error).message)
  } finally {
    setBusy(OVERVIEW, false)
  }
}

function describeProject(p: Project): string {
  const m = getMandate(p.id)
  const threads = [...getRepo().listThreads(p.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6)
  const goal = m?.goal || readGoal(p.id).goal
  return [
    `Project "${p.name}" (id ${p.id})`,
    `Goal: ${goal ? goal.slice(0, 400) : '(none)'}`,
    ...(m ? [`You (Runa) stay with this project yourself: ${m.status}, your round ${m.round} of ${m.maxRounds}${m.note ? `; last: ${m.note.slice(0, 300)}` : ''}`] : []),
    ...threads.map((x) => `- Thread "${x.title}": ${x.status.replace(/_/g, ' ')}${x.stepText ? ` (${x.stepText.slice(0, 160)})` : ''}`)
  ].join('\n')
}

// ---------------------------------------------------------------------------------------------
// Mandates, overview, start

/** The user's latest answer to a question from the project, as one line. */
function lastDecision(projectId: string): string | null {
  const d = getRepo()
    .listDecisions(projectId)
    .filter((x) => x.kind === 'choice' && x.status === 'answered' && x.answer)
    .sort((a, b) => (b.answeredAt ?? '').localeCompare(a.answeredAt ?? ''))[0]
  return d ? `${shortQuestion(d)} ${d.options.find((o) => o.id === d.answer)?.label ?? d.answer}`.replace(/\s+/g, ' ').slice(0, 220) : null
}

/** Who really answered last: the first choice can be out of reach. null = nobody yet, or another one is fixed by now. */
function lastChecker(projectId: string): HarnessId | null {
  const last = getRepo().listMessages(projectId, null, 200).map((m) => runaMeta(m.meta)).filter((x) => !!x).at(-1)?.harness ?? null
  const fixed = getRunaSettings().harness
  return fixed && fixed !== last ? null : last
}

export function brief(projectId: string): RunaBrief {
  const project = projectOf(projectId)
  const builds = workThread(projectId, null)?.harness ?? coordinatorChoiceFor(project).harness
  return {
    ...readGoal(projectId),
    decided: lastDecision(projectId),
    mandate: getMandate(projectId),
    heads: { builds, checks: lastChecker(projectId) ?? reviewerHarnesses(project, builds, getRunaSettings().harness)[0] }
  }
}

export function overview(): RunaOverview {
  const now = new Date()
  const mandates = listMandates()
  return {
    settings: getRunaSettings(),
    mandates,
    log: listLog(new Date(now.getTime() - 7 * 86_400_000).toISOString()),
    busy: [...busy],
    nextLookAt: beatAt && mandates.some((m) => m.status === 'active') ? beatAt.toISOString() : null,
    runsToday: ownRunsSince(dayStart(now).toISOString())
  }
}

export function setMandate(input: RunaMandateInput): RunaMandate {
  projectOf(input.projectId)
  assertProjectUnlocked(input.projectId)
  const m = saveMandate(input)
  if (!threadsRunning(m.projectId)) lookLater(m.projectId, { reason: 'The user has just given you this task.', threadId: null }, 0)
  return m
}

export function setMandateActive(projectId: string, active: boolean): RunaMandate {
  if (!getMandate(projectId)) throw new Error(t('Runa has no task in this project'))
  if (!active) {
    stopRuna(projectId)
    return patchMandate(projectId, { status: 'paused' })!
  }
  const m = patchMandate(projectId, { status: 'active', round: 0, note: '', fingerprint: null })!
  if (!threadsRunning(projectId)) lookLater(projectId, { reason: 'The user has asked you to go on.', threadId: null }, 0)
  return m
}

export function endMandate(projectId: string): void {
  stopRuna(projectId)
  removeMandate(projectId)
}

export function stopRuna(projectId: string): void {
  clearTimeout(timers.get(projectId))
  timers.delete(projectId)
  queues.delete(projectId)
  stopRun(projectId)
}

export function saveSettings(patch: Partial<RunaSettings>): RunaSettings {
  const s = saveRunaSettings(patch)
  if (beatAt) beatAt = nextBeat(s, new Date())
  limitNoted = ''
  runaChanged()
  return s
}

let ticker: NodeJS.Timeout | null = null
export function startRuna(over: Partial<RunaTiming> = {}): void {
  stopRunaService()
  timing = { ...TIMING, ...over }
  internal.on('thread.finished', onThreadFinished)
  beatAt = new Date(Date.now() + timing.firstBeatMs)
  // A clock instead of one long timer: after the Mac wakes up, an overdue look is made up for
  ticker = setInterval(() => {
    const now = new Date()
    if (!beatAt || now < beatAt) return
    beatAt = nextBeat(getRunaSettings(), now)
    try {
      heartbeat(now)
    } catch (err) {
      console.warn('[runa] heartbeat:', err)
    }
    runaChanged()
  }, 15_000)
  ticker.unref()
}

export function stopRunaService(): void {
  internal.off('thread.finished', onThreadFinished)
  if (ticker) clearInterval(ticker)
  ticker = null
  beatAt = null
  for (const x of timers.values()) clearTimeout(x)
  timers.clear()
  queues.clear()
}
