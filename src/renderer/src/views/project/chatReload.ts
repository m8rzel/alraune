// Wann lädt der Projekt-Chat seine Nachrichten neu? Nur bei Ereignissen, die ihn betreffen: neue Nachricht im
// Projekt-Chat oder vom Abgleich eingespielte Nachrichten bzw. geholte Anhänge (chat.changed). project.updated kommt
// aus vielen Stellen (jede Design-Version, Rechte, Speicherort …) und lädt den Chat deshalb nicht mehr neu.
import type { UiEvent } from '@shared/types'

export function reloadsProjectChat(projectId: string, e: UiEvent): boolean {
  if (e.type === 'message.created') return e.projectId === projectId && e.threadId === null
  if (e.type === 'chat.changed') return e.projectId === projectId
  return false
}
