// Fortsetzen auf dem Zielgerät nach dem Einspielen – ohne Electron, damit testbar.
// Ist die Harness eines Threads hier nicht installiert oder nicht angemeldet, wird der Thread nicht
// gestartet (sonst stünde er sofort auf „Fehlgeschlagen“), sondern wartet sichtbar und bleibt fortsetzbar.
import type { HarnessId, Thread } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import type { Repo } from '../db/repo'
import { resultFileLines } from '../routing/handover'
import { t } from '@shared/i18n'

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
  return files.length ? `Result files of this thread (now on this device, relative to the working folder):\n${files.join('\n')}` : undefined
}

export async function resumeAfterHandoff(deps: ResumeAfterHandoffDeps, threadIds: string[], sourceDevice: string): Promise<ResumeAfterHandoffResult> {
  const out: ResumeAfterHandoffResult = { resumed: [], waiting: [] }
  const readiness = new Map<HarnessId, HarnessReadiness>()
  for (const id of threadIds) {
    const th = deps.repo.getThread(id)
    if (!th) continue
    let r = readiness.get(th.harness)
    if (!r) {
      r = await deps.harnessReady(th.harness).catch((err: Error) => ({ ready: false, reason: t('not checkable ({error})', { error: err.message }) }))
      readiness.set(th.harness, r)
    }
    if (r.ready) {
      // Ergebnis-Dateien im Arbeitsordner sind mitgewandert (Pfade schon aufs Ziel umgeschrieben): die Harness soll wissen,
      // was es gibt und wo es jetzt liegt
      deps.repo.deleteSetting(handoffContextKey(id)) // alte Liste aus einem früheren Wechsel gilt nicht mehr
      await deps.resume(id, t('Resumed after device handoff from {device}', { device: sourceDevice }), handoffFilesContext(deps.repo, th))
      out.resumed.push(id)
      continue
    }
    // Wartet: die Liste geht beim ersten Fortsetzen von Hand mit (resumeThread liest und löscht sie)
    const ctx = handoffFilesContext(deps.repo, th)
    if (ctx) deps.repo.setSetting(handoffContextKey(id), ctx)
    const label = HARNESS_LABELS[th.harness] ?? th.harness
    const u = deps.repo.updateThread(id, { status: 'stopped', stepText: t('Waiting for {harness} ({reason} here)', { harness: label, reason: r.reason }) })
    deps.repo.addMessage({
      projectId: th.projectId,
      threadId: id,
      role: 'system',
      kind: 'status',
      content: t('Taken over from {device} but not resumed yet: {harness} is {reason} on this device. After signing in, continue with “Resume”. The session is kept. Or bring the project back.', { device: sourceDevice, harness: label, reason: r.reason }),
      meta: { handoffWaiting: true, harness: th.harness }
    })
    deps.notify?.(u)
    out.waiting.push(id)
  }
  return out
}
