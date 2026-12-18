// Einstellungen → Abo: aktuelle Stufe, Nutzung mit Füllständen, Stufen-Vergleich und Wechsel.
// Eigener Server: keine Grenzen, nichts zu bezahlen. Attrappe ('mock'): sichtbarer Testmodus.
import { useState } from 'react'
import { Check, CreditCard, FlaskConical, Server } from 'lucide-react'
import type { BillingInfo, Tier } from '@shared/api/share'
import { useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { Button, Spinner } from '../ui'
import { Meter, NeedsSetup, SettingsRow } from './parts'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { BILLING_STATUS_LABELS, TIER_ORDER, dateText, formatBytes, formatPrice, limitLines } from './shareModel'

export function BillingSettings() {
  const sync = useSyncReady()
  if (!sync.loaded) return <Spinner />
  return <div className="@container">{sync.ready ? <BillingBody /> : <NeedsSetup what="Ein Abo" />}</div>
}

function BillingBody() {
  const info = useApi('billing.get', [], onShareEvent)
  if (info.error && !info.data) return <span className="text-[13.5px] text-text2">{info.error}</span>
  if (!info.data) return <Spinner />
  const b = info.data
  if (!b.hosted)
    return (
      <SettingsRow label="Abo">
        <span className="flex items-center gap-2 text-[14px]">
          <Server size={15} className="text-muted" /> Eigener Server: alle Funktionen, keine Grenzen.
        </span>
      </SettingsRow>
    )
  return (
    <>
      {b.provider === 'mock' && (
        <div className="mt-2 flex items-center gap-2 rounded-lg bg-warn-bg px-3 py-2 text-[13px] text-text2">
          <FlaskConical size={14} className="flex-none text-warn" /> Testmodus – es fließt kein Geld.
        </div>
      )}
      <Current b={b} />
      <SettingsRow label="Nutzung" hint="Stand dieses Kontos über alle Geräte.">
        <div className="flex max-w-[460px] flex-col gap-3">
          <Meter label="Geräte" used={b.usage.devices} limit={b.limits.devices} />
          <Meter label="Speicher" used={b.usage.storageBytes} limit={b.limits.storageBytes} format={formatBytes} />
          <Meter label="Lese-Links" used={b.usage.links} limit={b.limits.links} />
        </div>
      </SettingsRow>
      <Plans b={b} onChanged={info.reload} />
    </>
  )
}

function Current({ b }: { b: BillingInfo }) {
  const call = useShareAct()
  const plan = b.plans.find((p) => p.tier === b.tier)
  return (
    <SettingsRow label="Aktuelle Stufe">
      <div className="flex flex-col gap-1.5 text-[14px]">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{plan?.name ?? b.tier}</span>
          <span className={cx('rounded-full px-2 py-0.5 text-[12px]', b.status === 'past_due' ? 'bg-danger-bg text-danger' : 'bg-hover text-text2')}>{BILLING_STATUS_LABELS[b.status]}</span>
        </span>
        {b.renewsAt && <span className="text-[13px] text-muted">{b.status === 'canceled' ? `Endet am ${dateText(b.renewsAt)}` : `Verlängert sich am ${dateText(b.renewsAt)}`}</span>}
        {b.status === 'past_due' && <span className="text-[13px] text-danger">Die letzte Zahlung ist nicht durchgegangen. Bitte die Zahlungsart prüfen.</span>}
        {b.tier !== 'free' && b.provider !== 'none' && (
          <Button size="sm" className="mt-1 self-start" onClick={() => void call('billing.portal').then((r) => r && toast.info('Die Zahlungsverwaltung öffnet sich im Browser'))}>
            <CreditCard size={13} /> Zahlung verwalten
          </Button>
        )}
      </div>
    </SettingsRow>
  )
}

function Plans({ b, onChanged }: { b: BillingInfo; onChanged: () => void }) {
  const call = useShareAct()
  const [interval, setBillingInterval] = useState<'month' | 'year'>('month')
  const [busy, setBusy] = useState<Tier | null>(null)
  const plans = [...b.plans].sort((x, y) => TIER_ORDER.indexOf(x.tier) - TIER_ORDER.indexOf(y.tier))
  const rank = (t: Tier) => TIER_ORDER.indexOf(t)
  return (
    <SettingsRow label="Stufen">
      <div className="flex flex-col gap-3">
        <div role="radiogroup" aria-label="Abrechnung" className="flex self-start rounded-[10px] border border-line2 p-0.5">
          {(['month', 'year'] as const).map((iv) => (
            <button
              key={iv}
              role="radio"
              aria-checked={interval === iv}
              onClick={() => setBillingInterval(iv)}
              className={cx('rounded-lg px-3 py-1 text-[13px]', interval === iv ? 'bg-active font-medium text-ink' : 'text-text2 hover:text-ink')}
            >
              {iv === 'month' ? 'Monatlich' : 'Jährlich'}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-2 @[520px]:grid-cols-2 @[860px]:grid-cols-4">
          {plans.map((p) => {
            const current = p.tier === b.tier
            const price = interval === 'month' ? p.priceMonthly : p.priceYearly
            const contact = price === null && p.tier !== 'free'
            return (
              <div key={p.tier} className={cx('flex min-w-0 flex-col gap-2 rounded-xl border-2 p-3', current ? 'border-accent bg-hover' : 'border-line2')}>
                <span className="text-[14px] font-medium">{p.name}</span>
                <span className="text-[13px] text-text2">
                  {formatPrice(price, p.currency)}
                  {price ? (interval === 'month' ? ' / Monat' : ' / Jahr') : ''}
                </span>
                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[12.5px] leading-snug text-text2">
                  {limitLines(p.limits).map((l) => (
                    <li key={l} className="flex gap-1.5">
                      <Check size={12} className="mt-0.5 flex-none text-muted" />
                      {l}
                    </li>
                  ))}
                </ul>
                <span className="mt-auto pt-1">
                  {current ? (
                    <span className="text-[12.5px] font-medium text-muted">Deine Stufe</span>
                  ) : contact ? (
                    <span className="text-[12.5px] text-muted">Auf Anfrage</span>
                  ) : (
                    <Button
                      size="sm"
                      variant={rank(p.tier) > rank(b.tier) ? 'primary' : 'secondary'}
                      disabled={busy !== null}
                      onClick={async () => {
                        setBusy(p.tier)
                        const r = await call('billing.checkout', p.tier, interval)
                        setBusy(null)
                        if (r) {
                          toast.info(b.provider === 'mock' ? 'Testseite geöffnet – es fließt kein Geld' : 'Die Zahlungsseite öffnet sich im Browser')
                          onChanged()
                        }
                      }}
                    >
                      {busy === p.tier ? <Spinner /> : null} {rank(p.tier) > rank(b.tier) ? 'Wechseln' : 'Herabstufen'}
                    </Button>
                  )}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </SettingsRow>
  )
}
