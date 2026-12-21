// Reaktionen auf Nachrichten (Emoji unter einer Nachricht), gespeichert in messages.meta.reactions – damit ziehen sie beim
// Gerätewechsel mit. Der Nutzer schaltet seine eigene Reaktion an und aus; Harness und Koordinator setzen über das
// Werkzeug message_react eine eigene (z. B. 👀 „gesehen“) und nehmen sie mit message_unreact zurück. 👍/👎 des Nutzers auf
// eine Antwort geht beim nächsten Zug als Hinweis mit – ohne einen neuen Lauf anzustoßen.
// Wie bei Claude zeigt der Projekt-Chat außerdem von selbst, was aus einer Nachricht wurde: Gibt der Koordinator sie an
// einen Thread weiter, bekommt sie 👀; sind alle ihre Threads fertig, wird daraus ✅ (scheitert einer, fällt 👀 weg).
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

/** Name, unter dem der Koordinator reagiert (Werkzeug und automatische Status-Reaktionen). */
export const COORDINATOR_REACTOR = 'Koordinator'
/** Status-Reaktionen im Projekt-Chat: in Arbeit bzw. erledigt. */
export const WORKING_EMOJI = '👀'
export const DONE_EMOJI = '✅'

function checkEmoji(emoji: string): string {
  const e = emoji.trim()
  // Nur ein kurzes Zeichen ohne Buchstaben/Ziffern (Emoji samt Hautton/ZWJ), kein Text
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

/** Schaltet die Reaktion des Nutzers an oder aus. */
export function toggleUserReaction(messageId: string, emoji: string): Message {
  const e = checkEmoji(emoji)
  const m = getRepo().getMessage(messageId)
  if (!m) throw new Error(t('Message not found'))
  // Läuft das Projekt (oder der Chat) gerade auf einem anderen Gerät, ginge die Reaktion beim Rückholen verloren
  assertProjectUnlocked(m.projectId)
  if (m.threadId) assertThreadUnlocked(m.threadId)
  const list = reactionsOf(m)
  const had = list.some((r) => r.by === 'user' && r.emoji === e)
  if (!had && list.length >= MAX_REACTIONS) throw new Error(t('Too many reactions on this message'))
  const next = had ? list.filter((r) => !(r.by === 'user' && r.emoji === e)) : [...list, { emoji: e, by: 'user' as const }]
  return save(m, next)
}

/**
 * Reaktion einer Harness bzw. des Koordinators. Ohne messageId: die letzte Nachricht des Nutzers im Bezug (Thread oder
 * Projekt-Chat). Dieselbe Reaktion desselben Absenders gibt es nur einmal.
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
 * Nimmt eine eigene Reaktion einer Harness bzw. des Koordinators zurück. Ohne messageId: die jüngste Nachricht im Bezug,
 * die diese Reaktion von diesem Absender trägt. Gibt es sie nicht, passiert nichts (null).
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

// ---------- Status-Reaktionen im Projekt-Chat ----------

/** thread_start/thread_message hat diese Nutzer-Nachricht weitergegeben: 👀 vom Koordinator (✅ fällt weg, es geht weiter). */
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
 * Ein Thread ist beendet: An den Nutzer-Nachrichten, die an ihn gingen und noch 👀 tragen, wird daraus ✅ – sobald alle
 * Threads dieser Nachricht fertig sind. Ist einer gescheitert oder gestoppt, fällt 👀 am Ende nur weg (die Meldung steht im
 * Chat). Solange einer noch läuft oder auf den Nutzer wartet, bleibt 👀.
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
    // Stand aller Threads dieser Nachricht (der gerade beendete mit dem gemeldeten Status; gelöschte zählen als fertig)
    const states = routed.map((x) => (x.threadId === threadId ? status : repo.getThread(x.threadId)?.status ?? 'done'))
    if (states.some((st) => !FINISHED.has(st) && !GAVE_UP.has(st))) continue // es arbeitet noch einer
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
 * Ein Thread-Lauf ist zu Ende: 👀 der Harness im Thread hat sich erledigt (falls sie vergessen hat, es zurückzunehmen).
 * Andere Reaktionen bleiben.
 */
export function clearThreadWorking(projectId: string, threadId: string): void {
  for (const m of getRepo().recentMessages(projectId, threadId, 100)) {
    if (m.role !== 'user') continue
    const list = reactionsOf(m)
    if (!list.some((r) => r.by === 'agent' && r.emoji === WORKING_EMOJI)) continue
    save(m, list.filter((r) => !(r.by === 'agent' && r.emoji === WORKING_EMOJI)))
  }
}

// ---------- Hinweise für den nächsten Zug ----------
// Aus den gespeicherten Reaktionen abgeleitet (übersteht Neustart und Gerätewechsel): 👍/👎 des Nutzers auf eine Antwort,
// die noch nicht weitergegeben wurde (noted), geht einmal als Hinweis mit.

function meaning(emoji: string): string | null {
  if (emoji.startsWith('👍')) return 'good'
  if (emoji.startsWith('👎')) return 'not good'
  return null
}

/** Holt die noch offenen Reaktions-Hinweise eines Verlaufs und markiert sie als weitergegeben. */
export function takeReactionHints(projectId: string, threadId: string | null): string[] {
  const repo = getRepo()
  const out: string[] = []
  for (const m of repo.recentMessages(projectId, threadId, 40)) {
    // Nur eigene Antworten des Angesprochenen: im Projekt-Chat die des Koordinators, im Thread die der Harness
    if (threadId === null ? m.role !== 'coordinator' : m.role === 'user') continue
    if (m.kind !== 'text') continue
    const list = reactionsOf(m)
    if (!list.some((r) => r.by === 'user' && !r.noted && meaning(r.emoji))) continue
    // Auszug ohne Spitzklammern, damit er den <hinweise>-Block nicht aufbrechen kann
    const snippet = m.content.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()
    for (const r of list)
      if (r.by === 'user' && !r.noted && meaning(r.emoji))
        out.push(`The user reacted to your reply "${snippet.slice(0, 80)}${snippet.length > 80 ? '…' : ''}" with ${r.emoji} (${meaning(r.emoji)}).`)
    repo.updateMessage(m.id, { meta: { ...m.meta, reactions: list.map((r) => (r.by === 'user' && meaning(r.emoji) ? { ...r, noted: true } : r)) } })
  }
  // Nachträglich bearbeitete eigene Nachrichten (messages/edit.ts) gehen auf demselben Weg mit
  return [...out.reverse(), ...takeEditHints(projectId, threadId)]
}

/** Stellt Reaktions-Hinweise vor einen Prompt (Thread-Zug). */
export function withReactionHints(projectId: string, threadId: string, prompt: string): string {
  const notes = takeReactionHints(projectId, threadId)
  return notes.length ? `<notes>\n${notes.map((n) => `- ${n}`).join('\n')}\n</notes>\n\n${prompt}` : prompt
}
