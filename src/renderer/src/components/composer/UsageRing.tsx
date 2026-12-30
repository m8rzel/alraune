// Usage ring in the composer footer: highest real fill level of the chosen plan, tooltip with all windows
// and reset time. Only what the CLI itself reports (quota.list) – nothing estimated.
import { useRef, useState } from 'react'
import type { HarnessQuota } from '@shared/api/phase2'
import { HARNESS_LABELS, type HarnessId } from '@shared/types'
import { Popover } from '../Menu'
import { localeTag, t } from '@shared/i18n'

function untilText(iso: string | null): string | null {
  if (!iso) return null
  const ms = new Date(iso).getTime() - Date.now()
  const at = new Date(iso).toLocaleString(localeTag(), { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  if (Number.isNaN(ms)) return null
  if (ms <= 0) return t('reset ({at})', { at })
  const m = Math.round(ms / 60000)
  if (m < 60) return t('resets in {n} min ({at})', { n: m, at })
  if (m < 48 * 60) return t('resets in {h} hr {m} min ({at})', { h: Math.floor(m / 60), m: m % 60, at })
  return t('resets in {n} days ({at})', { n: Math.round(m / 1440), at })
}

/** Time of the reading, with the day if it is not from today. */
function readAt(iso: string): string {
  const at = new Date(iso)
  const today = at.toDateString() === new Date().toDateString()
  return at.toLocaleString(localeTag(), { ...(today ? {} : { weekday: 'short', day: '2-digit', month: '2-digit' }), hour: '2-digit', minute: '2-digit' })
}

/** Highest reported fill level in percent; null = unknown (nothing estimated). */
export function quotaPercent(quota: HarnessQuota | undefined): number | null {
  const known = (quota?.windows ?? []).filter((w) => typeof w.usedPercent === 'number')
  return quota?.status === 'limited' ? 100 : known.length ? Math.max(...known.map((w) => w.usedPercent as number)) : null
}

/** Color for the fill level; fallback for "unknown". */
export function quotaColor(pct: number | null, fallback = 'var(--c-faint)'): string {
  return pct === null ? fallback : pct >= 90 ? 'var(--c-err)' : pct >= 70 ? 'var(--c-wait)' : 'var(--c-text2)'
}

export function UsageRing({ harness, quota, plan, account }: { harness: HarnessId; quota: HarnessQuota | undefined; plan?: string | null; /** Name of the account, only with several */ account?: string }) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const pct = quotaPercent(quota)
  const color = quotaColor(pct)
  const r = 8
  const c = 2 * Math.PI * r
  const summary = pct === null ? t('Usage level unknown') : t('{pct} % used', { pct: Math.round(pct) })
  return (
    <>
      <button
        ref={ref}
        aria-label={t('Usage {harness}: {summary}', { harness: HARNESS_LABELS[harness], summary })}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen((v) => !v)}
        className="flex h-8 w-8 flex-none items-center justify-center rounded-lg hover:bg-hover"
      >
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" strokeWidth="2.4" aria-hidden>
          {/* Unknown fill level: calm, full ring – dashed it looked like a loading spinner */}
          <circle cx="10" cy="10" r={r} stroke="var(--c-line2)" opacity={pct === null ? 0.7 : 1} />
          {pct !== null && <circle cx="10" cy="10" r={r} stroke={color} strokeLinecap="round" strokeDasharray={`${(c * Math.max(3, pct)) / 100} ${c}`} transform="rotate(-90 10 10)" />}
        </svg>
      </button>
      {open && ref.current && (
        <Popover anchor={{ rect: ref.current.getBoundingClientRect() }} onClose={() => setOpen(false)} placement="top-end" role="tooltip" className="pointer-events-none w-[270px] px-3.5 py-3">
          <div className="flex flex-col gap-2 text-[13px]">
            <div className="flex items-baseline gap-2">
              <b className="font-medium">{HARNESS_LABELS[harness]}</b>
              <span className="text-xs text-muted">{[account, plan ?? quota?.plan].filter(Boolean).join(' · ')}</span>
            </div>
            {quota?.status === 'limited' && <div className="text-xs text-danger">{quota.limitedUntil ? t('At the limit – {until}', { until: untilText(quota.limitedUntil) }) : t('At the limit')}</div>}
            {pct === null && !quota?.windows.length && <div className="text-xs text-muted">{t('The CLI reports no usage levels. Runs this week: {runs}.', { runs: quota?.week.runs ?? 0 })}</div>}
            {(quota?.windows ?? []).map((w) => (
              <div key={w.label} className="flex flex-col gap-1">
                <div className="flex text-xs">
                  <span className="text-text2">{w.label}</span>
                  <span className="ml-auto font-medium">{w.usedPercent === null ? t('unknown') : `${Math.round(w.usedPercent)} %`}</span>
                </div>
                {w.usedPercent !== null && (
                  <span className="h-1 overflow-hidden rounded-full bg-line">
                    <span className="block h-1 rounded-full" style={{ width: `${Math.max(2, w.usedPercent)}%`, background: quotaColor(w.usedPercent) }} />
                  </span>
                )}
                {untilText(w.resetsAt) && <span className="text-[11.5px] text-muted">{untilText(w.resetsAt)}</span>}
              </div>
            ))}
            {quota?.observedAt && <div className="text-[11px] text-faint">{t('As of {time}', { time: readAt(quota.observedAt) })}</div>}
          </div>
        </Popover>
      )}
    </>
  )
}
