// Entscheidungen: anlegen, beantworten, auf Antwort warten (z. B. für Rechte-Anfragen einer Harness).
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

/** Wird aufgerufen, wenn eine Entscheidung neu ist (z. B. für macOS-Mitteilungen). */
const decisionHooks: Array<(d: Decision) => void> = []
export function onDecisionCreated(h: (d: Decision) => void): void {
  decisionHooks.push(h)
}

export function answerDecision(decisionId: string, answer: string): Decision {
  const repo = getRepo()
  // Nur offene Karten: eine abgebrochene oder schon beantwortete Karte bleibt, wie sie ist (kein Event, keine Hooks)
  const before = repo.getDecision(decisionId)
  if (!before) throw new Error(`Entscheidung ${decisionId} nicht gefunden`)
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
/** Für ThreadManager/Koordinator: reagieren, wenn eine Entscheidung beantwortet wurde. */
export function onDecisionAnswered(h: (d: Decision) => void): void {
  answerHooks.push(h)
}

/** Wartet auf die Antwort (löst sofort auf, wenn schon beantwortet). */
export function waitForDecision(decisionId: string, signal?: AbortSignal): Promise<string> {
  const d = getRepo().getDecision(decisionId)
  if (d && d.status !== 'open') return Promise.resolve(d.answer ?? '')
  return new Promise((resolve, reject) => {
    const list = waiters.get(decisionId) ?? []
    list.push(resolve)
    waiters.set(decisionId, list)
    signal?.addEventListener('abort', () => reject(new Error('abgebrochen')), { once: true })
  })
}

/**
 * Bricht offene Karten eines Threads ab, auf die kein Lauf mehr wartet (Lauf gestoppt, beendet oder App abgestürzt).
 * Sonst blieben sie klickbar, obwohl die Antwort nirgends mehr ankommt. Liefert die Anzahl.
 */
export function cancelOpenThreadDecisions(threadId: string): number {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) return 0
  const open = repo.listThreadDecisions(threadId).filter((d) => d.status === 'open')
  for (const d of open) {
    repo.answerDecision(d.id, '', 'cancelled')
    repo.addEvent('decision.cancelled', { decisionId: d.id }, d.projectId, d.threadId)
    const ws = waiters.get(d.id)
    waiters.delete(d.id)
    ws?.forEach((w) => w(''))
    emitUi({ type: 'decision.updated', projectId: d.projectId, threadId: d.threadId, decisionId: d.id })
  }
  return open.length
}
