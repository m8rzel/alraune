// What a question card shows, by the same rules as the desktop (src/shared/decision-card.ts): the question in bold, a
// short explanation, background behind "More". Older Macs send only Decision.question.
// No app imports, so the tests of the Mac app can load it.
import type { Decision } from '../api/contract'

export interface DecisionAsk {
  /** One sentence, shown in bold. */
  question: string
  /** Markdown: what the user has to know for the answer. Never hidden. */
  explanation?: string
  /** Markdown: only for those who want to know more. */
  background?: string
}

type Asked = Pick<Decision, 'kind' | 'question' | 'meta'>

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/** The parts of a card. null = card with only one text: nobody knows what matters in it. */
export function decisionAsk(d: Pick<Decision, 'meta'>): DecisionAsk | null {
  const a = d.meta?.ask as Partial<Record<keyof DecisionAsk, unknown>> | null | undefined
  const question = text(a?.question)
  return question ? { question, explanation: text(a?.explanation), background: text(a?.background) } : null
}

/**
 * Markdown as plain text for the question itself. Only drops the marks of bold, italics, code and headings; what merely
 * looks like Markdown stays, because the user answers by this text.
 */
export function plainBlock(markdown: string): string {
  // Code is taken out first: stars and underscores in it are meant literally
  const code: string[] = []
  return markdown
    .replace(/`([^`\n]+)`/g, (_, c: string) => `\uE000${code.push(c) - 1}\uE000`)
    .split('\n')
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s+/, '')
        .replace(/!?\[([^\][]+)\]\(([^()\s]+)\)/g, (_, label: string, url: string) => (label === url ? url : `${label} (${url})`))
        .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
        .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, '$1')
        .replace(/(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, '$1')
        .replace(/[ \t]+/g, ' ')
        .trim()
    )
    .join('\n')
    .replace(/\uE000(\d+)\uE000/g, (_, i: string) => code[Number(i)] ?? '')
    .trim()
}

/** The same in one line, without the addresses of links. */
export const plainLine = (markdown: string): string => plainBlock(markdown.replace(/!?\[([^\][]+)\]\([^()\s]+\)/g, '$1')).replace(/\s+/g, ' ')

/** The question alone, for places with little room. An approval names the command: it stays word for word. */
export const shortQuestion = (d: Asked): string => (d.kind === 'permission' ? d.question : plainLine(decisionAsk(d)?.question ?? d.question))

/** Notification: the question first, then what fits. Background only if it mentions costs or loss, then before the rest. */
export function noticeQuestion(d: Asked): string {
  const a = decisionAsk(d)
  if (!a || d.kind === 'permission') return d.question
  return [a.question, a.background && isWeighty(a.background) ? a.background : undefined, a.explanation]
    .filter((p): p is string => !!p)
    .map(plainLine)
    .join('\n')
}

const bare = (s: string): string =>
  plainLine(s)
    .replace(/^[„“"'‚‘«»]+|[“”"'‘’«».!]+$/g, '')
    .toLowerCase()

/** Does this text only repeat that answer? */
const sameAnswer = (a: string, b: string): boolean => bare(a) !== '' && bare(a) === bare(b)

/** Id of the recommended answer. Macs name it by id, by its text or only at the option. */
export const recommendedOption = (d: Pick<Decision, 'options' | 'recommendation'>): string | null =>
  (d.recommendation ? d.options.find((o) => o.id === d.recommendation || sameAnswer(o.label, d.recommendation!)) : undefined)?.id ?? d.options.find((o) => o.recommended)?.id ?? null

/** A recommendation in words that is not one of the answers. */
export const advice = (d: Pick<Decision, 'options' | 'recommendation'>): string | null =>
  d.recommendation && !d.options.some((o) => o.id === d.recommendation || sameAnswer(o.label, d.recommendation!)) ? d.recommendation : null

/**
 * Words for money, loss, publishing and things that cannot be undone (same list as on the desktop). Background that
 * mentions them is not folded away: a harmless hit only means that the text is visible right away.
 */
const WEIGHTY =
  /lösch|entfern|\bleer(?:e|en|t)\b|geleert|\bdrop\b|bestell|abbuch|verw[eo]rf|\bweg\b|\bvernicht|öffentlich|sichtbar|überschr[ei]+b|verlier|verlor|verlust|zurücksetz|unwiderruflich|rückgängig|endgültig|kost(?:en|et)|gebühr|bezahl|zahlung|\babo|\bpreis|rechnung|kauf|delet|remov|\berase|discard|\bwipe|invoice|purchas|\bbuy\b|\bgone\b|publish|\bpublic|visible|overwrit|\blos(?:e|es|t|s)\b|\breset|irrevers|undo|permanent|\bcosts?\b|\bfees?\b|\bpay|\bpaid\b|\bcharge|subscri|\bprice|[€$£]\s?\d|\d\s?(?:[€$£]|euro?\b|usd\b|dollar)/i

export const isWeighty = (s: string): boolean => WEIGHTY.test(s)
