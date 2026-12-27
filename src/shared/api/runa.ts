// Runa: the agent above all projects. She knows a project's goal, can be called into its chat for a second opinion and,
// with a mandate, looks again on her own until the goal is reached (src/main/runa/).
import type { HarnessId } from '../types'

export const RUNA_ROLES = ['review', 'product', 'design', 'customer'] as const
export type RunaRole = (typeof RUNA_ROLES)[number]
export const RUNA_TONES = ['gentle', 'clear', 'strict'] as const
export type RunaTone = (typeof RUNA_TONES)[number]
/** watch: only reports. nudge: hands work back to the coordinator. lead: also asks for the next step on her own. */
export const RUNA_RIGHTS = ['watch', 'nudge', 'lead'] as const
export type RunaRights = (typeof RUNA_RIGHTS)[number]
export const RUNA_INTERVALS = [15, 30, 60] as const

/** active: looks on her own. waiting: needs the user. paused: switched off by the user. reached: goal reached. */
export type RunaMandateStatus = 'active' | 'waiting' | 'paused' | 'reached'

export interface RunaMandate {
  projectId: string
  role: RunaRole
  /** Role in the user's own words, in addition to the preset. */
  persona: string
  tone: RunaTone
  goal: string
  /** It is only done when all of these are proven. */
  done: string[]
  rights: RunaRights
  maxRounds: number
  round: number
  status: RunaMandateStatus
  /** For each entry of `done`: proven at her last look. Empty = she has not judged it yet. */
  met: boolean[]
  /** What she needs or what came out last (one or two sentences). */
  note: string
  lastLookAt: string | null
  createdAt: string
  updatedAt: string
}

export type RunaMandateInput = Pick<RunaMandate, 'projectId' | 'role' | 'persona' | 'tone' | 'goal' | 'done' | 'maxRounds'> & {
  /** Without it the rights from the settings apply. */
  rights?: RunaRights
}

/** idle: looked, nothing new. The others: a model run or something she did. */
export type RunaLogKind = 'idle' | 'fine' | 'back' | 'ask' | 'reached' | 'next' | 'answer' | 'question' | 'limit' | 'error'

export interface RunaLogEntry {
  id: string
  /** null = conversation in Runa's own view, across all projects. */
  projectId: string | null
  kind: RunaLogKind
  text: string
  createdAt: string
}

export interface RunaSettings {
  intervalMinutes: number
  /** Hours of the day (local time) in which she looks on her own. */
  fromHour: number
  toHour: number
  /** Runs on her own per day; calling her by hand does not count. */
  maxRunsPerDay: number
  /** What she may do on her own, the same in every project. */
  rights: RunaRights
  /** Fixed harness for her reviews; null = a different one than the one that did the work, if available. */
  harness: HarnessId | null
  /** Model and effort for the fixed harness; null = its default, or the coordinator's choice if that runs on the same harness. */
  model: string | null
  effort: string | null
}

export const RUNA_DEFAULTS: RunaSettings = { intervalMinutes: 30, fromHour: 8, toHour: 22, maxRunsPerDay: 20, rights: 'nudge', harness: null, model: null, effort: null }

export interface RunaOverview {
  settings: RunaSettings
  mandates: RunaMandate[]
  /** Newest first, last 7 days. */
  log: RunaLogEntry[]
  /** Projects she is looking at right now ('*' = conversation across all projects). */
  busy: string[]
  /** null = no active mandate. */
  nextLookAt: string | null
  runsToday: number
}

/** What she knows about a project before anyone tells her. */
export interface RunaBrief {
  /** From the project's goal document; null = still the empty template. */
  goal: string | null
  milestones: { done: number; total: number }
  /** Latest question the user has answered in the project, with their answer. */
  decided: string | null
  mandate: RunaMandate | null
  /** Who does the work here and who checks it; the same one if there is no second harness. */
  heads: { builds: HarnessId; checks: HarnessId }
}

export type RunaVerdict = 'fine' | 'back' | 'ask' | 'reached'
export interface RunaObjection {
  text: string
  evidence: string
  /** She has raised it before and gives in: the coordinator's reason holds or it is done. */
  withdrawn?: boolean
}
/** meta.runa on a message in the project chat. */
export interface RunaMessageMeta {
  verdict: RunaVerdict
  headline: string
  text: string
  objections: RunaObjection[]
  /** What the coordinator should do (empty = nothing). */
  toCoordinator: string
  /** Already with the coordinator. */
  handedOver: boolean
  /** Suggested goal, if the project has none yet. */
  goalProposal: string
  goalSaved?: boolean
  role: RunaRole | null
  harness: HarnessId
  /** Called by the user (true) or on her own. */
  called: boolean
}

export interface RunaApi {
  'runa.overview': () => RunaOverview
  'runa.brief': (projectId: string) => RunaBrief
  /** Call Runa into the project chat. Without text she says what she thinks of the current state. */
  'runa.ask': (projectId: string, text?: string) => void
  /** Conversation in Runa's own view; she can pass tasks on to the coordinators of several projects. */
  'runa.tell': (text: string) => void
  /** Give Runa's message to the coordinator. */
  'runa.handOver': (messageId: string) => void
  /** Save her suggestion as the project's goal. */
  'runa.acceptGoal': (messageId: string) => void
  'runa.mandate.save': (input: RunaMandateInput) => RunaMandate
  /** Go on (rounds start again) or pause. */
  'runa.mandate.setActive': (projectId: string, active: boolean) => RunaMandate
  'runa.mandate.end': (projectId: string) => void
  'runa.stop': (projectId: string) => void
  'runa.settings.save': (patch: Partial<RunaSettings>) => RunaSettings
}

const MENTION = /(?<=^|[\s(„“"'])@runa(?![\p{L}\p{N}_])/giu

/** Every "@Runa" in a text; the input field and your own messages show it as a tag. */
export function runaMentions(text: string): { start: number; end: number }[] {
  return [...text.matchAll(MENTION)].map((m) => ({ start: m.index, end: m.index + m[0].length }))
}

/** "@Runa" anywhere in a message of the project chat. */
export const addressesRuna = (text: string): boolean => runaMentions(text).length > 0

export function runaMeta(meta: Record<string, unknown>): RunaMessageMeta | null {
  const r = meta.runa as Partial<RunaMessageMeta> | undefined
  return r && typeof r === 'object' && typeof r.verdict === 'string' && Array.isArray(r.objections) ? (r as RunaMessageMeta) : null
}
