// Runa: labels, state of her tasks and mood of the figure, as on the desktop (components/runa/runaState.ts).
// Without React Native imports, tests/mobile-runa.test.ts runs it in Node.
import type { RunaLogEntry, RunaLogKind, RunaMandate, RunaMandateInput, RunaMessageMeta, RunaOverview, RunaRights, RunaRole, RunaSettings, RunaTone } from '../api/contract'
import { t, tn } from '../i18n'

export type FigureMood = 'idle' | 'beat' | 'sleep' | 'work' | 'think' | 'challenge' | 'need' | 'happy'
export type FigureLeaf = 'work' | 'calm' | 'wait' | 'done'

export function roleInfo(r: RunaRole): { name: string; text: string } {
  return {
    review: { name: t('Review', undefined, 'role'), text: t('Believes nothing she has not checked herself.') },
    product: { name: t('Product', undefined, 'role'), text: t('Asks of everything whom it helps.') },
    design: { name: t('Design', undefined, 'role'), text: t('Sees every crooked gap.') },
    customer: { name: t('Customers', undefined, 'role'), text: t('Looks at it like someone who does not know it.') },
  }[r]
}
export const toneName = (x: RunaTone): string => ({ gentle: t('Gentle'), clear: t('Clear'), strict: t('Strict') })[x]
export function rightsInfo(r: RunaRights): { name: string; text: string } {
  return {
    watch: { name: t('Watch'), text: t('She only reports.') },
    nudge: { name: t('Nudge'), text: t('She checks and hands work back to the coordinator.') },
    lead: { name: t('Lead'), text: t('She also asks for the next step on her own until the goal is reached.') },
  }[r]
}

export function mandateState(m: RunaMandate, busy: boolean): { label: string; leaf: FigureLeaf } {
  if (busy) return { label: t('Is looking right now'), leaf: 'work' }
  if (m.status === 'waiting') return { label: t('Waiting for you'), leaf: 'wait' }
  if (m.status === 'reached') return { label: t('Goal reached'), leaf: 'done' }
  if (m.status === 'paused') return { label: t('Paused'), leaf: 'calm' }
  return { label: m.round ? t('Round {round} of {max}', { round: m.round, max: m.maxRounds }) : t('Stays with it'), leaf: 'work' }
}

export function moodOfMandate(m: RunaMandate, busy: boolean, last?: RunaLogKind): FigureMood {
  if (busy) return 'think'
  if (m.status === 'waiting') return 'need'
  if (m.status === 'reached') return 'happy'
  if (m.status === 'paused') return 'sleep'
  return last === 'back' ? 'challenge' : 'work'
}

const RECENT = 10 * 60_000
export function moodOf(o: RunaOverview, projectId?: string, now = new Date()): FigureMood {
  const mandates = projectId ? o.mandates.filter((m) => m.projectId === projectId) : o.mandates
  if (projectId ? o.busy.includes(projectId) : o.busy.length) return 'think'
  if (mandates.some((m) => m.status === 'waiting')) return 'need'
  const last = o.log.find((e) => e.kind !== 'idle' && (!projectId || e.projectId === projectId))
  if (last && now.getTime() - new Date(last.createdAt).getTime() < RECENT) {
    if (last.kind === 'back' && projectId) return 'challenge'
    if (last.kind === 'reached') return 'happy'
  }
  const { fromHour: from, toHour: to } = o.settings
  const h = now.getHours()
  const awake = from === to || (from < to ? h >= from && h < to : h >= from || h < to)
  return !projectId && !awake ? 'sleep' : 'idle'
}

/** First line = what happened, rest = why. */
export function diary(text: string): { head: string; more: string } {
  const [head, ...rest] = text.split('\n')
  return { head, more: rest.join('\n').trim() }
}

export interface Speech {
  head: string
  text: string
}

export const isToday = (iso: string, now = new Date()) => new Date(iso).toDateString() === now.toDateString()

/** What she says at the top: the most important thing first. `waiting`: names of the projects that need the user. */
export function speech(o: RunaOverview, waiting: string[], name: string, now = new Date()): Speech & { question: string | null } {
  const looking = { head: t('One moment, I am having a look.'), text: '' }
  const talk = o.log.filter((e) => !e.projectId && (e.kind === 'question' || e.kind === 'answer' || e.kind === 'error') && isToday(e.createdAt, now)).slice(0, 2)
  const asked = talk.find((e) => e.kind === 'question')?.text ?? null
  if (o.busy.includes('*')) return { ...looking, question: asked }
  // Once a project needs the user or has reached its goal, that is the news, no longer her last answer
  const news = o.log.find((e) => e.kind === 'ask' || e.kind === 'reached')
  const answer = talk[0] && talk[0].kind !== 'question' && !(news && news.createdAt > talk[0].createdAt) ? talk[0] : null
  if (answer?.kind === 'error') return { head: t('That did not work.'), text: answer.text, question: asked }
  if (answer) return { head: diary(answer.text).head, text: diary(answer.text).more, question: asked }
  if (o.busy.length) return { ...looking, question: null }

  const h = now.getHours()
  const first = name.trim().split(/\s+/)[0]
  const hello = !first ? '' : h < 11 ? t('Good morning, {name}.', { name: first }) : h < 18 ? t('Hello, {name}.', { name: first }) : t('Good evening, {name}.', { name: first })
  const say = (rest: string) => [hello, rest].filter(Boolean).join(' ')
  const active = o.mandates.filter((m) => m.status === 'active').length
  const alone = active ? tn(active, 'One project goes on by itself.', '{count} projects go on by themselves.') : ''
  if (waiting.length)
    return {
      head: say(waiting.length === 1 ? t('In {name} I need you briefly.', { name: waiting[0] }) : t('{count} projects need you.', { count: waiting.length })),
      text: [t('I will go on as soon as you have written in its chat.'), alone].filter(Boolean).join(' '),
      question: null,
    }
  if (active) return { head: say(t('All calm.')), text: tn(active, 'I am staying with one project and will speak up when I need you.', 'I am staying with {count} projects and will speak up when I need you.'), question: null }
  return { head: say(t('I am Runa.')), text: t('Give me a project and I will stay with it until the goal is reached. Or ask me how things stand.'), question: null }
}

export const quickMandate = (projectId: string, goal: string): RunaMandateInput => ({ projectId, role: 'review', persona: '', tone: 'clear', goal, done: [], maxRounds: 6 })

export const hourLabel = (h: number): string => `${String(h).padStart(2, '0')}:00`

export interface Beat {
  at: string
  /** 0 = no look, 1 = looked, nothing to do, 2 = acted. */
  kind: 0 | 1 | 2
}

/** One slot per interval of her hours; what lies outside (a thread finished earlier) counts for the nearest one. */
export function beatsOf(looks: RunaLogEntry[], st: RunaSettings): Beat[] {
  const span = ((st.toHour - st.fromHour + 24) % 24 || 24) * 60
  const n = Math.floor(span / st.intervalMinutes) + 1
  const beats: Beat[] = Array.from({ length: n }, (_, k) => {
    const min = (st.fromHour * 60 + k * st.intervalMinutes) % 1440
    return { at: `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`, kind: 0 }
  })
  for (const e of looks) {
    const d = new Date(e.createdAt)
    const min = (d.getHours() * 60 + d.getMinutes() - st.fromHour * 60 + 1440) % 1440
    const i = min <= span ? Math.min(n - 1, Math.round(min / st.intervalMinutes)) : min - span < 1440 - min ? n - 1 : 0
    const kind = e.kind === 'idle' || e.kind === 'fine' ? 1 : 2
    if (kind > beats[i].kind) beats[i].kind = kind
  }
  return beats
}

/** Her message in the project chat; null = an ordinary message. */
export function runaMeta(meta: Record<string, unknown> | undefined): RunaMessageMeta | null {
  const r = meta?.runa as Partial<RunaMessageMeta> | undefined
  return r && typeof r === 'object' && typeof r.verdict === 'string' && Array.isArray(r.objections) ? (r as RunaMessageMeta) : null
}

const MENTION = /(?<=^|[\s(„“"'])@runa(?![\p{L}\p{N}_])/giu

/** Text split at every "@Runa"; the mentions are at the odd places. Same rule as addressesRuna on the desktop. */
export function splitMentions(text: string): string[] {
  const out: string[] = []
  let at = 0
  for (const m of text.matchAll(MENTION)) {
    out.push(text.slice(at, m.index), m[0])
    at = m.index + m[0].length
  }
  return [...out, text.slice(at)]
}
