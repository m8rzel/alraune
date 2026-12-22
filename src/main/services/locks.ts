// Lock after a device switch: a project that has moved to another device must not keep working here.
// Never two devices at the same state at the same time.
import { getRepo } from '../context'
import { t } from '@shared/i18n'

export class ProjectLockedError extends Error {}

export function assertProjectUnlocked(projectId: string): void {
  const p = getRepo().getProject(projectId)
  if (p?.lockedByDevice) {
    throw new ProjectLockedError(t('The project is running on {device} right now. Bring it back first, then continue working here.', { device: p.lockedByDevice }))
  }
}

/** Chats without a project move individually: then only this thread is locked, not the whole (hidden) project. */
export function assertThreadUnlocked(threadId: string): void {
  const th = getRepo().getThread(threadId)
  if (th?.lockedByDevice) {
    throw new ProjectLockedError(t('This chat is running on {device} right now. Bring it back first, then continue working here.', { device: th.lockedByDevice }))
  }
}
