// Fortsetzen auf dem Zielgerät nach dem Einspielen – ohne Electron, damit testbar.
// Ist die Harness eines Threads hier nicht installiert oder nicht angemeldet, wird der Thread nicht
// gestartet (sonst stünde er sofort auf „Fehlgeschlagen“), sondern wartet sichtbar und bleibt fortsetzbar.
import type { HarnessId, Thread } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import type { Repo } from '../db/repo'

export interface HarnessReadiness {
  ready: boolean
  /** Grund in Worten, z. B. „nicht angemeldet“. */
  reason: string
}

export interface ResumeAfterHandoffDeps {
  repo: Repo
  harnessReady(harness: HarnessId): Promise<HarnessReadiness>
  resume(threadId: string, note: string): Promise<void>
  /** Oberfläche über geänderte Threads/Nachrichten informieren. */
  notify?(thread: Thread): void
}

export interface ResumeAfterHandoffResult {
  resumed: string[]
  waiting: string[]
}

export async function resumeAfterHandoff(deps: ResumeAfterHandoffDeps, threadIds: string[], sourceDevice: string): Promise<ResumeAfterHandoffResult> {
  const out: ResumeAfterHandoffResult = { resumed: [], waiting: [] }
  const readiness = new Map<HarnessId, HarnessReadiness>()
  for (const id of threadIds) {
    const t = deps.repo.getThread(id)
    if (!t) continue
    let r = readiness.get(t.harness)
    if (!r) {
      r = await deps.harnessReady(t.harness).catch((err: Error) => ({ ready: false, reason: `nicht prüfbar (${err.message})` }))
      readiness.set(t.harness, r)
    }
    if (r.ready) {
      await deps.resume(id, `Fortgesetzt nach Gerätewechsel von ${sourceDevice}`)
      out.resumed.push(id)
      continue
    }
    const label = HARNESS_LABELS[t.harness] ?? t.harness
    const u = deps.repo.updateThread(id, { status: 'stopped', stepText: `Wartet auf ${label} (hier ${r.reason})` })
    deps.repo.addMessage({
      projectId: t.projectId,
      threadId: id,
      role: 'system',
      kind: 'status',
      content: `Von ${sourceDevice} übernommen, aber noch nicht fortgesetzt: ${label} ist auf diesem Gerät ${r.reason}. Nach der Anmeldung mit „Fortsetzen“ weitermachen – die Sitzung bleibt erhalten. Oder das Projekt zurückholen.`,
      meta: { handoffWaiting: true, harness: t.harness }
    })
    deps.notify?.(u)
    out.waiting.push(id)
  }
  return out
}
