// Zitate in Nachrichten: Antworten auf markierten Text schreibt „> …“ vor die Antwort; die Blase zeigt das wieder als Zitat.

/** Längere Auswahl kürzen: die Harness kennt die Nachricht schon, das Zitat zeigt nur, worum es geht. */
const MAX_QUOTE = 2000

/** Markierter Text als Markdown-Zitat, Zeilen bleiben erhalten. */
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

/** Nachricht aus Zitat und Antwort. */
export const replyToSelection = (selected: string, reply: string): string => `${quoteSelection(selected)}\n\n${reply.trim()}`

/** Zitat am Anfang einer Nachricht abtrennen; ohne Zitat (oder ohne Text danach) null. */
export function splitQuote(text: string): { quote: string; rest: string } | null {
  const lines = text.split('\n')
  let n = 0
  while (n < lines.length && /^>( |$)/.test(lines[n])) n++
  if (!n) return null
  const quote = lines
    .slice(0, n)
    .map((l) => l.slice(2))
    .join('\n')
    .trim()
  const rest = lines.slice(n).join('\n').trim()
  return quote && rest ? { quote, rest } : null
}
