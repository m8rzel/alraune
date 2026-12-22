// Reactions on messages (stored in meta.reactions) – one version for main and UI.
import type { Message, MessageReaction } from './types'

export function reactionsOf(m: Message): MessageReaction[] {
  const raw = m.meta.reactions
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (r): r is MessageReaction =>
      !!r && typeof r === 'object' && typeof (r as MessageReaction).emoji === 'string' && ((r as MessageReaction).by === 'user' || (r as MessageReaction).by === 'agent')
  )
}
