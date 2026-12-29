// Agents as a neutral tile with initials, with name and status. On purpose no logos or brand colors of their makers,
// see docs/BRANDING.md. Services such as GitHub or Docker have a symbol (lib/brand-icons.ts).
import type React from 'react'
import { t } from '@shared/i18n'
import { Sparkles } from 'lucide-react'
import type { HarnessQuota } from '@shared/api/phase2'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { HARNESS_INITIALS, HARNESS_LABELS } from '@shared/types'
import { harnessPickability } from '@shared/harness-pick'
import { BRAND_ICONS, type BrandIcon } from '../lib/brand-icons'
import { modelBrandId } from '../lib/model-brand'
import { cx, ld } from '../lib/format'

/** Fill color of monochrome symbols: near-black brands in the text color, otherwise the brand color (a bit lighter in dark mode). */
function monoFill(icon: BrandIcon): string {
  const h = icon.hex.replace('#', '')
  const lum = (parseInt(h.slice(0, 2), 16) + parseInt(h.slice(2, 4), 16) + parseInt(h.slice(4, 6), 16)) / 3
  if (lum < 60) return 'var(--c-ink)'
  return ld(icon.hex, `color-mix(in srgb, ${icon.hex} 75%, white)`)
}

/** Only the symbol as SVG (markup static from brand-icons.ts, no third-party content). */
export function BrandSvg({ id, size, className }: { id: string; size: number; className?: string }) {
  const icon = BRAND_ICONS[id]
  if (!icon) return null
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden
      className={cx('flex-none', className)}
      fill={icon.kind === 'mono' ? monoFill(icon) : undefined}
      // lobe-icons are drawn with evenodd, simple-icons with the default rule
      fillRule={icon.source.startsWith('@lobehub') ? 'evenodd' : undefined}
      dangerouslySetInnerHTML={{ __html: icon.inner }}
    />
  )
}

export function harnessName(id: string): string {
  if (id === 'ollama') return 'Ollama'
  if (!(id in HARNESS_LABELS) && BRAND_ICONS[id]) return BRAND_ICONS[id].title
  return HARNESS_LABELS[id as keyof typeof HARNESS_LABELS] ?? id
}

/** Below this edge length two letters are no longer legible. */
const MIN_TILE = 16

/**
 * Neutral tile with the initials of the agent; services with a symbol (Ollama) show that instead. size = edge length in px.
 * The name usually stands next to it, so screen readers skip the tile; `title` gives it a name of its own where it stands alone.
 */
export function HarnessLogo({ harness, size = 20, className, title }: { harness: string; size?: number; className?: string; title?: string }) {
  const edge = Math.max(MIN_TILE, size)
  return (
    <span
      data-harness-logo={harness}
      title={title ?? harnessName(harness)}
      {...(title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true })}
      className={cx('flex flex-none items-center justify-center border border-line2 bg-raised2 font-display leading-none font-bold text-text2 select-none', className)}
      style={{ width: edge, height: edge, borderRadius: Math.max(4, Math.round(edge * 0.26)), fontSize: Math.max(8.5, edge * 0.42) }}
    >
      {BRAND_ICONS[harness] ? <BrandSvg id={harness} size={Math.round(edge * 0.64)} /> : (HARNESS_INITIALS[harness as HarnessId] ?? harness.slice(0, 2).toUpperCase())}
    </span>
  )
}

/** Mark in front of a model name: symbol of the service or initials of the agent (see lib/model-brand.ts). */
export function ModelMark({ model, harness }: { model: string; harness?: string | null }) {
  const id = modelBrandId(model, harness)
  if (!id) return <span className="w-4 flex-none" />
  return BRAND_ICONS[id] ? <BrandSvg id={id} size={13} className="mx-[1.5px]" /> : <HarnessLogo harness={id} size={MIN_TILE} />
}

export type HarnessState = 'connected' | 'limited' | 'not_logged_in' | 'not_installed' | 'error' | 'unknown'

export function harnessState(info: HarnessInfo | undefined, quota?: HarnessQuota): HarnessState {
  if (!info) return 'unknown'
  if (info.status === 'connected' && quota?.status === 'limited') return 'limited'
  return info.status
}

/** English source text; translate with t() where shown. */
export const HARNESS_STATE_LABEL: Record<HarnessState, string> = {
  connected: 'Signed in',
  limited: 'Limit reached',
  not_logged_in: 'Not signed in',
  not_installed: 'Not installed',
  error: 'Error',
  unknown: 'Status unknown'
}

/** "Logged in" only if the CLI reports a login; without a login requirement (e.g. OpenCode with local models) it says "Ready". */
export function harnessStateLabel(info: HarnessInfo | undefined, state: HarnessState): string {
  return state === 'connected' && info?.loggedIn === null ? t('Ready') : t(HARNESS_STATE_LABEL[state])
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
  return <span title={t(HARNESS_STATE_LABEL[state])} className={cx('inline-block h-[7px] w-[7px] flex-none rounded-full', STATE_DOT[state], className)} />
}

/** Initials + name (+ optional status) in one line. */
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
 * Harness selection as chips with initials (instead of <select>), with a status dot.
 * autoLabel set = additional chip "Automatic" (value '').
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
  /** Also selectable when not connected (e.g. for rules). */
  allowUnavailable?: boolean
  /** Also lock harnesses that aren't logged in (e.g. coordinator: there is no login card before the run there). */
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
        // Only what isn't installed is locked. Not logged in stays selectable (login card appears),
        // detection errors too (with a hint) – the run shows whether it works.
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
