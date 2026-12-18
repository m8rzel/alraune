// Sperre nach Gerätewechsel: Ein Projekt, das auf ein anderes Gerät umgezogen ist, darf hier nicht weiterarbeiten.
// Nie zwei Geräte gleichzeitig am selben Stand.
import { getRepo } from '../context'

export class ProjectLockedError extends Error {}

export function assertProjectUnlocked(projectId: string): void {
  const p = getRepo().getProject(projectId)
  if (p?.lockedByDevice) {
    throw new ProjectLockedError(`Projekt läuft gerade auf ${p.lockedByDevice}. Erst zurückholen, dann hier weiterarbeiten.`)
  }
}

/** Chats ohne Projekt ziehen einzeln um: dann ist nur dieser Thread gesperrt, nicht das ganze (versteckte) Projekt. */
export function assertThreadUnlocked(threadId: string): void {
  const t = getRepo().getThread(threadId)
  if (t?.lockedByDevice) {
    throw new ProjectLockedError(`Dieser Chat läuft gerade auf ${t.lockedByDevice}. Erst zurückholen, dann hier weiterarbeiten.`)
  }
}
