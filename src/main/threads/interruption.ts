// What an interrupted thread needs to know when it continues: questions that were open on a card, messages that never
// reached the harness, and that commands may have been cut off. Remembered per thread until the next run takes it along.
import type { Message } from '@shared/types'
import { deliveryOf, deliveryPending } from '@shared/delivery'
import { getRepo } from '../context'
import { isForeign, ownAccount } from '../sync/authorship'

const key = (threadId: string) => `threads.interruption.${threadId}`
interface Interruption {
  questions: string[]
  /** Task of a run whose harness has not started yet (it waits for room on the computer). */
  task?: string
}

/** Call before the open cards are cancelled. Keeps questions and a task already remembered. */
export function rememberInterruption(threadId: string, task?: string): void {
  const repo = getRepo()
  const old = repo.getSetting<Interruption | null>(key(threadId), null)
  const open = repo
    .listThreadDecisions(threadId)
    .filter((d) => d.status === 'open')
    .map((d) => (d.options.length ? `${d.question} (${d.options.map((o) => o.label).join(' / ')})` : d.question))
  repo.setSetting(key(threadId), { questions: [...new Set([...(old?.questions ?? []), ...open])], task: task ?? old?.task } satisfies Interruption)
}

/** The run begins after all. */
export const forgetInterruption = (threadId: string): void => getRepo().deleteSetting(key(threadId))

export const wasInterrupted = (threadId: string): boolean => getRepo().getSetting<Interruption | null>(key(threadId), null) !== null

const isInput = (m: Message) => m.kind === 'text' && (m.role === 'user' || m.role === 'coordinator')

/** For the next run, once: note for the agent and the waiting messages it delivers. null = the thread was not interrupted. */
export function takeInterruption(threadId: string): { prompt: string; deliverIds: string[] } | null {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  const it = repo.getSetting<Interruption | null>(key(threadId), null)
  if (!t || !it) return null
  repo.deleteSetting(key(threadId))
  const me = ownAccount()
  const msgs = repo.listMessages(t.projectId, threadId, 100_000).filter((m) => !isForeign(m, me))
  const pending = msgs.filter((m) => {
    const d = isInput(m) ? deliveryOf(m.meta) : null
    return d !== null && deliveryPending(d)
  })
  // Written right before the interruption, no output since: the harness may never have stored it
  const lastInput = msgs.findLastIndex(isInput)
  const last = msgs[lastInput]
  const unanswered = last && (deliveryOf(last.meta) !== null || !it.task?.includes(last.content)) && !pending.includes(last) && !msgs.slice(lastInput + 1).some((m) => m.role === 'thread')
  const parts = [
    'The previous run was cut off from outside (the app or the process was ended). Commands you had running may have stopped halfway: check the current state before you repeat anything that has an effect outside this folder.'
  ]
  if (it.task) parts.push(`This task has not reached you yet:\n${it.task}`)
  if (unanswered) parts.push(`The last message may not have reached you:\n${last.content}`)
  if (pending.length) parts.push(`Not delivered yet:\n${pending.map((m) => m.content).join('\n\n')}`)
  if (it.questions.length)
    parts.push(`Still unanswered by the user when the run was cut off (the card is gone):\n${it.questions.map((q) => `- ${q}`).join('\n')}\nIf you still need the answer, ask again the same way; for a permission simply try the step again.`)
  return { prompt: parts.join('\n\n'), deliverIds: pending.map((m) => m.id) }
}
