// Reactions to messages (emoji below a message), stored in messages.meta.reactions – so they move along on
// device switch. The user toggles their own reaction on and off; harness and coordinator set their own via the
// message_react tool (e.g. 👀 "seen") and take it back with message_unreact. The user's 👍/👎 on
// an answer goes along as a note with the next turn – without starting a new run.
// As with Claude, the project chat also shows by itself what became of a message: if the coordinator passes it on to
// a thread, it gets 👀; when all its threads are done, that becomes ✅ (if one fails, 👀 is dropped).
import type { Message, MessageReaction, ThreadStatus } from '@shared/types'
import { routedThreadsOf } from '@shared/thread-routing'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { reactionsOf } from '@shared/reactions'
import { takeEditHints } from './edit'
import { assertProjectUnlocked, assertThreadUnlocked } from '../services/locks'
import { t } from '@shared/i18n'

const MAX_EMOJI = 16
const MAX_REACTIONS = 24

/** Name under which the coordinator reacts (tool and automatic status reactions). */
export const COORDINATOR_REACTOR = 'Koordinator'
/** Status reactions in the project chat: in progress or done. */
export const WORKING_EMOJI = '👀'
export const DONE_EMOJI = '✅'

function checkEmoji(emoji: string): string {
  const e = emoji.trim()
  // Only a short symbol without letters/digits (emoji including skin tone/ZWJ), no text
  if (!e || e.length > MAX_EMOJI || /[\p{L}\p{N}\s<>]/u.test(e)) throw new Error(t('A reaction must be a single emoji'))
  return e
}

function save(m: Message, reactions: MessageReaction[]): Message {
  const meta = { ...m.meta, reactions }
  if (!reactions.length) delete (meta as Record<string, unknown>).reactions
  getRepo().updateMessage(m.id, { meta })
  const next = { ...m, meta }
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: next })
  return next
}

/** Toggles the user's reaction on or off. */
export function toggleUserReaction(messageId: string, emoji: string): Message {
  const e = checkEmoji(emoji)
  const m = getRepo().getMessage(messageId)
  if (!m) throw new Error(t('Message not found'))
  // If the project (or chat) is currently running on another device, the reaction would be lost when fetching back
  assertProjectUnlocked(m.projectId)
  if (m.threadId) assertThreadUnlocked(m.threadId)
  const list = reactionsOf(m)
  const had = list.some((r) => r.by === 'user' && r.emoji === e)
  if (!had && list.length >= MAX_REACTIONS) throw new Error(t('Too many reactions on this message'))
  const next = had ? list.filter((r) => !(r.by === 'user' && r.emoji === e)) : [...list, { emoji: e, by: 'user' as const }]
  return save(m, next)
}

/**
 * Reaction of a harness or the coordinator. Without messageId: the user's last message in scope (thread or
 * project chat). The same reaction from the same sender exists only once.
 */
export function addAgentReaction(scope: { projectId: string; threadId: string | null }, emoji: string, name: string, messageId?: string): Message {
  const e = checkEmoji(emoji)
  const repo = getRepo()
  const m = messageId ? repo.getMessage(messageId) : repo.recentMessages(scope.projectId, scope.threadId, 100).find((x) => x.role === 'user') ?? null
  if (!m || m.projectId !== scope.projectId || (m.threadId ?? null) !== (scope.threadId ?? null))
    throw new Error(messageId ? t('That message does not exist in this history') : t('No message from the user to react to'))
  const list = reactionsOf(m)
  if (list.some((r) => r.by === 'agent' && r.emoji === e && r.name === name)) return m
  if (list.length >= MAX_REACTIONS) throw new Error(t('Too many reactions on this message'))
  return save(m, [...list, { emoji: e, by: 'agent', name }])
}

/**
 * Takes back an own reaction of a harness or the coordinator. Without messageId: the most recent message in scope
 * that carries this reaction from this sender. If there is none, nothing happens (null).
 */
export function removeAgentReaction(scope: { projectId: string; threadId: string | null }, emoji: string, name: string, messageId?: string): Message | null {
  const e = checkEmoji(emoji)
  const repo = getRepo()
  const mine = (r: MessageReaction) => r.by === 'agent' && r.emoji === e && r.name === name
  const m = messageId ? repo.getMessage(messageId) : repo.recentMessages(scope.projectId, scope.threadId, 100).find((x) => reactionsOf(x).some(mine)) ?? null
  if (messageId && (!m || m.projectId !== scope.projectId || (m.threadId ?? null) !== (scope.threadId ?? null))) throw new Error(t('That message does not exist in this history'))
  if (!m) return null
  const list = reactionsOf(m)
  if (!list.some(mine)) return m
  return save(m, list.filter((r) => !mine(r)))
}

// ---------- Status reactions in the project chat ----------

/** thread_start/thread_message passed on this user message: 👀 from the coordinator (✅ is dropped, work continues). */
export function markRoutedWorking(projectId: string, messageId: string): void {
  const m = getRepo().getMessage(messageId)
  if (!m || m.projectId !== projectId || m.threadId !== null) return
  const list = reactionsOf(m).filter((r) => !(r.by === 'agent' && r.name === COORDINATOR_REACTOR && r.emoji === DONE_EMOJI))
  if (list.some((r) => r.by === 'agent' && r.name === COORDINATOR_REACTOR && r.emoji === WORKING_EMOJI)) return
  if (list.length >= MAX_REACTIONS) return
  save(m, [...list, { emoji: WORKING_EMOJI, by: 'agent', name: COORDINATOR_REACTOR }])
}

const FINISHED: ReadonlySet<string> = new Set<ThreadStatus>(['done', 'review'])
const GAVE_UP: ReadonlySet<string> = new Set<ThreadStatus>(['failed', 'stopped'])

/**
 * A thread has ended: on the user messages that went to it and still carry 👀, it becomes ✅ – as soon as all
 * threads of this message are done. If one failed or was stopped, 👀 is just dropped at the end (the notice is in the
 * chat). As long as one is still running or waiting for the user, 👀 stays.
 */
export function settleRoutedReactions(projectId: string, threadId: string, status: string): void {
  if (!FINISHED.has(status) && !GAVE_UP.has(status)) return
  const repo = getRepo()
  const working = (r: MessageReaction) => r.by === 'agent' && r.name === COORDINATOR_REACTOR && r.emoji === WORKING_EMOJI
  for (const m of repo.recentMessages(projectId, null, 200)) {
    if (m.role !== 'user') continue
    const routed = routedThreadsOf(m.meta)
    if (!routed.some((x) => x.threadId === threadId)) continue
    const list = reactionsOf(m)
    if (!list.some(working)) continue
    // State of all threads of this message (the one just ended with the reported status; deleted ones count as done)
    const states = routed.map((x) => (x.threadId === threadId ? status : repo.getThread(x.threadId)?.status ?? 'done'))
    if (states.some((st) => !FINISHED.has(st) && !GAVE_UP.has(st))) continue // one is still working
    const next = list.filter((r) => !working(r))
    if (states.some((st) => GAVE_UP.has(st))) {
      save(m, next)
      continue
    }
    if (!next.some((r) => r.by === 'agent' && r.name === COORDINATOR_REACTOR && r.emoji === DONE_EMOJI)) next.push({ emoji: DONE_EMOJI, by: 'agent', name: COORDINATOR_REACTOR })
    save(m, next)
  }
}

/**
 * A thread run has ended: the harness's 👀 in the thread is settled (in case it forgot to take it back).
 * Other reactions stay.
 */
export function clearThreadWorking(projectId: string, threadId: string): void {
  for (const m of getRepo().recentMessages(projectId, threadId, 100)) {
    if (m.role !== 'user') continue
    const list = reactionsOf(m)
    if (!list.some((r) => r.by === 'agent' && r.emoji === WORKING_EMOJI)) continue
    save(m, list.filter((r) => !(r.by === 'agent' && r.emoji === WORKING_EMOJI)))
  }
}

// ---------- Notes for the next turn ----------
// Derived from the stored reactions (survives restart and device switch): the user's 👍/👎 on an answer
// that hasn't been passed on yet (noted) goes along once as a note.

function meaning(emoji: string): string | null {
  if (emoji.startsWith('👍')) return 'good'
  if (emoji.startsWith('👎')) return 'not good'
  return null
}

/** Fetches the still open reaction notes of a history and marks them as passed on. */
export function takeReactionHints(projectId: string, threadId: string | null): string[] {
  const repo = getRepo()
  const out: string[] = []
  for (const m of repo.recentMessages(projectId, threadId, 40)) {
    // Only the addressee's own answers: in the project chat the coordinator's, in the thread the harness's
    if (threadId === null ? m.role !== 'coordinator' : m.role === 'user') continue
    if (m.kind !== 'text') continue
    const list = reactionsOf(m)
    if (!list.some((r) => r.by === 'user' && !r.noted && meaning(r.emoji))) continue
    // Excerpt without angle brackets so it can't break the <hinweise> block
    const snippet = m.content.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()
    for (const r of list)
      if (r.by === 'user' && !r.noted && meaning(r.emoji))
        out.push(`The user reacted to your reply "${snippet.slice(0, 80)}${snippet.length > 80 ? '…' : ''}" with ${r.emoji} (${meaning(r.emoji)}).`)
    repo.updateMessage(m.id, { meta: { ...m.meta, reactions: list.map((r) => (r.by === 'user' && meaning(r.emoji) ? { ...r, noted: true } : r)) } })
  }
  // Own messages edited afterwards (messages/edit.ts) go along the same way
  return [...out.reverse(), ...takeEditHints(projectId, threadId)]
}

/** Prepends reaction notes to a prompt (thread turn). */
export function withReactionHints(projectId: string, threadId: string, prompt: string): string {
  const notes = takeReactionHints(projectId, threadId)
  return notes.length ? `<notes>\n${notes.map((n) => `- ${n}`).join('\n')}\n</notes>\n\n${prompt}` : prompt
}
