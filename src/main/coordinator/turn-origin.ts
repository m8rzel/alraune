// Which user message triggered the running coordinator turn? thread_start and thread_message record on it
// where it went (meta.routedThreads), so the project chat shows "Neuer Thread … gestartet" or "An Thread …
// weitergegeben" below it. A turn without a user message (e.g. started automatically) has no origin: then it stays
// with the thread card.
import { addRoutedThread, routedThreadsOf, type RoutedThread } from '@shared/thread-routing'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { markRoutedWorking } from '../messages/reactions'

/** User messages waiting for the next turn (per project) */
const queued = new Map<string, string[]>()
/** User messages of the currently running turn (per project) */
const current = new Map<string, string[]>()

/** sendChat: this user message waits for the coordinator. */
export function queueTurnOrigin(projectId: string, messageId: string): void {
  queued.set(projectId, [...(queued.get(projectId) ?? []), messageId])
}

/** User messages of the running turn and the waiting ones, in this order. */
export const turnOriginIds = (projectId: string): string[] => [...(current.get(projectId) ?? []), ...(queued.get(projectId) ?? [])]

/** Does this user message still wait, i.e. the running turn does not answer it yet? */
export function isQueuedOrigin(projectId: string, messageId: string): boolean {
  return !!queued.get(projectId)?.includes(messageId)
}

/** Turn begins: all waiting messages belong to it (the coordinator gets them together). */
export function beginTurnOrigin(projectId: string): string[] {
  const ids = queued.get(projectId) ?? []
  queued.delete(projectId)
  current.set(projectId, ids)
  return ids
}

/** Is a turn running that a message in the project chat triggered? */
export function hasTurnOrigin(projectId: string): boolean {
  return !!current.get(projectId)?.length
}

/** messages.meta.via of a message spoken into the desk buddy (src/main/buddy). */
export const VIA_BUDDY = 'buddy'

/** Did (also) the desk buddy trigger the running turn? Then nothing is applied or discarded in it. */
export function isBuddyTurn(projectId: string): boolean {
  return (current.get(projectId) ?? []).some((id) => getRepo().getMessage(id)?.meta.via === VIA_BUDDY)
}

export function endTurnOrigin(projectId: string): void {
  current.delete(projectId)
}

/** Stop discards waiting messages – their origin too. */
export function clearQueuedOrigins(projectId: string): void {
  queued.delete(projectId)
}

/**
 * Record forwarding – on the most recent user message of the running turn (with several queued messages
 * the line is under the last one, like the coordinator's answer). false if the turn has no origin.
 */
export function noteRoutedThread(projectId: string, entry: RoutedThread): boolean {
  const ids = current.get(projectId)
  const id = ids?.[ids.length - 1]
  if (!id) return false
  const repo = getRepo()
  const m = repo.getMessage(id)
  if (!m || m.projectId !== projectId || m.threadId !== null || m.role !== 'user') return false
  const meta = { ...m.meta, routedThreads: addRoutedThread(routedThreadsOf(m.meta), entry) }
  repo.updateMessage(m.id, { meta })
  // As with reactions: report the same message again, the UI replaces it
  emitUi({ type: 'message.created', projectId, threadId: null, message: { ...m, meta } })
  // As with Claude: 👀 on the message while its threads are working (becomes ✅, see messages/reactions)
  try {
    markRoutedWorking(projectId, m.id)
  } catch (err) {
    console.warn('[koordinator] Status reaction not set:', (err as Error).message)
  }
  return true
}
