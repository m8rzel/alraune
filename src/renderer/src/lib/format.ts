import type { HarnessId, ThreadStatus } from '@shared/types'
import { localeTag, t } from '@shared/i18n'

export function initials(name: string): string {
  // nur Buchstaben und Ziffern zählen – „Kundenportal (Kopie)“ wird „KK“, nicht „K(“
  const parts = name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

/** "jetzt", "4 Min.", "2 Std.", "gestern", "3 Tg." – wie im Design. */
export function relTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const time = new Date(iso).getTime()
  if (Number.isNaN(time)) return ''
  const s = Math.max(0, (Date.now() - time) / 1000)
  if (s < 60) return t('now')
  const m = Math.floor(s / 60)
  if (m < 60) return t('{n} min', { n: m })
  const h = Math.floor(m / 60)
  if (h < 24) return t('{n} hr', { n: h })
  const d = Math.floor(h / 24)
  if (d === 1) return t('yesterday')
  if (d < 7) return t('{n} d', { n: d })
  return new Date(iso).toLocaleDateString(localeTag(), { day: 'numeric', month: 'short' })
}

/** "vor 2 m" für Tabellen. */
export function agoShort(iso: string | null | undefined): string {
  const r = relTime(iso)
  if (!r || r === t('now') || r === t('yesterday')) return r
  return t('{time} ago', { time: r })
}

export function dayLabel(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const time = d.toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })
  const sameDay = d.toDateString() === now.toDateString()
  const y = new Date(now)
  y.setDate(now.getDate() - 1)
  if (sameDay) return t('Today at {time}', { time })
  if (d.toDateString() === y.toDateString()) return t('Yesterday at {time}', { time })
  return t('{date} at {time}', { date: d.toLocaleDateString(localeTag(), { day: 'numeric', month: 'long' }), time })
}

/** light-dark(): gilt je nach color-scheme (Hell/Dunkel), siehe styles.css. */
export const ld = (light: string, dark: string): string => `light-dark(${light}, ${dark})`

export const HARNESS_STYLE: Record<HarnessId, { bg: string; fg: string; bar: string; ini: string }> = {
  'claude-code': { bg: ld('#F8E6DF', 'rgba(217,119,87,0.18)'), fg: ld('#9A4A2E', '#E8A58A'), bar: '#C96A4A', ini: 'CC' },
  codex: { bg: ld('#E3F1EA', 'rgba(124,195,154,0.16)'), fg: ld('#2E6B4C', '#8FD0AB'), bar: '#3A7D5C', ini: 'CX' },
  gemini: { bg: ld('#E5ECFB', 'rgba(138,168,240,0.16)'), fg: ld('#3559B8', '#9DB6F2'), bar: '#3559B8', ini: 'GE' },
  opencode: { bg: ld('#ECE8FB', 'rgba(167,150,240,0.16)'), fg: ld('#5B46C2', '#B5A8F2'), bar: '#5B46C2', ini: 'OC' },
  grok: { bg: ld('#ECECEA', 'rgba(255,255,255,0.10)'), fg: ld('#1F1F1D', '#E4E3DE'), bar: '#3A3A37', ini: 'GK' }
}

export function harnessStyle(id: string): { bg: string; fg: string; bar: string; ini: string } {
  return HARNESS_STYLE[id as HarnessId] ?? { bg: 'var(--c-raised2)', fg: 'var(--c-text2)', bar: 'var(--c-muted)', ini: id.slice(0, 2).toUpperCase() }
}

/** Projektfarben-Paare aus dem Design (Hintergrund hell, Schrift kräftig). */
export const PROJECT_COLORS = ['#B8433A', '#5B46C2', '#3559B8', '#B5611E', '#2E7D57', '#A8357E', '#4A4945']

export function projectTint(color: string | null | undefined): { bg: string; fg: string } {
  const c = color && /^#|^rgb|^hsl/.test(color) ? color : '#B8433A'
  return { bg: `color-mix(in srgb, ${c} 16%, var(--c-bg))`, fg: ld(c, `color-mix(in srgb, ${c} 55%, white)`) }
}

export type StatusGroup = 'needs' | 'running' | 'review' | 'reminder' | 'done'
export const STATUS_GROUP: Record<ThreadStatus, StatusGroup> = {
  needs_you: 'needs',
  failed: 'needs',
  queued: 'running',
  running: 'running',
  stopped: 'running',
  review: 'review',
  reminder: 'reminder',
  done: 'done'
}
/**
 * Labels kept in English; every read translates with t(), so the text follows the app language and t() never runs
 * at import time. Use for module-level label tables that are shown in the UI.
 */
export function translatedLabels<K extends string>(src: Record<K, string>, context?: string): Record<K, string> {
  const out = {} as Record<K, string>
  for (const k of Object.keys(src) as K[]) Object.defineProperty(out, k, { get: () => t(src[k], undefined, context), enumerable: true })
  return out
}

export const GROUP_LABELS: Record<StatusGroup, string> = translatedLabels({
  needs: 'Needs you',
  running: 'In progress',
  review: 'Ready for review',
  reminder: 'Reminder set',
  done: 'Resolved'
})

export const STATUS_CHIP: Record<ThreadStatus, { bg: string; fg: string }> = {
  needs_you: { bg: 'var(--c-warn-bg2)', fg: 'var(--c-warn)' },
  failed: { bg: 'var(--c-danger-bg2)', fg: 'var(--c-danger)' },
  queued: { bg: 'var(--c-hover)', fg: 'var(--c-text2)' },
  running: { bg: 'var(--c-hover)', fg: 'var(--c-text2)' },
  stopped: { bg: 'var(--c-hover)', fg: 'var(--c-muted)' },
  review: { bg: ld('#EDE8FB', 'rgba(167,150,240,0.16)'), fg: ld('#5B46C2', '#B5A8F2') },
  reminder: { bg: ld('#E5ECFB', 'rgba(138,168,240,0.16)'), fg: ld('#3559B8', '#9DB6F2') },
  done: { bg: 'var(--c-ok-bg)', fg: 'var(--c-ok)' }
}

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(' ')
}

/** Geschätzte Kontextkosten, z. B. „~126 Token“ oder „~1,2k Token“. */
export const tokenText = (n: number): string => {
  if (n < 1000) return t('~{n} tokens', { n })
  const digits = n >= 10_000 ? 0 : 1
  return t('~{n}k tokens', { n: (n / 1000).toLocaleString(localeTag(), { minimumFractionDigits: digits, maximumFractionDigits: digits }) })
}
