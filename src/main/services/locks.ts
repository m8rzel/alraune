// Sperre nach Gerätewechsel: Ein Projekt, das auf ein anderes Gerät umgezogen ist, darf hier nicht weiterarbeiten.
// Nie zwei Geräte gleichzeitig am selben Stand.
import { getRepo } from '../context'
import { t } from '@shared/i18n'

export class ProjectLockedError extends Error {}

export function assertProjectUnlocked(projectId: string): void {
  const p = getRepo().getProject(projectId)
  if (p?.lockedByDevice) {
    throw new ProjectLockedError(t('The project is running on {device} right now. Bring it back first, then continue working here.', { device: p.lockedByDevice }))
  }
}

/** Chats ohne Projekt ziehen einzeln um: dann ist nur dieser Thread gesperrt, nicht das ganze (versteckte) Projekt. */
export function assertThreadUnlocked(threadId: string): void {
  const th = getRepo().getThread(threadId)
  if (th?.lockedByDevice) {
    throw new ProjectLockedError(t('This chat is running on {device} right now. Bring it back first, then continue working here.', { device: th.lockedByDevice }))
  }
}
