// Shared by Runa's view, the panel and the chat: labels, state of her mandates, mood of the figure.
import type { RunaMandate, RunaMandateInput, RunaOverview, RunaRights, RunaRole, RunaTone } from '@shared/api/runa'
import { t } from '@shared/i18n'
import { act, useApi } from '../../lib/api'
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
  if (m.status === 'waiting') return { label: t('Needs you'), leaf: 'wait' }
  if (m.status === 'reached') return { label: t('Goal reached'), leaf: 'done' }
  if (m.status === 'paused') return { label: t('Paused'), leaf: 'calm' }
  return { label: m.round ? t('Round {round} of {max}', { round: m.round, max: m.maxRounds }) : t('Stays with it'), leaf: 'calm' }
}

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

/** "Stay with it" with one click: the project's goal, hands work back, six rounds. */
export const quickMandate = (projectId: string, goal: string): RunaMandateInput => ({ projectId, role: 'review', persona: '', tone: 'clear', goal, done: [], rights: 'nudge', maxRounds: 6 })
export const stayWithIt = (projectId: string, goal: string) => act('runa.mandate.save', quickMandate(projectId, goal))

// Which project the task form opens with (from the project's panel or chat)
let wanted: string | null = null
export const wantTask = (projectId: string): void => void (wanted = projectId)
export function takeWantedTask(): string | null {
  const w = wanted
  wanted = null
  return w
}
