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
  return HARNESS_STYLE[id as HarnessId] ?? { bg: ld('#EEEDEA', 'rgba(255,255,255,0.08)'), fg: ld('#4A4945', '#C4C2BA'), bar: '#6B6A66', ini: id.slice(0, 2).toUpperCase() }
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
export const GROUP_LABELS: Record<StatusGroup, string> = {
  needs: 'Braucht dich',
  running: 'In Bearbeitung',
  review: 'Review bereit',
  reminder: 'Erinnerung gesetzt',
  done: 'Gelöst'
}

export const STATUS_CHIP: Record<ThreadStatus, { bg: string; fg: string }> = {
  needs_you: { bg: ld('#FCEFD9', 'rgba(224,182,92,0.16)'), fg: ld('#92520F', '#E0B65C') },
  failed: { bg: ld('#FBE3E1', 'rgba(229,134,122,0.16)'), fg: ld('#A33A31', '#E5867A') },
  queued: { bg: 'var(--c-hover)', fg: 'var(--c-text2)' },
  running: { bg: 'var(--c-hover)', fg: 'var(--c-text2)' },
  stopped: { bg: 'var(--c-hover)', fg: 'var(--c-muted)' },
  review: { bg: ld('#EDE8FB', 'rgba(167,150,240,0.16)'), fg: ld('#5B46C2', '#B5A8F2') },
  reminder: { bg: ld('#E5ECFB', 'rgba(138,168,240,0.16)'), fg: ld('#3559B8', '#9DB6F2') },
  done: { bg: ld('#E3F1EA', 'rgba(124,195,154,0.15)'), fg: ld('#2E6B4C', '#8FD0AB') }
}

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(' ')
}

/** Geschätzte Kontextkosten, z. B. „~126 Token“ oder „~1,2k Token“. */
export const tokenText = (n: number): string => (n >= 1000 ? `~${(n / 1000).toFixed(n >= 10_000 ? 0 : 1).replace('.', ',')}k Token` : `~${n} Token`)
