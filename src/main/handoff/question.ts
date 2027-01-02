// Handoffs started where no window can ask (phone, coordinator): if something at the target would be replaced, the question
// becomes a card in the project chat. Until the user answers it nothing is paused and nothing is moved. Only the option
// "Replace anyway" counts as a yes; the start after it checks the target again and asks anew if more changed there.
// A project with scheduled tasks asks about those first, with a card of its own: one question at a time, and the last answer starts it.
import type { HandoffChanges } from '@shared/ipc'
import { INBOX_PROJECT_ID, type Decision } from '@shared/types'
import { handoffQuestion } from '@shared/handoff-question'
import { t, tn } from '@shared/i18n'
import { emitUi } from '../bus'
import { postMessage } from '../coordinator/chat'
import { scheduleDevices } from '../hub/schedule-devices'
import { listSchedules } from '../hub/scheduler'
import { openDecision } from '../mcp/tools'
import { onDecisionAnswered } from '../services/decisions'
import { HandoffChangesError } from './changes'
import { assertCanStart, closeOpenQuestions, startHandoff } from './service'

/** Decision.meta.handoff: survives a restart of the app */
interface Asked {
  deviceId: string
  states?: string[]
  /** What the user said about the scheduled tasks; missing = not asked yet */
  moveSchedules?: boolean
  /** The card asks about the scheduled tasks, not about changes at the target */
  about?: 'schedules'
}

type Answers = Pick<Asked, 'states' | 'moveSchedules'>

/** Options of openDecision are numbered: Cancel is the first and recommended one. */
const REPLACE = 'o2'
/** Options of the card about the scheduled tasks; the third one is Cancel */
const MOVE = 'o1'
const LEAVE = 'o2'
/** The phone shows "Starting" as soon as the call has returned; only an event after that clears it. */
const CLEAR_MS = 1500

const askedOf = (d: Decision) => d.meta?.handoff as Asked | undefined

function clearProgress(projectId: string): void {
  emitUi({ type: 'handoff.progress', projectId, phase: 'idle', percent: 100 })
}

function ask(projectId: string, deviceId: string, changes: HandoffChanges, moveSchedules?: boolean): void {
  const q = handoffQuestion(changes)
  // Names come from the other device: no Markdown out of them
  const list = q.items.map((x) => `- \`${x.name.replace(/[`\r\n]/g, ' ')}\` · ${x.label}`)
  if (q.more) list.push(`- ${q.more}`)
  closeOpenQuestions(projectId)
  openDecision({
    projectId,
    question: q.title,
    explanation: [q.text, list.join('\n'), q.backup && (q.backup.weighty ? `**${q.backup.text}**` : q.backup.text)].filter(Boolean).join('\n\n'),
    options: [t('Cancel'), t('Replace anyway')],
    recommendation: t('Cancel'),
    meta: { handoff: { deviceId, states: changes.states, moveSchedules } satisfies Asked }
  })
  setTimeout(() => clearProgress(projectId), CLEAR_MS).unref?.()
}

/** Tasks that would pause here without the project; none if the other computer can't take them anyway (they then stay) */
function tasksToAskAbout(projectId: string, deviceId: string): number {
  if (projectId === INBOX_PROJECT_ID) return 0
  const state = scheduleDevices().find((d) => d.id === deviceId)?.state
  return state === 'outdated' || state === 'off' ? 0 : listSchedules(projectId).filter((x) => x.enabled).length
}

function askSchedules(projectId: string, deviceId: string, count: number, states?: string[]): void {
  closeOpenQuestions(projectId)
  openDecision({
    projectId,
    question: tn(count, 'Move the scheduled task along?', 'Move {count} scheduled tasks along?'),
    explanation: t('Otherwise paused until the project is back here.'),
    options: [t('Move along'), t('Leave here'), t('Cancel')],
    meta: { handoff: { deviceId, states, about: 'schedules' } satisfies Asked }
  })
  setTimeout(() => clearProgress(projectId), CLEAR_MS).unref?.()
}

/** Starts the handoff of a project. 'asked' = nothing has happened yet, the question is in the project chat. */
export async function startOrAsk(projectId: string, deviceId: string, { states, moveSchedules }: Answers = {}): Promise<'done' | 'asked'> {
  const tasks = moveSchedules === undefined ? tasksToAskAbout(projectId, deviceId) : 0
  if (tasks) {
    await assertCanStart(projectId, deviceId)
    askSchedules(projectId, deviceId, tasks, states)
    return 'asked'
  }
  try {
    await startHandoff(projectId, deviceId, { replace: states, moveSchedules })
    return 'done'
  } catch (err) {
    if (!(err instanceof HandoffChangesError)) throw err
    ask(projectId, deviceId, err.changes, moveSchedules)
    return 'asked'
  }
}

/**
 * After a handoff without a window: the project's tasks that are still here pause now. Says so in the chat (the phone shows it),
 * unless the user has just chosen that.
 */
export function tellPaused(projectId: string, moveSchedules?: boolean): void {
  const count = moveSchedules === false ? 0 : listSchedules(projectId).filter((x) => x.enabled).length
  if (count) postMessage({ projectId, role: 'system', kind: 'status', content: tn(count, '{count} scheduled task couldn’t move along and is paused here', '{count} scheduled tasks couldn’t move along and are paused here') })
}

/** The answers so far if the card says to go on, otherwise null */
function goesOn(d: Decision, asked: Asked): Answers | null {
  if (asked.about === 'schedules') return d.answer === MOVE || d.answer === LEAVE ? { states: asked.states, moveSchedules: d.answer === MOVE } : null
  return d.answer === REPLACE ? { states: asked.states, moveSchedules: asked.moveSchedules } : null
}

async function onAnswer(d: Decision): Promise<void> {
  const asked = askedOf(d)
  if (!asked || d.status !== 'answered') return
  const answers = goesOn(d, asked)
  if (answers) {
    const start = async () => {
      if ((await startOrAsk(d.projectId, asked.deviceId, answers)) === 'done') tellPaused(d.projectId, answers.moveSchedules)
    }
    await start().catch((err: unknown) => {
      clearProgress(d.projectId)
      postMessage({ projectId: d.projectId, role: 'system', kind: 'error', content: t('The handoff didn’t work: {error}', { error: (err as Error).message }) })
    })
    return
  }
  clearProgress(d.projectId)
  // An answer in own words is never a yes, not even one that sounds like it
  if (!d.options.some((o) => o.id === d.answer)) postMessage({ projectId: d.projectId, role: 'system', kind: 'status', content: asked.about === 'schedules' ? t('Nothing was moved. Only an answer from the card goes on; start the handoff again for that.') : t('Nothing was moved. Only “Replace anyway” on the card starts the handoff.') })
}

let listening = false
/** Once per app start */
export function listenForHandoffAnswers(): void {
  if (listening) return
  listening = true
  onDecisionAnswered((d) => void onAnswer(d).catch((err) => console.error('[handoff] Answer:', err)))
}
