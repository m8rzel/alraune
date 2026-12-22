// Quotes in messages: replying to selected text writes "> …" before the reply; the bubble shows it as a quote again.

/** Shorten longer selections: the harness already knows the message, the quote only shows what it's about. */
const MAX_QUOTE = 2000

/** Selected text as a Markdown quote, lines are preserved. */
export function quoteSelection(selected: string): string {
  const text = selected
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .trimEnd()
  const cut = text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE - 1).trimEnd()}…` : text
  return cut
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')
}

/** A reply to a selected passage. */
export interface SelectionAnswer {
  selected: string
  reply: string
}

const RULE = '---'

/** Message from replies (per quote and reply) and the remaining text; that goes behind a divider so it doesn't count toward the last passage. */
export function joinReplies(replies: SelectionAnswer[], text = ''): string {
  if (!replies.length) return text
  const out = replies.map((r) => `${quoteSelection(r.selected)}\n\n${r.reply.trim()}`)
  if (text.trim()) out.push(RULE, text.trim())
  return out.join('\n\n')
}

export interface QuotePart {
  kind: 'quote' | 'text' | 'rule'
  text: string
}

/** Split a message starting with a quote into quotes, replies and divider; without a quote (or without text after it) null. */
export function splitQuotes(text: string): QuotePart[] | null {
  const isQuote = (l: string) => /^>( |$)/.test(l)
  const lines = text.split('\n')
  if (!isQuote(lines[0])) return null
  const parts: QuotePart[] = []
  let kind: 'quote' | 'text' = 'quote'
  let buf: string[] = []
  const flush = () => {
    const body = buf.map((l) => (kind === 'quote' ? l.slice(2) : l)).join('\n').trim()
    if (body) parts.push({ kind, text: body })
    buf = []
  }
  lines.forEach((l, i) => {
    const afterBlank = i === 0 || !lines[i - 1].trim()
    if (kind === 'quote' && !isQuote(l)) {
      flush()
      kind = 'text'
    }
    if (kind === 'text' && afterBlank && isQuote(l)) {
      flush()
      kind = 'quote'
    }
    if (kind === 'text' && afterBlank && l === RULE && lines[i + 1] === '') {
      flush()
      parts.push({ kind: 'rule', text: '' })
      return
    }
    buf.push(l)
  })
  flush()
  return parts.some((p) => p.kind === 'quote') && parts.some((p) => p.kind === 'text') ? parts : null
}
