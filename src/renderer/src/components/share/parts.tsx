// Gemeinsame Bausteine für Teilen, Abo und Organisation.
import { useState, type ReactNode } from 'react'
import { KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react'
import { cx } from '../../lib/format'
import { useStore } from '../../lib/store'
import { Button } from '../ui'
import { safetyGroups, usagePercent, usageTone } from './shareModel'
import { t } from '@shared/i18n'

/** Zeile wie in Speicherort & Schlüssel: im schmalen Container untereinander, breit nebeneinander. Eltern brauchen @container. */
export function SettingsRow({ label, hint, children, id }: { label: string; hint?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <div id={id} className="flex flex-col gap-3 border-b border-line-soft py-4 last:border-0 @[600px]:flex-row @[600px]:items-start @[600px]:gap-6">
      <div className="flex flex-none flex-col gap-0.5 @[600px]:w-[180px]">
        <span className="text-[14px] font-medium">{label}</span>
        {hint && <span className="text-[13px] leading-normal text-muted">{hint}</span>}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/** Hinweis, solange Speicherort und Schlüssel fehlen – mit Weg dorthin */
export function NeedsSetup({ what }: { what?: string }) {
  const s = useStore()
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl border border-line2 bg-raised p-4">
      <span className="flex items-center gap-2 text-[14px] font-medium">
        <KeyRound size={15} className="text-muted" /> {t('Set up storage and key first')}
      </span>
      <span className="text-[13px] leading-relaxed text-text2">
        {t('{what} needs a storage location (your own server or cloud) and your key. You set up both once in Settings.', { what: what ?? t('Sharing') })}
      </span>
      <Button size="sm" variant="primary" onClick={() => s.openSettings('sync')}>
        {t('Go to Storage & key')}
      </Button>
    </div>
  )
}

/** Sicherheitscode in Fünfergruppen, umbrechend */
export function SafetyCode({ code, className }: { code: string; className?: string }) {
  return (
    <span className={cx('flex flex-wrap gap-x-2.5 gap-y-1 font-mono text-[14px] tracking-wider text-ink', className)} aria-label={t('Safety code {code}', { code: safetyGroups(code).join(' ') })}>
      {safetyGroups(code).map((g, i) => (
        <span key={i}>{g}</span>
      ))}
    </span>
  )
}

/** Status des Sicherheitscodes; aufklappbar zum Vergleichen und Bestätigen */
export function SafetyStatus({ code, verified, onVerify }: { code: string | null; verified: boolean; onVerify?: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!code) return <span className="text-[12px] text-muted">{t('No safety code yet')}</span>
  if (verified)
    return (
      <span className="flex items-center gap-1 text-[12px] text-ok">
        <ShieldCheck size={13} /> {t('Code compared')}
      </span>
    )
  return (
    <span className="flex min-w-0 flex-col items-start gap-1.5">
      <button className="flex items-center gap-1 text-[12px] text-warn hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ShieldAlert size={13} /> {t('Code not compared')}
      </button>
      {open && (
        <span className="flex flex-col gap-2 rounded-lg border border-line2 bg-raised p-2.5">
          <span className="text-[12.5px] text-text2">{t('Compare this code outside the app, e.g. on the phone. If it matches, it really is this person.')}</span>
          <SafetyCode code={code} />
          {onVerify && (
            <Button
              size="sm"
              variant="primary"
              className="self-start"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                await onVerify()
                setBusy(false)
              }}
            >
              {t('Code matches')}
            </Button>
          )}
        </span>
      )}
    </span>
  )
}

/** Füllstand mit Zahl */
export function Meter({ label, used, limit, format = String }: { label: string; used: number; limit: number | null; format?: (n: number) => string }) {
  const pct = usagePercent(used, limit)
  const tone = usageTone(pct)
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-baseline gap-2 text-[13px]">
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className={cx('tabular-nums', tone === 'full' ? 'text-danger' : tone === 'warn' ? 'text-warn' : 'text-muted')}>
          {limit === null ? t('{used} · no limit', { used: format(used) }) : t('{used} of {limit}', { used: format(used), limit: format(limit) })}
        </span>
      </span>
      <span
        className="relative h-[6px] w-full overflow-hidden rounded-full bg-line"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct === null ? undefined : Math.round(pct)}
      >
        {pct !== null && (
          <span className={cx('absolute inset-y-0 left-0 rounded-full', tone === 'full' ? 'bg-danger' : tone === 'warn' ? 'bg-warn' : 'bg-ok')} style={{ width: `${Math.max(2, pct)}%` }} />
        )}
      </span>
    </div>
  )
}
