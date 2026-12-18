// Fortsetzen auf dem Zielgerät nach dem Einspielen – ohne Electron, damit testbar.
// Ist die Harness eines Threads hier nicht installiert oder nicht angemeldet, wird der Thread nicht
// gestartet (sonst stünde er sofort auf „Fehlgeschlagen“), sondern wartet sichtbar und bleibt fortsetzbar.
import type { HarnessId, Thread } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import type { Repo } from '../db/repo'
import { resultFileLines } from '../routing/handover'

export interface HarnessReadiness {
  ready: boolean
  /** Grund in Worten, z. B. „nicht angemeldet“. */
  reason: string
}

export interface ResumeAfterHandoffDeps {
  repo: Repo
  harnessReady(harness: HarnessId): Promise<HarnessReadiness>
  /** context: geht nur an die Harness mit (z. B. die Ergebnis-Dateien), nicht in die Statuszeile */
  resume(threadId: string, note: string, context?: string): Promise<void>
  /** Oberfläche über geänderte Threads/Nachrichten informieren. */
  notify?(thread: Thread): void
}

export interface ResumeAfterHandoffResult {
  resumed: string[]
  waiting: string[]
}

export const handoffContextKey = (threadId: string) => `handoff.context.${threadId}`

/** Ergebnis-Dateien des Threads für die Harness nach dem Gerätewechsel (Pfade sind schon aufs Ziel umgeschrieben) */
export function handoffFilesContext(repo: Repo, t: Thread): string | undefined {
  const files = resultFileLines(repo.listMessages(t.projectId, t.id, 5000))
  return files.length ? `Ergebnis-Dateien dieses Threads (jetzt auf diesem Gerät, relativ zum Arbeitsordner):\n${files.join('\n')}` : undefined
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
      // Ergebnis-Dateien im Arbeitsordner sind mitgewandert (Pfade schon aufs Ziel umgeschrieben): die Harness soll wissen,
      // was es gibt und wo es jetzt liegt
      deps.repo.deleteSetting(handoffContextKey(id)) // alte Liste aus einem früheren Wechsel gilt nicht mehr
      await deps.resume(id, `Fortgesetzt nach Gerätewechsel von ${sourceDevice}`, handoffFilesContext(deps.repo, t))
      out.resumed.push(id)
      continue
    }
    // Wartet: die Liste geht beim ersten Fortsetzen von Hand mit (resumeThread liest und löscht sie)
    const ctx = handoffFilesContext(deps.repo, t)
    if (ctx) deps.repo.setSetting(handoffContextKey(id), ctx)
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
