// Decisions: create, answer, wait for an answer (e.g. for permission requests from a harness).
import type { Decision, DecisionKind, DecisionOption } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'

const waiters = new Map<string, Array<(answer: string) => void>>()

export function createDecision(input: {
  projectId: string
  threadId?: string | null
  kind?: DecisionKind
  question: string
  options: DecisionOption[]
  recommendation?: string | null
  meta?: Record<string, unknown>
}): Decision {
  const repo = getRepo()
  const d = repo.createDecision(input)
  repo.addEvent('decision.created', { decisionId: d.id, question: d.question }, d.projectId, d.threadId)
  if (d.threadId) {
    repo.updateThread(d.threadId, { status: 'needs_you', unread: true })
    emitUi({ type: 'thread.updated', projectId: d.projectId, threadId: d.threadId })
  }
  emitUi({ type: 'decision.updated', projectId: d.projectId, threadId: d.threadId, decisionId: d.id })
  decisionHooks.forEach((h) => h(d))
  return d
}

/** Called when a decision is new (e.g. for macOS notifications). */
const decisionHooks: Array<(d: Decision) => void> = []
export function onDecisionCreated(h: (d: Decision) => void): void {
  decisionHooks.push(h)
}

export function answerDecision(decisionId: string, answer: string): Decision {
  const repo = getRepo()
  // Only open cards: a cancelled or already answered card stays as it is (no event, no hooks)
  const before = repo.getDecision(decisionId)
  if (!before) throw new Error(`Decision ${decisionId} not found`)
  if (before.status !== 'open') return before
  const d = repo.answerDecision(decisionId, answer)
  repo.addEvent('decision.answered', { decisionId, answer }, d.projectId, d.threadId)
  emitUi({ type: 'decision.updated', projectId: d.projectId, threadId: d.threadId, decisionId })
  const ws = waiters.get(decisionId)
  waiters.delete(decisionId)
  ws?.forEach((w) => w(answer))
  answerHooks.forEach((h) => h(d))
  return d
}

const answerHooks: Array<(d: Decision) => void> = []
/** For ThreadManager/coordinator: react when a decision has been answered. */
export function onDecisionAnswered(h: (d: Decision) => void): void {
  answerHooks.push(h)
}

/** Does a run still wait for this answer? Cards left open by an earlier start or an aborted turn have nobody waiting. */
export const isWaitedFor = (decisionId: string): boolean => waiters.has(decisionId)

/** Waits for the answer (resolves immediately if already answered). */
export function waitForDecision(decisionId: string, signal?: AbortSignal): Promise<string> {
  const d = getRepo().getDecision(decisionId)
  if (d && d.status !== 'open') return Promise.resolve(d.answer ?? '')
  if (signal?.aborted) return Promise.reject(new Error('abgebrochen'))
  return new Promise((resolve, reject) => {
    const list = waiters.get(decisionId) ?? []
    list.push(resolve)
    waiters.set(decisionId, list)
    signal?.addEventListener(
      'abort',
      () => {
        const left = waiters.get(decisionId)?.filter((w) => w !== resolve) ?? []
        if (left.length) waiters.set(decisionId, left)
        else waiters.delete(decisionId)
        reject(new Error('abgebrochen'))
      },
      { once: true }
    )
  })
}

/**
 * Cancels open cards of a thread that no run is waiting for anymore (run stopped, finished or app crashed).
 * Otherwise they would stay clickable although the answer no longer arrives anywhere. Returns the count.
 */
export function cancelOpenThreadDecisions(threadId: string): number {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) return 0
  const open = repo.listThreadDecisions(threadId).filter((d) => d.status === 'open')
  open.forEach(cancelDecision)
  return open.length
}

/** Closes an open card without an answer. */
export function cancelDecision(d: Decision): void {
  const repo = getRepo()
  repo.answerDecision(d.id, '', 'cancelled')
  repo.addEvent('decision.cancelled', { decisionId: d.id }, d.projectId, d.threadId)
  const ws = waiters.get(d.id)
  waiters.delete(d.id)
  ws?.forEach((w) => w(''))
  emitUi({ type: 'decision.updated', projectId: d.projectId, threadId: d.threadId, decisionId: d.id })
}
