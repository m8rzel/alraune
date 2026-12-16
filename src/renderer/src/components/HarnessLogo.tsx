// Harness-Logos (simple-icons, CC0) in einheitlicher Kachel, mit Name und Status.
// Ohne Symbol (z. B. Codex/OpenAI, nicht in simple-icons): die bisherige Initialen-Kachel.
import type React from 'react'
import type { HarnessQuota } from '@shared/api/phase2'
import type { HarnessInfo } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { BRAND_ICONS } from '../lib/brand-icons'
import { cx, harnessStyle, ld } from '../lib/format'

/** Markenfarbe je Symbol, im Dunkeln aufgehellt bzw. Textfarbe bei schwarzen Marken. */
const ICON_COLOR: Record<string, string> = {
  'claude-code': ld('#D97757', '#E08A6D'),
  claude: ld('#D97757', '#E08A6D'),
  gemini: ld('#7B61B0', '#B4A2E0'),
  opencode: 'var(--c-ink)',
  ollama: 'var(--c-ink)'
}

export function harnessName(id: string): string {
  if (id === 'ollama') return 'Ollama'
  return HARNESS_LABELS[id as keyof typeof HARNESS_LABELS] ?? id
}

/** Logo-Kachel; size = Kantenlänge in px. plain = nur das Symbol ohne Kachel. */
export function HarnessLogo({ harness, size = 20, plain, className, title }: { harness: string; size?: number; plain?: boolean; className?: string; title?: string }) {
  const icon = BRAND_ICONS[harness]
  const radius = Math.max(4, Math.round(size * 0.26))
  if (!icon) {
    const s = harnessStyle(harness)
    return (
      <span
        title={title ?? harnessName(harness)}
        aria-hidden={title ? undefined : true}
        className={cx('flex flex-none items-center justify-center font-bold tracking-[-0.02em]', className)}
        style={{ width: size, height: size, borderRadius: radius, background: s.bg, color: s.fg, fontSize: Math.max(8, Math.round(size * 0.4)) }}
      >
        {s.ini}
      </span>
    )
  }
  const svg = (
    <svg viewBox="0 0 24 24" width={plain ? size : Math.round(size * 0.64)} height={plain ? size : Math.round(size * 0.64)} aria-hidden fill={ICON_COLOR[harness] ?? 'var(--c-ink)'}>
      <path d={icon.path} />
    </svg>
  )
  if (plain)
    return (
      <span title={title ?? icon.title} className={cx('flex flex-none', className)}>
        {svg}
      </span>
    )
  return (
    <span
      title={title ?? harnessName(harness)}
      className={cx('flex flex-none items-center justify-center border border-line bg-raised', className)}
      style={{ width: size, height: size, borderRadius: radius }}
    >
      {svg}
    </span>
  )
}

export type HarnessState = 'connected' | 'limited' | 'not_logged_in' | 'not_installed' | 'error' | 'unknown'

export function harnessState(info: HarnessInfo | undefined, quota?: HarnessQuota): HarnessState {
  if (!info) return 'unknown'
  if (info.status === 'connected' && quota?.status === 'limited') return 'limited'
  return info.status
}

export const HARNESS_STATE_LABEL: Record<HarnessState, string> = {
  connected: 'Angemeldet',
  limited: 'Limit erreicht',
  not_logged_in: 'Nicht angemeldet',
  not_installed: 'Nicht installiert',
  error: 'Fehler',
  unknown: 'Status unbekannt'
}

const STATE_DOT: Record<HarnessState, string> = {
  connected: 'bg-[#2E7D57]',
  limited: 'bg-[#D97706]',
  not_logged_in: 'bg-[#D97706]',
  not_installed: 'bg-faint',
  error: 'bg-[#C0392B]',
  unknown: 'bg-faint'
}

export function HarnessStateDot({ state, className }: { state: HarnessState; className?: string }) {
  return <span title={HARNESS_STATE_LABEL[state]} className={cx('inline-block h-[7px] w-[7px] flex-none rounded-full', STATE_DOT[state], className)} />
}

/** Logo + Name (+ optional Status) in einer Zeile. */
export function HarnessIdentity({
  harness,
  info,
  quota,
  size = 20,
  showState = true,
  sub,
  className
}: {
  harness: string
  info?: HarnessInfo
  quota?: HarnessQuota
  size?: number
  showState?: boolean
  sub?: string
  className?: string
}) {
  const state = harnessState(info, quota)
  return (
    <span className={cx('flex min-w-0 items-center gap-2', className)}>
      <HarnessLogo harness={harness} size={size} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[14px] text-ink">{harnessName(harness)}</span>
        {(showState || sub) && (
          <span className="flex items-center gap-1.5 truncate text-xs text-muted">
            {showState && info && <HarnessStateDot state={state} />}
            {showState && info ? HARNESS_STATE_LABEL[state] : null}
            {sub ? (showState && info ? ' · ' : '') + sub : null}
          </span>
        )}
      </span>
    </span>
  )
}

/**
 * Harness-Auswahl als Logo-Chips (statt <select>), mit Statuspunkt.
 * autoLabel gesetzt = zusätzlicher Chip „Automatisch“ (Wert '').
 */
export function HarnessChoice({
  value,
  onChange,
  list,
  autoLabel,
  allowUnavailable,
  exclude = []
}: {
  value: string
  onChange: (v: string) => void
  list: HarnessInfo[] | undefined
  autoLabel?: string
  /** Auch nicht verbundene wählbar (z. B. für Regeln). */
  allowUnavailable?: boolean
  exclude?: string[]
}) {
  const ids = (list?.map((h) => h.id) ?? Object.keys(HARNESS_LABELS)).filter((id) => !exclude.includes(id))
  const chip = (id: string, content: React.ReactNode, disabled: boolean, title?: string) => (
    <button
      key={id || 'auto'}
      type="button"
      role="radio"
      aria-checked={value === id}
      disabled={disabled}
      title={title}
      onClick={() => onChange(id)}
      className={cx(
        'flex h-[34px] items-center gap-1.5 rounded-[9px] border pr-2.5 pl-1.5 text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-45',
        value === id ? 'border-ink bg-hover text-ink' : 'border-line2 bg-surface text-text2 hover:bg-hover hover:text-ink'
      )}
    >
      {content}
    </button>
  )
  return (
    <div role="radiogroup" className="flex flex-wrap gap-1.5">
      {autoLabel !== undefined &&
        chip(
          '',
          <>
            <span className="flex h-5 w-5 items-center justify-center rounded-[5px] border border-line bg-raised text-[10px] font-semibold text-muted">A</span>
            {autoLabel}
          </>,
          false
        )}
      {ids.map((id) => {
        const info = list?.find((h) => h.id === id)
        const st = harnessState(info)
        const unavailable = !!info && st !== 'connected' && st !== 'not_logged_in'
        return chip(
          id,
          <>
            <HarnessLogo harness={id} size={20} />
            {harnessName(id)}
            {info && st !== 'connected' && <HarnessStateDot state={st} />}
          </>,
          unavailable && !allowUnavailable,
          info ? HARNESS_STATE_LABEL[st] : undefined
        )
      })}
    </div>
  )
}
