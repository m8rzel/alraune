// When does the project chat reload its messages? Only on events that concern it: a new message in the
// project chat or messages applied by sync or fetched attachments (chat.changed). project.updated comes
// from many places (every design version, permissions, storage location …) and therefore no longer reloads the chat.
import type { UiEvent } from '@shared/types'

export function reloadsProjectChat(projectId: string, e: UiEvent): boolean {
  if (e.type === 'message.created') return e.projectId === projectId && e.threadId === null
  if (e.type === 'chat.changed') return e.projectId === projectId
  return false
}
