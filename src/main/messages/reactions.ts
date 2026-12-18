// Reaktionen auf Nachrichten (Emoji unter einer Nachricht), gespeichert in messages.meta.reactions – damit ziehen sie beim
// Gerätewechsel mit. Der Nutzer schaltet seine eigene Reaktion an und aus; Harness und Koordinator setzen über das
// Werkzeug message_react eine eigene (z. B. 👀 „gesehen“). 👍/👎 des Nutzers auf eine Antwort geht beim nächsten Zug als
// Hinweis mit – ohne einen neuen Lauf anzustoßen.
import type { Message, MessageReaction } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { reactionsOf } from '@shared/reactions'
import { assertProjectUnlocked, assertThreadUnlocked } from '../services/locks'

const MAX_EMOJI = 16
const MAX_REACTIONS = 24


function checkEmoji(emoji: string): string {
  const e = emoji.trim()
  // Nur ein kurzes Zeichen ohne Buchstaben/Ziffern (Emoji samt Hautton/ZWJ), kein Text
  if (!e || e.length > MAX_EMOJI || /[\p{L}\p{N}\s<>]/u.test(e)) throw new Error('Reaktion muss ein einzelnes Emoji sein')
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
  if (!m) throw new Error('Nachricht nicht gefunden')
  // Läuft das Projekt (oder der Chat) gerade auf einem anderen Gerät, ginge die Reaktion beim Rückholen verloren
  assertProjectUnlocked(m.projectId)
  if (m.threadId) assertThreadUnlocked(m.threadId)
  const list = reactionsOf(m)
  const had = list.some((r) => r.by === 'user' && r.emoji === e)
  if (!had && list.length >= MAX_REACTIONS) throw new Error('Zu viele Reaktionen auf dieser Nachricht')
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
    throw new Error(messageId ? 'Nachricht gibt es in diesem Verlauf nicht' : 'Keine Nachricht des Nutzers zum Reagieren')
  const list = reactionsOf(m)
  if (list.some((r) => r.by === 'agent' && r.emoji === e && r.name === name)) return m
  if (list.length >= MAX_REACTIONS) throw new Error('Zu viele Reaktionen auf dieser Nachricht')
  return save(m, [...list, { emoji: e, by: 'agent', name }])
}

// ---------- Hinweise für den nächsten Zug ----------
// Aus den gespeicherten Reaktionen abgeleitet (übersteht Neustart und Gerätewechsel): 👍/👎 des Nutzers auf eine Antwort,
// die noch nicht weitergegeben wurde (noted), geht einmal als Hinweis mit.

function meaning(emoji: string): string | null {
  if (emoji.startsWith('👍')) return 'passt'
  if (emoji.startsWith('👎')) return 'passt nicht'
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
        out.push(`Der Nutzer hat auf deine Antwort „${snippet.slice(0, 80)}${snippet.length > 80 ? '…' : ''}“ mit ${r.emoji} reagiert (${meaning(r.emoji)}).`)
    repo.updateMessage(m.id, { meta: { ...m.meta, reactions: list.map((r) => (r.by === 'user' && meaning(r.emoji) ? { ...r, noted: true } : r)) } })
  }
  return out.reverse()
}

/** Stellt Reaktions-Hinweise vor einen Prompt (Thread-Zug). */
export function withReactionHints(projectId: string, threadId: string, prompt: string): string {
  const notes = takeReactionHints(projectId, threadId)
  return notes.length ? `<hinweise>\n${notes.map((n) => `- ${n}`).join('\n')}\n</hinweise>\n\n${prompt}` : prompt
}
