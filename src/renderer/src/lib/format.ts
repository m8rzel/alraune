import type { HarnessId, ThreadStatus } from '@shared/types'

export function initials(name: string): string {
  const parts = name.replace(/[-_.]+/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

/** "jetzt", "4 Min.", "2 Std.", "gestern", "3 Tg." – wie im Design. */
export function relTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ''
  const s = Math.max(0, (Date.now() - t) / 1000)
  if (s < 60) return 'jetzt'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} Min.`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} Std.`
  const d = Math.floor(h / 24)
  if (d === 1) return 'gestern'
  if (d < 7) return `${d} Tg.`
  return new Date(iso).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })
}

/** "vor 2 m" für Tabellen. */
export function agoShort(iso: string | null | undefined): string {
  const r = relTime(iso)
  if (!r || r === 'jetzt' || r === 'gestern') return r
  return 'vor ' + r
}

export function dayLabel(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
  const sameDay = d.toDateString() === now.toDateString()
  const y = new Date(now)
  y.setDate(now.getDate() - 1)
  if (sameDay) return `Heute um ${time}`
  if (d.toDateString() === y.toDateString()) return `Gestern um ${time}`
  return `${d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long' })} um ${time}`
}

export const HARNESS_STYLE: Record<HarnessId, { bg: string; fg: string; bar: string; ini: string }> = {
  'claude-code': { bg: '#F8E6DF', fg: '#9A4A2E', bar: '#C96A4A', ini: 'CC' },
  codex: { bg: '#E3F1EA', fg: '#2E6B4C', bar: '#3A7D5C', ini: 'CX' },
  gemini: { bg: '#E5ECFB', fg: '#3559B8', bar: '#3559B8', ini: 'GE' },
  opencode: { bg: '#ECE8FB', fg: '#5B46C2', bar: '#5B46C2', ini: 'OC' }
}

export function harnessStyle(id: string): { bg: string; fg: string; bar: string; ini: string } {
  return HARNESS_STYLE[id as HarnessId] ?? { bg: '#EEEDEA', fg: '#4A4945', bar: '#6B6A66', ini: id.slice(0, 2).toUpperCase() }
}

/** Projektfarben-Paare aus dem Design (Hintergrund hell, Schrift kräftig). */
export const PROJECT_COLORS = ['#B8433A', '#5B46C2', '#3559B8', '#B5611E', '#2E7D57', '#A8357E', '#4A4945']

export function projectTint(color: string | null | undefined): { bg: string; fg: string } {
  const c = color && /^#|^rgb|^hsl/.test(color) ? color : '#B8433A'
  return { bg: `color-mix(in srgb, ${c} 15%, white)`, fg: c }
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
export const GROUP_LABELS: Record<StatusGroup, string> = {
  needs: 'Braucht dich',
  running: 'In Bearbeitung',
  review: 'Review bereit',
  reminder: 'Erinnerung gesetzt',
  done: 'Gelöst'
}

export const STATUS_CHIP: Record<ThreadStatus, { bg: string; fg: string }> = {
  needs_you: { bg: '#FCEFD9', fg: '#92520F' },
  failed: { bg: '#FBE3E1', fg: '#A33A31' },
  queued: { bg: '#F3F1EC', fg: '#4A4945' },
  running: { bg: '#F3F1EC', fg: '#4A4945' },
  stopped: { bg: '#F3F1EC', fg: '#6B6A66' },
  review: { bg: '#EDE8FB', fg: '#5B46C2' },
  reminder: { bg: '#E5ECFB', fg: '#3559B8' },
  done: { bg: '#E3F1EA', fg: '#2E6B4C' }
}

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(' ')
}
