// Anzeige-Helfer: Zeiten, Status, Harness-Kürzel.
import type { HarnessId, ThreadStatus } from '@/api/contract'

export const HARNESS_META: Record<HarnessId, { label: string; short: string; color: string }> = {
  'claude-code': { label: 'Claude Code', short: 'C', color: '#c96442' },
  codex: { label: 'Codex', short: 'Cx', color: '#26262b' },
  gemini: { label: 'Gemini', short: 'G', color: '#3e63ff' },
  opencode: { label: 'OpenCode', short: 'OC', color: '#5f5f67' },
  grok: { label: 'Grok', short: 'X', color: '#111113' },
}

export const HARNESS_ORDER: HarnessId[] = ['claude-code', 'codex', 'gemini', 'opencode', 'grok']

/** Aufwand-Stufen je Harness wie im Desktop (src/shared/api/phase2.ts, HARNESS_EFFORTS). */
export const HARNESS_EFFORTS: Record<HarnessId, string[]> = {
  'claude-code': ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max'],
  gemini: [],
  opencode: ['low', 'medium', 'high'],
  grok: ['low', 'medium', 'high'],
}

export const EFFORT_LABELS: Record<string, string> = { low: 'Niedrig', medium: 'Mittel', high: 'Hoch', xhigh: 'Sehr hoch', max: 'Maximum' }

export const effortLabel = (e: string | null | undefined) => (e ? (EFFORT_LABELS[e] ?? e) : 'Standard')

export const harnessMeta = (id: string) => HARNESS_META[id as HarnessId] ?? { label: id, short: id.slice(0, 2).toUpperCase(), color: '#5f5f67' }

export type DotKind = 'run' | 'wait' | 'off' | 'err'

export function statusDot(s: ThreadStatus): DotKind {
  if (s === 'running' || s === 'queued') return 'run'
  if (s === 'needs_you' || s === 'review' || s === 'reminder') return 'wait'
  if (s === 'failed') return 'err'
  return 'off'
}

export const needsYou = (s: ThreadStatus) => s === 'needs_you' || s === 'review'

/** „gerade“, „12 Min.“, „3 Std.“, „gestern“, „4 Tage“. */
export function relTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  if (min < 1) return 'gerade'
  if (min < 60) return `${min} Min.`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} Std.`
  const d = Math.round(h / 24)
  if (d === 1) return 'gestern'
  if (d < 7) return `${d} Tage`
  const w = Math.round(d / 7)
  return w === 1 ? '1 Woche' : `${w} Wochen`
}

export function greeting(name: string): string {
  const h = new Date().getHours()
  const base = h < 5 ? 'Gute Nacht' : h < 11 ? 'Guten Morgen' : h < 18 ? 'Guten Tag' : 'Guten Abend'
  return name.trim() ? `${base}, ${name.trim()}.` : `${base}.`
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
