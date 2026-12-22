// Resuming on the target device after the import – without Electron, so it is testable.
// If a thread's harness isn't installed here or isn't signed in, the thread is not
// started (otherwise it would immediately show "Failed"), but waits visibly and stays resumable.
import type { HarnessId, Thread } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import type { Repo } from '../db/repo'
import { resultFileLines } from '../routing/handover'
import { t } from '@shared/i18n'

export interface HarnessReadiness {
  ready: boolean
  /** Reason in words, e.g. "not signed in". */
  reason: string
}

export interface ResumeAfterHandoffDeps {
  repo: Repo
  harnessReady(harness: HarnessId): Promise<HarnessReadiness>
  /** context: only goes to the harness (e.g. the result files), not into the status line */
  resume(threadId: string, note: string, context?: string): Promise<void>
  /** Inform the UI about changed threads/messages. */
  notify?(thread: Thread): void
}

export interface ResumeAfterHandoffResult {
  resumed: string[]
  waiting: string[]
}

export const handoffContextKey = (threadId: string) => `handoff.context.${threadId}`

/** The thread's result files for the harness after the device handoff (paths are already rewritten to the target) */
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
      // Result files in the working folder moved along (paths already rewritten to the target): the harness should know
      // what exists and where it lives now
      deps.repo.deleteSetting(handoffContextKey(id)) // an old list from an earlier handoff no longer applies
      await deps.resume(id, t('Resumed after device handoff from {device}', { device: sourceDevice }), handoffFilesContext(deps.repo, th))
      out.resumed.push(id)
      continue
    }
    // Waits: the list goes along with the first manual resume (resumeThread reads and deletes it)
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
