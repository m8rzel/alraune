// The tool decision_request, the same for threads and the coordinator: fields, rules for short cards and the hint when a text
// is too long. Nothing is cut: the first overlong call comes back with the hint, the next one is always shown.
import { z } from 'zod'
import { requestDecisionAndWait, ToolError } from './tools'

const MAX = { question: 140, single: 240, explanation: 280, background: 700, option: 70 }

/** Rules for question cards, part of the tool description and of the thread and coordinator rules. */
export const DECISION_CARD_RULES =
  'One question per card: two independent questions are two cards, one after the other. question is one short sentence and is shown in bold; explanation is at most two short sentences on what the user has to know to answer. ' +
  'Plain words, no file names, paths or commands unless the user needs them. If the user has to do something, put it into explanation as short numbered steps. ' +
  'Consequences, costs and anything that gets deleted or changed for good always belong in explanation, never only in background.'

export const DECISION_FIELDS = {
  question: z.string().min(1).describe('The question itself, one short sentence without background'),
  explanation: z
    .string()
    .optional()
    .describe('What the user has to know to answer: at most two short sentences, or short numbered steps if they have to do something. Markdown; bold only for what is decisive'),
  background: z.string().optional().describe('Rarely needed: more background, folded away behind "More". Nothing the user must know before answering'),
  options: z.array(z.string().min(1)).min(1).describe('Answers to this one question, a few words each'),
  recommendation: z.string().optional().describe('The answer you recommend: exactly the text of one option. Do not repeat it elsewhere')
}

export interface DecisionToolArgs {
  question: string
  explanation?: string
  background?: string
  options: string[]
  recommendation?: string
}

/** What makes this card hard to read; empty = fine. List items are steps and do not count towards the explanation. */
export function decisionCardIssues(a: DecisionToolArgs): string[] {
  const out: string[] = []
  const q = a.question.trim()
  const parts = !!(a.explanation?.trim() || a.background?.trim())
  if (!parts && q.length > MAX.single) out.push(`question has ${q.length} characters and holds everything at once: keep one sentence there and move what the user has to know to explanation`)
  if (parts && q.length > MAX.question) out.push(`question has ${q.length} characters, at most ${MAX.question}`)
  if ((q.match(/\?(?=\s|$)/g) ?? []).length > 1) out.push('question asks more than one thing: ask independent questions on separate cards')
  const prose = (a.explanation ?? '')
    .split('\n')
    .filter((l) => !/^\s*([-*+]|\d+[.)])\s/.test(l))
    .join(' ')
    .trim()
  if (prose.length > MAX.explanation) out.push(`explanation has ${prose.length} characters besides its steps, at most ${MAX.explanation} (two short sentences)`)
  if ((a.background?.trim().length ?? 0) > MAX.background) out.push(`background has ${a.background!.trim().length} characters, at most ${MAX.background}`)
  if (a.options.some((o) => o.trim().length > MAX.option)) out.push(`options are longer than ${MAX.option} characters: a few words each`)
  return out
}

/** Threads and coordinators whose last call got the hint. */
const hinted = new Set<string>()

export async function runDecisionRequest(scope: { projectId: string; threadId?: string | null }, a: DecisionToolArgs, signal?: AbortSignal): Promise<string> {
  const key = scope.threadId ?? `coordinator:${scope.projectId}`
  const issues = decisionCardIssues(a)
  if (issues.length && !hinted.has(key)) {
    hinted.add(key)
    throw new ToolError(
      `The card was NOT shown and there is no answer yet, because it is hard to read:\n${issues.map((i) => `- ${i}`).join('\n')}\n${DECISION_CARD_RULES}\nShorten it and call decision_request again. The next call is shown as it is.`
    )
  }
  hinted.delete(key)
  const r = await requestDecisionAndWait({ projectId: scope.projectId, threadId: scope.threadId, ...a }, signal)
  return `User's answer: ${r.label}`
}
