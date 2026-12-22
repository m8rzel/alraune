// Display helpers: times, status, harness abbreviations.
import type { HarnessId, Thread, ThreadStatus } from '@/api/contract'
import { t, tn } from '@/i18n'

export const HARNESS_META: Record<HarnessId, { label: string; short: string; color: string }> = {
  'claude-code': { label: 'Claude Code', short: 'C', color: '#c96442' },
  codex: { label: 'Codex', short: 'Cx', color: '#26262b' },
  gemini: { label: 'Gemini', short: 'G', color: '#3e63ff' },
  opencode: { label: 'OpenCode', short: 'OC', color: '#5f5f67' },
  grok: { label: 'Grok', short: 'X', color: '#111113' },
}

export const HARNESS_ORDER: HarnessId[] = ['claude-code', 'codex', 'gemini', 'opencode', 'grok']

/** Effort levels per harness as on the desktop (src/shared/api/phase2.ts, HARNESS_EFFORTS). */
export const HARNESS_EFFORTS: Record<HarnessId, string[]> = {
  'claude-code': ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max'],
  gemini: [],
  opencode: ['low', 'medium', 'high'],
  grok: ['low', 'medium', 'high'],
}

/** English source text; shown through effortLabel(). */
export const EFFORT_LABELS: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Very high', max: 'Maximum' }

export const effortLabel = (e: string | null | undefined) => (e ? (EFFORT_LABELS[e] ? t(EFFORT_LABELS[e]) : e) : t('Default'))

export const harnessMeta = (id: string) => HARNESS_META[id as HarnessId] ?? { label: id, short: id.slice(0, 2).toUpperCase(), color: '#5f5f67' }

/**
 * run/wait/off/err: Verbindungs- und Connector-Status. Für Threads die Punkte wie auf dem Mac (lib/statusDots.ts):
 * busy = grau pulsierend (arbeitet), new = blau (Neues, noch nicht geöffnet), wait = bernstein (wartet auf dich oder
 * auf deine Prüfung), none = kein Punkt. „Auf anderem Gerät“ fehlt, weil der Thread-Vertrag lockedByDevice nicht kennt.
 */
export type DotKind = 'run' | 'wait' | 'off' | 'err' | 'busy' | 'new' | 'none'

/** Punkt einer Thread-Zeile, Bedeutung und Reihenfolge wie chatDot auf dem Mac. */
export function threadDot(th: Pick<Thread, 'status' | 'unread'>): DotKind {
  if (needsYou(th.status)) return 'wait'
  if (th.status === 'running' || th.status === 'queued') return 'busy'
  return th.unread ? 'new' : 'none'
}

export const needsYou = (s: ThreadStatus) => s === 'needs_you' || s === 'review'

function relParts(iso: string): { text: string; absolute: boolean } {
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
  if (min < 1) return { text: t('just now'), absolute: true }
  if (min < 60) return { text: t('{count} min', { count: min }), absolute: false }
  const h = Math.round(min / 60)
  if (h < 24) return { text: t('{count} h', { count: h }), absolute: false }
  const d = Math.round(h / 24)
  if (d === 1) return { text: t('yesterday'), absolute: true }
  if (d < 7) return { text: tn(d, '{count} day', '{count} days'), absolute: false }
  const w = Math.round(d / 7)
  return { text: tn(w, '{count} week', '{count} weeks'), absolute: false }
}

/** "just now", "12 min", "3 h", "yesterday", "4 days" (German: „gerade“, „12 Min.“, „3 Std.“, „gestern“, „4 Tage“). */
export function relTime(iso: string | null | undefined): string {
  return iso ? relParts(iso).text : ''
}

/** Like relTime, as a point in the past: "12 min ago", but "just now" and "yesterday" alone. */
export function relAgo(iso: string | null | undefined): string {
  if (!iso) return ''
  const r = relParts(iso)
  return r.absolute ? r.text : t('{time} ago', { time: r.text })
}

export function greeting(name: string): string {
  const h = new Date().getHours()
  const base = h < 5 ? t('Good night') : h < 11 ? t('Good morning') : h < 18 ? t('Good afternoon') : t('Good evening')
  return name.trim() ? t('{greeting}, {name}.', { greeting: base, name: name.trim() }) : t('{greeting}.', { greeting: base })
}

/** Markdown to plain text for copying and quoting (same rules as on the Mac, MessageActions.tsx). */
export function plainText(md: string): string {
  return md
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(^|[^*\w])[*_]([^*_\n]+)[*_](?=[^*\w]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .trim()
}

/** Quote for a reply into the input field, as on the Mac: one line, at most 200 characters. */
export function quoteFor(text: string): string {
  const plain = plainText(text).replace(/\s+/g, ' ').trim()
  const cut = plain.length > 200 ? `${plain.slice(0, 197).trimEnd()}…` : plain
  return `> ${cut}\n\n`
}
