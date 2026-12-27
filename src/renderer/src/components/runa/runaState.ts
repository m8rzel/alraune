// Shared by Runa's view, the panel and the chat: labels, state of her mandates, mood of the figure.
import type { RunaLogKind, RunaMandate, RunaMandateInput, RunaOverview, RunaRights, RunaRole, RunaTone } from '@shared/api/runa'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'
import { usePref } from '../../lib/prefs'
import type { FigureLeaf, FigureMood } from './figure'

export const useRuna = () => useApi('runa.overview', [], (e) => e.type === 'runa.updated')

export function roleInfo(r: RunaRole): { name: string; text: string } {
  return {
    review: { name: t('Review', undefined, 'role'), text: t('Believes nothing she has not checked herself.') },
    product: { name: t('Product', undefined, 'role'), text: t('Asks of everything whom it helps.') },
    design: { name: t('Design', undefined, 'role'), text: t('Sees every crooked gap.') },
    customer: { name: t('Customers', undefined, 'role'), text: t('Looks at it like someone who does not know it.') }
  }[r]
}
export function toneName(x: RunaTone): string {
  return { gentle: t('Gentle'), clear: t('Clear'), strict: t('Strict') }[x]
}
export function rightsInfo(r: RunaRights): { name: string; text: string } {
  return {
    watch: { name: t('Watch'), text: t('She only reports.') },
    nudge: { name: t('Nudge'), text: t('She checks and hands work back to the coordinator.') },
    lead: { name: t('Lead'), text: t('She also asks for the next step on her own until the goal is reached.') }
  }[r]
}

export function mandateState(m: RunaMandate, busy: boolean): { label: string; leaf: FigureLeaf } {
  if (busy) return { label: t('Is looking right now'), leaf: 'work' }
  if (m.status === 'waiting') return { label: t('Waiting for you'), leaf: 'wait' }
  if (m.status === 'reached') return { label: t('Goal reached'), leaf: 'done' }
  if (m.status === 'paused') return { label: t('Paused'), leaf: 'calm' }
  return { label: m.round ? t('Round {round} of {max}', { round: m.round, max: m.maxRounds }) : t('Stays with it'), leaf: 'work' }
}

/** Mood that fits a project's state, when the user points at it. */
export function moodOfMandate(m: RunaMandate, busy: boolean, last?: RunaLogKind): FigureMood {
  if (busy) return 'think'
  if (m.status === 'waiting') return 'need'
  if (m.status === 'reached') return 'happy'
  if (m.status === 'paused') return 'sleep'
  return last === 'back' ? 'challenge' : 'work'
}

/** How she introduces herself for a role, by how hard she pushes. */
export function saying(r: RunaRole, tone: RunaTone): string {
  return {
    review: { gentle: t('I check everything and tell you kindly what I notice.'), clear: t('I accept no “done” that I have not checked myself.'), strict: t('I keep looking until I find something. And I do find something.') },
    product: { gentle: t('Now and then I remind everyone whom we are building this for.'), clear: t('With every change I ask what it does for people.'), strict: t('What helps nobody goes back. Even if it is already built.') },
    design: { gentle: t('I give small hints when something looks restless.'), clear: t('I compare every screen with your design.'), strict: t('One pixel off is off. That goes back.') },
    customer: { gentle: t('I look at it like a newcomer and tell you how it feels.'), clear: t('What I do not understand without an explanation is not finished.'), strict: t('I am impatient, read nothing and give up quickly.') }
  }[r][tone]
}

/** First line = what happened, rest = why (runa_log). */
export function diary(text: string): { head: string; more: string } {
  const [head, ...rest] = text.split('\n')
  return { head, more: rest.join('\n').trim() }
}

export const hourLabel = (h: number): string => `${String(h).padStart(2, '0')}:00`

const RECENT = 10 * 60_000
export function moodOf(o: RunaOverview | undefined, projectId?: string, now = new Date()): FigureMood {
  if (!o) return 'idle'
  const mandates = projectId ? o.mandates.filter((m) => m.projectId === projectId) : o.mandates
  if (projectId ? o.busy.includes(projectId) : o.busy.length) return 'think'
  if (mandates.some((m) => m.status === 'waiting')) return 'need'
  const last = o.log.find((e) => e.kind !== 'idle' && (!projectId || e.projectId === projectId))
  if (last && now.getTime() - new Date(last.createdAt).getTime() < RECENT) {
    // Above all projects she would look sceptical although nothing is waiting for the user
    if (last.kind === 'back' && projectId) return 'challenge'
    if (last.kind === 'reached') return 'happy'
  }
  const { fromHour: from, toHour: to } = o.settings
  const h = now.getHours()
  const awake = from === to || (from < to ? h >= from && h < to : h >= from || h < to)
  return !projectId && !awake ? 'sleep' : 'idle'
}

/** "Stay with it" with one click: the project's goal, six rounds. */
export const quickMandate = (projectId: string, goal: string): RunaMandateInput => ({ projectId, role: 'review', persona: '', tone: 'clear', goal, done: [], maxRounds: 6 })
export const stayWithIt = (projectId: string, goal: string) => act('runa.mandate.save', quickMandate(projectId, goal))

// Which project the task form opens with (from the project's panel or chat)
let wanted: string | null = null
export const wantTask = (projectId: string): void => void (wanted = projectId)
export function takeWantedTask(): string | null {
  const w = wanted
  wanted = null
  return w
}

/** Projects in which the user has said "thanks, that is enough": since when. */
export function useSentAway(projectId: string): [string | null, () => void] {
  const [all, setAll] = usePref<Record<string, string>>('runaSentAway', {})
  return [all[projectId] ?? null, () => setAll((prev) => ({ ...prev, [projectId]: new Date().toISOString() }))]
}
