// Harness- und Anbieter-Logos in einheitlicher Kachel, mit Name und Status.
// Symbole aus den Icon-Paketen (siehe lib/brand-icons.ts und docs/MARKEN.md); ohne Symbol: Initialen-Kachel.
import type React from 'react'
import { useId } from 'react'
import { Sparkles } from 'lucide-react'
import type { HarnessQuota } from '@shared/api/phase2'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { harnessPickability } from '@shared/harness-pick'
import { BRAND_ICONS, type BrandIcon } from '../lib/brand-icons'
import { cx, harnessStyle, ld } from '../lib/format'

/** Füllfarbe einfarbiger Symbole: fast schwarze Marken in Textfarbe, sonst Markenfarbe (im Dunkeln etwas heller). */
function monoFill(icon: BrandIcon): string {
  const h = icon.hex.replace('#', '')
  const lum = (parseInt(h.slice(0, 2), 16) + parseInt(h.slice(2, 4), 16) + parseInt(h.slice(4, 6), 16)) / 3
  if (lum < 60) return 'var(--c-ink)'
  return ld(icon.hex, `color-mix(in srgb, ${icon.hex} 75%, white)`)
}

/** Nur das Symbol als SVG (Markup statisch aus brand-icons.ts, kein Fremdinhalt). */
export function BrandSvg({ id, size, className }: { id: string; size: number; className?: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const icon = BRAND_ICONS[id]
  if (!icon) return null
  // Verlaufs-IDs je Instanz eindeutig (doppelte IDs im DOM: Chromium nähme die erste, auch aus verborgenen Zweigen)
  const inner = icon.inner.includes('id="') ? icon.inner.replace(/(id="|url\(#)(ld-[a-z0-9-]+)/g, `$1$2-${uid}`) : icon.inner
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden
      className={cx('flex-none', className)}
      fill={icon.kind === 'mono' ? monoFill(icon) : undefined}
      // lobe-icons sind mit evenodd gezeichnet, simple-icons mit der Standardregel
      fillRule={icon.source.startsWith('@lobehub') ? 'evenodd' : undefined}
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  )
}

/** Anbieter-Symbol zu einem Modellnamen (z. B. „openrouter/…“, „gpt-5“, „grok-4.6“), sonst null. */
export function modelBrand(model: string): string | null {
  const m = model.toLowerCase()
  const prefix = m.includes('/') ? m.split('/')[0] : ''
  if (prefix === 'openrouter') return 'openrouter'
  if (prefix === 'ollama') return 'ollama'
  if (prefix === 'xai' || /(^|\/)grok/.test(m)) return 'grok'
  if (prefix === 'anthropic' || /(^|\/)(claude|opus|sonnet|haiku)/.test(m)) return 'claude'
  if (prefix === 'google' || /(^|\/)gemini/.test(m)) return 'gemini'
  if (prefix === 'openai' || /(^|\/)(gpt|o\d|codex)/.test(m)) return 'openai'
  return null
}

export function harnessName(id: string): string {
  if (id === 'ollama') return 'Ollama'
  if (!(id in HARNESS_LABELS) && BRAND_ICONS[id]) return BRAND_ICONS[id].title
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
        data-harness-logo={harness}
        title={title ?? harnessName(harness)}
        aria-hidden={title ? undefined : true}
        className={cx('flex flex-none items-center justify-center font-bold tracking-[-0.02em]', className)}
        style={{ width: size, height: size, borderRadius: radius, background: s.bg, color: s.fg, fontSize: Math.max(8, Math.round(size * 0.4)) }}
      >
        {s.ini}
      </span>
    )
  }
  const svg = <BrandSvg id={harness} size={plain ? size : Math.round(size * 0.64)} />
  if (plain)
    return (
      <span data-harness-logo={harness} title={title ?? icon.title} className={cx('flex flex-none', className)}>
        {svg}
      </span>
    )
  return (
    <span
      data-harness-logo={harness}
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

/** „Angemeldet“ nur, wenn die CLI einen Login meldet; ohne Login-Pflicht (z. B. OpenCode mit lokalen Modellen) heißt es „Bereit“. */
export function harnessStateLabel(info: HarnessInfo | undefined, state: HarnessState): string {
  return state === 'connected' && info?.loggedIn === null ? 'Bereit' : HARNESS_STATE_LABEL[state]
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
        <span className="label-mono truncate text-[14px] text-ink">{harnessName(harness)}</span>
        {(showState || sub) && (
          <span className="flex items-center gap-1.5 truncate text-xs text-muted">
            {showState && info && <HarnessStateDot state={state} />}
            {showState && info ? harnessStateLabel(info, state) : null}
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
  strict,
  exclude = []
}: {
  value: string
  onChange: (v: string) => void
  list: HarnessInfo[] | undefined
  autoLabel?: string
  /** Auch nicht verbundene wählbar (z. B. für Regeln). */
  allowUnavailable?: boolean
  /** Auch nicht angemeldete sperren (z. B. Koordinator: dort gibt es keine Login-Karte vor dem Lauf). */
  strict?: boolean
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
            <span className="flex h-5 w-5 items-center justify-center rounded-[5px] border border-line bg-raised text-muted">
              <Sparkles size={11} strokeWidth={2} />
            </span>
            {autoLabel}
          </>,
          false
        )}
      {ids.map((id) => {
        const info = list?.find((h) => h.id === id)
        const st = harnessState(info)
        // Gesperrt nur, was nicht installiert ist. Nicht angemeldet bleibt wählbar (Login-Karte erscheint),
        // Erkennungsfehler ebenso (mit Hinweis) – der Lauf zeigt, ob es klappt.
        const pick = harnessPickability(id as HarnessId, info)
        const unavailable = strict ? !pick.pickable : st === 'not_installed'
        return chip(
          id,
          <>
            <HarnessLogo harness={id} size={20} />
            {harnessName(id)}
            {info && st !== 'connected' && <HarnessStateDot state={st} />}
          </>,
          unavailable && !allowUnavailable,
          info ? [harnessStateLabel(info, st), pick.hint ?? pick.warning].filter(Boolean).join(' – ') : undefined
        )
      })}
    </div>
  )
}
