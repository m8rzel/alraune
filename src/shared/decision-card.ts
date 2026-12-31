// What a question card shows (Decision.meta.ask): the question, a short explanation and background behind "More".
// Decision.question stays the whole text in plain words for the phone, older versions and the history.
import { plainInline } from './notice-text'
import type { Decision } from './types'

export interface DecisionAsk {
  /** One sentence, shown in bold. */
  question: string
  /** Markdown: what the user has to know for the answer. Never hidden. */
  explanation?: string
  /** Markdown: only for those who want to know more. */
  background?: string
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/** The parts of a card. null = card with only one text (older ones, older calls): nobody knows what matters in it. */
export function decisionAsk(d: Pick<Decision, 'meta'>): DecisionAsk | null {
  const a = d.meta?.ask as Partial<DecisionAsk> | undefined
  const question = text(a?.question)
  return question ? { question, explanation: text(a?.explanation), background: text(a?.background) } : null
}

/** The question alone, in one line without Markdown, for places with little room. */
export const shortQuestion = (d: Pick<Decision, 'question' | 'meta'>): string => plainInline(decisionAsk(d)?.question ?? d.question)

/** System notification: the question first, then what fits. Background only if it mentions costs or loss, then before the rest. */
export function noticeQuestion(d: Pick<Decision, 'question' | 'meta'>): string {
  const a = decisionAsk(d)
  if (!a) return plainInline(d.question)
  return [a.question, a.background && isWeighty(a.background) ? a.background : undefined, a.explanation]
    .filter((p): p is string => !!p)
    .map((p) => plainInline(plainBlock(p)))
    .join('\n')
}

/**
 * Markdown as plain text. Only drops the marks of bold, italics, code and headings; everything else stays, also what merely
 * looks like Markdown: the desk buddy and the phone let the user answer by this text.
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
        .replace(/^\s*[-*+]\s+/, '• ')
        .replace(/!?\[([^\][]+)\]\(([^()\s]+)\)/g, (_, label: string, url: string) => (label === url ? url : `${label} (${url})`))
        .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '$1')
        .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.+?)(?<=\S)__(?![\p{L}\p{N}_])/gu, '$1')
        .replace(/(?<![\p{L}\p{N}*])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?![\p{L}\p{N}*])/gu, '$1')
        .replace(/[ \t]+/g, ' ')
        .trim()
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\uE000(\d+)\uE000/g, (_, i: string) => code[Number(i)] ?? '')
    .trim()
}

/** The whole card as plain text (Decision.question). */
export const fullQuestion = (a: DecisionAsk): string =>
  [a.question, a.explanation, a.background]
    .filter((p): p is string => !!p)
    .map(plainBlock)
    .join('\n\n')

const bare = (s: string): string => plainInline(s).replace(/^[„“"'‚‘«»]+|[“”"'‘’«».!]+$/g, '').toLowerCase()

/** Does this text only repeat that answer? */
export const sameAnswer = (a: string, b: string): boolean => bare(a) !== '' && bare(a) === bare(b)

/**
 * Words for money, loss, publishing and things that cannot be undone. Background that mentions them is not folded away: a harmless
 * hit only means that the text is visible right away.
 */
const WEIGHTY =
  /lösch|entfern|\bleer(?:e|en|t)\b|geleert|\bdrop\b|bestell|abbuch|verw[eo]rf|\bweg\b|\bvernicht|öffentlich|sichtbar|überschr[ei]+b|verlier|verlor|verlust|zurücksetz|unwiderruflich|rückgängig|endgültig|kost(?:en|et)|gebühr|bezahl|zahlung|\babo|\bpreis|rechnung|kauf|delet|remov|\berase|discard|\bwipe|invoice|purchas|\bbuy\b|\bgone\b|publish|\bpublic|visible|overwrit|\blos(?:e|es|t|s)\b|\breset|irrevers|undo|permanent|\bcosts?\b|\bfees?\b|\bpay|\bpaid\b|\bcharge|subscri|\bprice|[€$£]\s?\d|\d\s?(?:[€$£]|euro?\b|usd\b|dollar)/i

export const isWeighty = (s: string): boolean => WEIGHTY.test(s)
