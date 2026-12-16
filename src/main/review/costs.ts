// Kosten je Thread und Projekt: nur aus den thread.run-Ereignissen, also aus dem, was die Harnesses selbst melden.
// Nichts wird geschätzt – fehlt eine Angabe, bleibt sie null („unbekannt“).
import type { ProjectCost, ThreadCost } from '@shared/api/review'
import type { AppEventRecord } from '@shared/types'
import { getRepo } from '../context'

export function emptyCost(): ThreadCost {
  return { runs: 0, inputTokens: null, outputTokens: null, costUsd: null }
}

function addTo(c: ThreadCost, p: Record<string, unknown>): void {
  c.runs++
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  const cost = n(p.costUsd)
  const inTok = n(p.inputTokens)
  const outTok = n(p.outputTokens)
  if (cost !== null) c.costUsd = (c.costUsd ?? 0) + cost
  if (inTok !== null) c.inputTokens = (c.inputTokens ?? 0) + inTok
  if (outTok !== null) c.outputTokens = (c.outputTokens ?? 0) + outTok
}

const round = (c: ThreadCost): ThreadCost => ({ ...c, costUsd: c.costUsd === null ? null : Math.round(c.costUsd * 10000) / 10000 })

/** Summen aus thread.run-Ereignissen (andere Typen werden ignoriert). */
export function aggregateCosts(events: AppEventRecord[]): ProjectCost {
  const total = emptyCost()
  const byThread: Record<string, ThreadCost> = {}
  for (const e of events) {
    if (e.type !== 'thread.run' || !e.threadId) continue
    addTo(total, e.payload)
    addTo((byThread[e.threadId] ??= emptyCost()), e.payload)
  }
  for (const k of Object.keys(byThread)) byThread[k] = round(byThread[k])
  return { total: round(total), byThread }
}

export function projectCosts(projectId: string): ProjectCost {
  return aggregateCosts(getRepo().listEvents({ projectId, type: 'thread.run', limit: 1_000_000 }))
}

export function threadCosts(threadId: string): ThreadCost {
  const t = getRepo().getThread(threadId)
  if (!t) throw new Error('Thread nicht gefunden')
  return projectCosts(t.projectId).byThread[threadId] ?? emptyCost()
}
