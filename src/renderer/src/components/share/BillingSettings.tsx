// Einstellungen → Abo: aktuelle Stufe, Periode, Kündigung, Schonfrist, Nur-Lesen, Plätze, Nutzung, Rechnungen,
// Stufen-Vergleich und Wechsel. Eigener Server: keine Grenzen, nichts zu bezahlen. Attrappe ('mock'): sichtbarer Testmodus.
import { useState } from 'react'
import { AlertTriangle, Check, CreditCard, ExternalLink, FlaskConical, Lock, Minus, Plus, Server } from 'lucide-react'
import type { BillingInfo, BillingInvoice, Tier } from '@shared/api/share'
import { PRODUCT_NAME } from '@shared/brand'
import { useApi } from '../../lib/api'
import { cx, translatedLabels } from '../../lib/format'
import { toast } from '../../lib/toast'
import { confirmDialog } from '../controls'
import { Button, Spinner } from '../ui'
import { Meter, NeedsSetup, SettingsRow } from './parts'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { BILLING_STATUS_LABELS, TIER_ORDER, dateText, formatBytes, formatPrice, limitLines, seatsPriceText, storageSplit, usageTone } from './shareModel'
import { localeTag, t, tn } from '@shared/i18n'

export function BillingSettings() {
  const sync = useSyncReady()
  if (!sync.loaded) return <Spinner />
  return <div className="@container">{sync.ready ? <BillingBody /> : <NeedsSetup what={t('A plan')} />}</div>
}

function BillingBody() {
  const info = useApi('billing.get', [], onShareEvent)
  if (info.error && !info.data) return <span className="text-[13.5px] text-text2">{info.error}</span>
  if (!info.data) return <Spinner />
  const b = info.data
  if (!b.hosted)
    return (
      <SettingsRow label={t('Plan')} hint={t('Only the {product} Cloud is paid.', { product: PRODUCT_NAME })}>
        <span className="flex items-center gap-2 text-[14px]">
          <Server size={15} className="text-muted" /> {t('Your own server: all features, no limits.')}
        </span>
      </SettingsRow>
    )
  return (
    <>
      {b.provider === 'mock' && (
        <div className="mt-2 flex items-center gap-2 rounded-lg bg-warn-bg px-3 py-2 text-[13px] text-text2">
          <FlaskConical size={14} className="flex-none text-warn" /> {t('Test mode – no money changes hands.')}
        </div>
      )}
      <Notices b={b} />
      <Current b={b} onChanged={info.reload} />
      {b.seats !== null && b.plans.find((p) => p.tier === b.tier)?.perSeat && <Seats b={b} onChanged={info.reload} />}
      <SettingsRow label={t('Usage')} hint={t('This account’s status across all devices.')}>
        <div className="flex max-w-[460px] flex-col gap-3">
          <Meter label={t('Devices')} used={b.usage.devices} limit={b.limits.devices} />
          <StorageMeter b={b} />
          <Meter label={t('Read links')} used={b.usage.links} limit={b.limits.links} />
        </div>
      </SettingsRow>
      <Plans b={b} onChanged={info.reload} />
      {b.provider !== 'none' && <Invoices />}
    </>
  )
}

/** Speicher beim Server: belegt gegen die Grenze der Stufe, aufgeteilt in Projekte/Nachrichten und Dateien */
function StorageMeter({ b }: { b: BillingInfo }) {
  const limit = b.limits.storageBytes
  const s = storageSplit(b.usage, limit)
  if (!s.split) return <Meter label={t('Storage on the server')} used={s.total} limit={limit} format={formatBytes} />
  const tone = usageTone(s.percent)
  const free = limit === null ? null : Math.max(0, limit - s.total)
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-baseline gap-2 text-[13px]">
        <span className="min-w-0 flex-1 truncate">{t('Storage on the server')}</span>
        <span className={cx('tabular-nums', tone === 'full' ? 'text-danger' : tone === 'warn' ? 'text-warn' : 'text-muted')}>
          {formatBytes(s.total)} {limit === null ? t('· no limit') : t('of {size}', { size: formatBytes(limit) })}
        </span>
      </span>
      <span
        className="relative flex h-[6px] w-full overflow-hidden rounded-full bg-line"
        role="meter"
        aria-label={t('Storage on the server')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={s.percent === null ? undefined : Math.round(s.percent)}
      >
        {s.split.logBytes > 0 && <span className={cx('h-full', tone === 'full' ? 'bg-danger' : tone === 'warn' ? 'bg-warn' : 'bg-ok')} style={{ width: `${Math.max(1, s.split.logPercent)}%` }} />}
        {s.split.fileBytes > 0 && <span className={cx('h-full', tone === 'full' ? 'bg-danger/60' : tone === 'warn' ? 'bg-warn/60' : 'bg-accent')} style={{ width: `${Math.max(1, s.split.filePercent)}%` }} />}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-muted">
        <span className="flex items-center gap-1.5">
          <span className={cx('h-2 w-2 rounded-full', tone === 'full' ? 'bg-danger' : tone === 'warn' ? 'bg-warn' : 'bg-ok')} />
          {t('Projects and messages {size}', { size: formatBytes(s.split.logBytes) })}
        </span>
        <span className="flex items-center gap-1.5">
          <span className={cx('h-2 w-2 rounded-full', tone === 'full' ? 'bg-danger/60' : tone === 'warn' ? 'bg-warn/60' : 'bg-accent')} />
          {t('Attached files {size}', { size: formatBytes(s.split.fileBytes) })}
        </span>
        {free !== null && <span>{tone === 'full' ? t('No space left – new files only go along after an upgrade.') : t('{size} free', { size: formatBytes(free) })}</span>}
      </span>
    </div>
  )
}

/** Hinweise, die über allem stehen: Zahlung fehlgeschlagen (Schonfrist), herabgestuft, nur lesend */
function Notices({ b }: { b: BillingInfo }) {
  const fromName = b.downgraded ? (b.plans.find((p) => p.tier === b.downgraded!.from)?.name ?? b.downgraded.from) : ''
  const items: { tone: 'danger' | 'warn'; icon: typeof Lock; text: string }[] = []
  if (b.status === 'past_due' && b.graceUntil && !b.downgraded)
    items.push({ tone: 'warn', icon: AlertTriangle, text: t('The last payment didn’t go through. {plan} stays active until {date} – please check the payment method under “Manage payment”.', { plan: fromName || t('Your plan'), date: dateText(b.graceUntil) }) })
  if (b.downgraded?.reason === 'grace_expired')
    items.push({ tone: 'danger', icon: AlertTriangle, text: t('The payment for {plan} is still outstanding. Until it is settled, the Free limits apply.', { plan: fromName }) })
  if (b.downgraded?.reason === 'period_ended') items.push({ tone: 'warn', icon: AlertTriangle, text: t('{plan} expired at the end of the period. The Free limits apply.', { plan: fromName }) })
  if (b.readOnly) items.push({ tone: 'danger', icon: Lock, text: `${b.readOnly.message}.` })
  if (!items.length) return null
  return (
    <div className="mt-2 flex flex-col gap-2">
      {items.map((n) => (
        <div key={n.text} className={cx('flex items-start gap-2 rounded-lg px-3 py-2 text-[13px]', n.tone === 'danger' ? 'bg-danger-bg text-danger' : 'bg-warn-bg text-text2')}>
          <n.icon size={14} className={cx('mt-0.5 flex-none', n.tone === 'warn' && 'text-warn')} /> {n.text}
        </div>
      ))}
    </div>
  )
}

function Current({ b, onChanged }: { b: BillingInfo; onChanged: () => void }) {
  const call = useShareAct()
  const [busy, setBusy] = useState(false)
  const plan = b.plans.find((p) => p.tier === b.tier)
  const running = b.tier !== 'free' && b.provider !== 'none' && b.status !== 'canceled' && b.status !== 'none'
  const period = b.interval === 'year' ? t('Yearly') : b.interval === 'month' ? t('Monthly') : null
  const toggleCancel = async (cancel: boolean) => {
    if (cancel && !(await confirmDialog(
          t('{plan} stays active {until} and won’t renew afterwards. Your data is kept; beyond the Free limits it is then read-only.', {
            plan: plan?.name ?? b.tier,
            until: b.renewsAt ? t('until {date}', { date: dateText(b.renewsAt) }) : t('until the end of the period')
          }),
          { title: t('Cancel at the end of the period?'), confirmLabel: t('Cancel plan'), danger: true }
        )))
      return
    setBusy(true)
    const r = await call('billing.cancelAtPeriodEnd', cancel)
    setBusy(false)
    if (r) {
      toast.info(cancel ? t('Canceled at the end of the period') : t('Cancellation withdrawn'))
      onChanged()
    }
  }
  return (
    <SettingsRow label={t('Current plan')}>
      <div className="flex flex-col gap-1.5 text-[14px]">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{plan?.name ?? b.tier}</span>
          <span className={cx('rounded-full px-2 py-0.5 text-[12px]', b.status === 'past_due' ? 'bg-danger-bg text-danger' : 'bg-hover text-text2')}>
            {b.cancelAtPeriodEnd && b.status === 'active' ? t('Canceled', undefined, 'billing') : BILLING_STATUS_LABELS[b.status]}
          </span>
          {period && running && <span className="text-[12.5px] text-muted">{period}</span>}
          {b.seats !== null && running && plan?.perSeat && <span className="text-[12.5px] text-muted">{tn(b.seats, '1 seat', '{count} seats')}</span>}
        </span>
        {b.renewsAt && running && (
          <span className="text-[13px] text-muted">{b.cancelAtPeriodEnd
              ? t('Canceled as of {date} – {plan} applies until then', { date: dateText(b.renewsAt), plan: plan?.name ?? b.tier })
              : t('Renews on {date}', { date: dateText(b.renewsAt) })}</span>
        )}
        {b.status === 'past_due' && b.graceUntil && !b.downgraded && <span className="text-[13px] text-danger">{t('Payment failed – grace period until {date}', { date: dateText(b.graceUntil) })}</span>}
        <span className="mt-1 flex flex-wrap gap-2">
          {(running || b.status === 'past_due') && (
            <Button size="sm" onClick={() => void call('billing.portal').then((r) => r && toast.info(t('Payment management opens in the browser')))}>
              <CreditCard size={13} /> {t('Manage payment')}
            </Button>
          )}
            {running &&
              (b.cancelAtPeriodEnd ? (
                <Button size="sm" disabled={busy} onClick={() => void toggleCancel(false)}>
                  {busy ? <Spinner /> : null} {t('Withdraw cancellation')}
                </Button>
              ) : (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void toggleCancel(true)}>
                  {busy ? <Spinner /> : null} {t('Cancel at the end of the period')}
                </Button>
              ))}
          <Button size="sm" variant="ghost" onClick={() => void call('billing.account', 'abo').then((r) => r && toast.info(t('The account page opens in the browser')))}>
            <ExternalLink size={13} /> {t('Account in browser')}
          </Button>
        </span>
      </div>
    </SettingsRow>
  )
}

/** Plätze einer Stufe je Person: Änderung wird anteilig abgerechnet */
function Seats({ b, onChanged }: { b: BillingInfo; onChanged: () => void }) {
  const call = useShareAct()
  const current = b.seats ?? 1
  const plan = b.plans.find((p) => p.tier === b.tier)
  const max = plan?.limits.seats ?? null
  const [seats, setSeats] = useState(current)
  const [busy, setBusy] = useState(false)
  const changed = seats !== current
  return (
    <SettingsRow label={t('Seats')} hint={t('Extra seats are charged pro rata for the rest of the period; fewer seats are credited.')}>
      <span className="flex flex-wrap items-center gap-2">
        <span className="flex items-center rounded-[10px] border border-line2">
          <button aria-label={t('One seat fewer')} className="flex h-[30px] w-[30px] items-center justify-center text-text2 hover:text-ink disabled:opacity-40" disabled={seats <= 1 || busy} onClick={() => setSeats(seats - 1)}>
            <Minus size={13} />
          </button>
          <span className="min-w-[2.5rem] text-center text-[13.5px] tabular-nums" aria-live="polite">
            {seats}
          </span>
          <button aria-label={t('One seat more')} className="flex h-[30px] w-[30px] items-center justify-center text-text2 hover:text-ink disabled:opacity-40" disabled={(max !== null && seats >= max) || busy} onClick={() => setSeats(seats + 1)}>
            <Plus size={13} />
          </button>
        </span>
        {changed && (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              const r = await call('billing.setSeats', seats)
              setBusy(false)
              if (r) {
                toast.info(t('Now {count} seats', { count: r.seats ?? seats }))
                onChanged()
              } else setSeats(current)
            }}
          >
            {busy ? <Spinner /> : null} {t('Apply')}
          </Button>
        )}
        {changed && plan && (
          <span className="text-[12.5px] text-muted tabular-nums">
            {seatsPriceText(b.interval === 'year' ? plan.priceYearly : plan.priceMonthly, plan.currency, seats, b.interval)}
          </span>
        )}
      </span>
    </SettingsRow>
  )
}

function formatCents(cents: number, currency: string): string {
  return (cents / 100).toLocaleString(localeTag(), { style: 'currency', currency: currency.toUpperCase() || 'EUR' })
}

const INVOICE_STATUS: Record<BillingInvoice['status'], string> = translatedLabels({ paid: 'Paid', open: 'Open', failed: 'Failed', void: 'Void' }, 'invoice')

function Invoices() {
  const call = useShareAct()
  const list = useApi('billing.invoices', [], onShareEvent)
  if (!list.data?.length) return null
  return (
    <SettingsRow label={t('Invoices')}>
      <div className="flex max-w-[560px] flex-col divide-y divide-line">
        {list.data.map((i) => (
          <div key={i.id} className="flex items-center gap-3 py-1.5 text-[13px]">
            <span className="w-[6.5rem] flex-none text-muted tabular-nums">{dateText(i.createdAt)}</span>
            <span className="min-w-0 flex-1 truncate">{i.number ?? i.id}</span>
            <span className={cx('flex-none text-[12px]', i.status === 'failed' ? 'text-danger' : 'text-muted')}>{INVOICE_STATUS[i.status]}</span>
            <span className="w-[6rem] flex-none text-right tabular-nums">{formatCents(i.amount, i.currency)}</span>
            {i.url ? (
              <button aria-label={t('Open invoice')} className="flex-none text-muted hover:text-ink" onClick={() => void call('billing.openInvoice', i.url!)}>
                <ExternalLink size={13} />
              </button>
            ) : (
              <span className="w-[13px] flex-none" />
            )}
          </div>
        ))}
      </div>
    </SettingsRow>
  )
}

function Plans({ b, onChanged }: { b: BillingInfo; onChanged: () => void }) {
  const call = useShareAct()
  // wer jährlich zahlt, sieht zuerst die Jahrespreise
  const [interval, setBillingInterval] = useState<'month' | 'year'>(b.interval === 'year' ? 'year' : 'month')
  const [busy, setBusy] = useState<Tier | null>(null)
  const plans = [...b.plans].sort((x, y) => TIER_ORDER.indexOf(x.tier) - TIER_ORDER.indexOf(y.tier))
  const rank = (tier: Tier) => TIER_ORDER.indexOf(tier)
  // neben einem laufenden Abo kein zweites buchen: Wechsel über die Zahlungsverwaltung (bzw. nach Kündigung)
  const subscribed = b.tier !== 'free' && b.status !== 'canceled' && b.status !== 'none' && !b.cancelAtPeriodEnd && !b.downgraded
  return (
    <SettingsRow label={t('Tiers')}>
      <div className="flex flex-col gap-3">
        <div role="radiogroup" aria-label={t('Billing')} className="flex self-start rounded-[10px] border border-line2 p-0.5">
          {(['month', 'year'] as const).map((iv) => (
            <button
              key={iv}
              role="radio"
              aria-checked={interval === iv}
              onClick={() => setBillingInterval(iv)}
              className={cx('rounded-lg px-3 py-1 text-[13px]', interval === iv ? 'bg-active font-medium text-ink' : 'text-text2 hover:text-ink')}
            >
              {iv === 'month' ? t('Monthly') : t('Yearly')}
            </button>
          ))}
        </div>
        {interval === 'year' && b.yearlyDiscountPercent ? (
          <span className="-mt-1 text-[12.5px] text-muted">
            {Math.abs(b.yearlyDiscountPercent - 100 / 6) < 0.01 ? t('Pay yearly: 2 months free') : t('Pay yearly: {percent} % cheaper', { percent: Math.round(b.yearlyDiscountPercent) })}
          </span>
        ) : null}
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
                  {price ? (interval === 'month' ? t(' / month') : t(' / year')) : ''}
                  {price && p.perSeat ? t(' per seat') : ''}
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
                    <span className="text-[12.5px] font-medium text-muted">{t('Your plan')}</span>
                  ) : contact ? (
                    <span className="text-[12.5px] text-muted">{t('On request')}</span>
                  ) : subscribed ? (
                    <span className="text-[12.5px] text-muted">{t('Switch via “Manage payment”')}</span>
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
                          toast.info(b.provider === 'mock' ? t('Test page opened – no money changes hands') : t('The payment page opens in the browser'))
                          onChanged()
                        }
                      }}
                    >
                      {busy === p.tier ? <Spinner /> : null} {rank(p.tier) > rank(b.tier) ? t('Switch') : t('Downgrade')}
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
