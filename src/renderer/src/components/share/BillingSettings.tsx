// Einstellungen → Abo: aktuelle Stufe, Periode, Kündigung, Schonfrist, Nur-Lesen, Plätze, Nutzung, Rechnungen,
// Stufen-Vergleich und Wechsel. Eigener Server: keine Grenzen, nichts zu bezahlen. Attrappe ('mock'): sichtbarer Testmodus.
import { useState } from 'react'
import { AlertTriangle, Check, CreditCard, ExternalLink, FlaskConical, Lock, Minus, Plus, Server } from 'lucide-react'
import type { BillingInfo, BillingInvoice, Tier } from '@shared/api/share'
import { PRODUCT_NAME } from '@shared/brand'
import { useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { confirmDialog } from '../controls'
import { Button, Spinner } from '../ui'
import { Meter, NeedsSetup, SettingsRow } from './parts'
import { onShareEvent, useShareAct, useSyncReady } from './shareApi'
import { BILLING_STATUS_LABELS, TIER_ORDER, dateText, formatBytes, formatPrice, limitLines, seatsPriceText, storageSplit, usageTone } from './shareModel'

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
      <SettingsRow label="Abo" hint={`Bezahlt wird nur bei der ${PRODUCT_NAME} Cloud.`}>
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
      <Notices b={b} />
      <Current b={b} onChanged={info.reload} />
      {b.seats !== null && b.plans.find((p) => p.tier === b.tier)?.perSeat && <Seats b={b} onChanged={info.reload} />}
      <SettingsRow label="Nutzung" hint="Stand dieses Kontos über alle Geräte.">
        <div className="flex max-w-[460px] flex-col gap-3">
          <Meter label="Geräte" used={b.usage.devices} limit={b.limits.devices} />
          <StorageMeter b={b} />
          <Meter label="Lese-Links" used={b.usage.links} limit={b.limits.links} />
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
  if (!s.split) return <Meter label="Speicher beim Server" used={s.total} limit={limit} format={formatBytes} />
  const tone = usageTone(s.percent)
  const free = limit === null ? null : Math.max(0, limit - s.total)
  return (
    <div className="flex flex-col gap-1">
      <span className="flex items-baseline gap-2 text-[13px]">
        <span className="min-w-0 flex-1 truncate">Speicher beim Server</span>
        <span className={cx('tabular-nums', tone === 'full' ? 'text-danger' : tone === 'warn' ? 'text-warn' : 'text-muted')}>
          {formatBytes(s.total)} {limit === null ? '· ohne Grenze' : `von ${formatBytes(limit)}`}
        </span>
      </span>
      <span
        className="relative flex h-[6px] w-full overflow-hidden rounded-full bg-line"
        role="meter"
        aria-label="Speicher beim Server"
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
          Projekte und Nachrichten {formatBytes(s.split.logBytes)}
        </span>
        <span className="flex items-center gap-1.5">
          <span className={cx('h-2 w-2 rounded-full', tone === 'full' ? 'bg-danger/60' : tone === 'warn' ? 'bg-warn/60' : 'bg-accent')} />
          Angehängte Dateien {formatBytes(s.split.fileBytes)}
        </span>
        {free !== null && <span>{tone === 'full' ? 'Kein Platz mehr frei – neue Dateien gehen erst nach einem Upgrade mit.' : `${formatBytes(free)} frei`}</span>}
      </span>
    </div>
  )
}

/** Hinweise, die über allem stehen: Zahlung fehlgeschlagen (Schonfrist), herabgestuft, nur lesend */
function Notices({ b }: { b: BillingInfo }) {
  const fromName = b.downgraded ? (b.plans.find((p) => p.tier === b.downgraded!.from)?.name ?? b.downgraded.from) : ''
  const items: { tone: 'danger' | 'warn'; icon: typeof Lock; text: string }[] = []
  if (b.status === 'past_due' && b.graceUntil && !b.downgraded)
    items.push({ tone: 'warn', icon: AlertTriangle, text: `Die letzte Zahlung ist nicht durchgegangen. ${fromName || 'Deine Stufe'} bleibt bis ${dateText(b.graceUntil)} aktiv – bitte die Zahlungsart unter „Zahlung verwalten“ prüfen.` })
  if (b.downgraded?.reason === 'grace_expired')
    items.push({ tone: 'danger', icon: AlertTriangle, text: `Die Zahlung für ${fromName} ist offen geblieben. Bis sie beglichen ist, gelten die Grenzen von Free.` })
  if (b.downgraded?.reason === 'period_ended') items.push({ tone: 'warn', icon: AlertTriangle, text: `${fromName} ist zum Periodenende ausgelaufen. Es gelten die Grenzen von Free.` })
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
  const period = b.interval === 'year' ? 'Jährlich' : b.interval === 'month' ? 'Monatlich' : null
  const toggleCancel = async (cancel: boolean) => {
    if (cancel && !(await confirmDialog(`${plan?.name ?? b.tier} bleibt bis ${b.renewsAt ? dateText(b.renewsAt) : 'zum Periodenende'} aktiv und verlängert sich danach nicht. Deine Daten bleiben erhalten; über den Grenzen von Free sind sie dann nur lesbar.`, { title: 'Zum Periodenende kündigen?', confirmLabel: 'Kündigen', danger: true })))
      return
    setBusy(true)
    const r = await call('billing.cancelAtPeriodEnd', cancel)
    setBusy(false)
    if (r) {
      toast.info(cancel ? 'Gekündigt zum Periodenende' : 'Kündigung zurückgenommen')
      onChanged()
    }
  }
  return (
    <SettingsRow label="Aktuelle Stufe">
      <div className="flex flex-col gap-1.5 text-[14px]">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{plan?.name ?? b.tier}</span>
          <span className={cx('rounded-full px-2 py-0.5 text-[12px]', b.status === 'past_due' ? 'bg-danger-bg text-danger' : 'bg-hover text-text2')}>
            {b.cancelAtPeriodEnd && b.status === 'active' ? 'Gekündigt' : BILLING_STATUS_LABELS[b.status]}
          </span>
          {period && running && <span className="text-[12.5px] text-muted">{period}</span>}
          {b.seats !== null && running && plan?.perSeat && <span className="text-[12.5px] text-muted">{b.seats === 1 ? '1 Platz' : `${b.seats} Plätze`}</span>}
        </span>
        {b.renewsAt && running && (
          <span className="text-[13px] text-muted">{b.cancelAtPeriodEnd ? `Gekündigt zum ${dateText(b.renewsAt)} – bis dahin gilt ${plan?.name ?? b.tier}` : `Verlängert sich am ${dateText(b.renewsAt)}`}</span>
        )}
        {b.status === 'past_due' && b.graceUntil && !b.downgraded && <span className="text-[13px] text-danger">Zahlung fehlgeschlagen – Schonfrist bis {dateText(b.graceUntil)}</span>}
        <span className="mt-1 flex flex-wrap gap-2">
          {(running || b.status === 'past_due') && (
            <Button size="sm" onClick={() => void call('billing.portal').then((r) => r && toast.info('Die Zahlungsverwaltung öffnet sich im Browser'))}>
              <CreditCard size={13} /> Zahlung verwalten
            </Button>
          )}
            {running &&
              (b.cancelAtPeriodEnd ? (
                <Button size="sm" disabled={busy} onClick={() => void toggleCancel(false)}>
                  {busy ? <Spinner /> : null} Kündigung zurücknehmen
                </Button>
              ) : (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void toggleCancel(true)}>
                  {busy ? <Spinner /> : null} Zum Periodenende kündigen
                </Button>
              ))}
          <Button size="sm" variant="ghost" onClick={() => void call('billing.account', 'abo').then((r) => r && toast.info('Die Konto-Seite öffnet sich im Browser'))}>
            <ExternalLink size={13} /> Konto im Browser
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
    <SettingsRow label="Plätze" hint="Mehr Plätze werden für den Rest der Periode anteilig berechnet, weniger als Guthaben verrechnet.">
      <span className="flex flex-wrap items-center gap-2">
        <span className="flex items-center rounded-[10px] border border-line2">
          <button aria-label="Ein Platz weniger" className="flex h-[30px] w-[30px] items-center justify-center text-text2 hover:text-ink disabled:opacity-40" disabled={seats <= 1 || busy} onClick={() => setSeats(seats - 1)}>
            <Minus size={13} />
          </button>
          <span className="min-w-[2.5rem] text-center text-[13.5px] tabular-nums" aria-live="polite">
            {seats}
          </span>
          <button aria-label="Ein Platz mehr" className="flex h-[30px] w-[30px] items-center justify-center text-text2 hover:text-ink disabled:opacity-40" disabled={(max !== null && seats >= max) || busy} onClick={() => setSeats(seats + 1)}>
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
                toast.info(`Jetzt ${r.seats ?? seats} Plätze`)
                onChanged()
              } else setSeats(current)
            }}
          >
            {busy ? <Spinner /> : null} Übernehmen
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
  return (cents / 100).toLocaleString('de-DE', { style: 'currency', currency: currency.toUpperCase() || 'EUR' })
}

const INVOICE_STATUS: Record<BillingInvoice['status'], string> = { paid: 'Bezahlt', open: 'Offen', failed: 'Fehlgeschlagen', void: 'Storniert' }

function Invoices() {
  const call = useShareAct()
  const list = useApi('billing.invoices', [], onShareEvent)
  if (!list.data?.length) return null
  return (
    <SettingsRow label="Rechnungen">
      <div className="flex max-w-[560px] flex-col divide-y divide-line">
        {list.data.map((i) => (
          <div key={i.id} className="flex items-center gap-3 py-1.5 text-[13px]">
            <span className="w-[6.5rem] flex-none text-muted tabular-nums">{dateText(i.createdAt)}</span>
            <span className="min-w-0 flex-1 truncate">{i.number ?? i.id}</span>
            <span className={cx('flex-none text-[12px]', i.status === 'failed' ? 'text-danger' : 'text-muted')}>{INVOICE_STATUS[i.status]}</span>
            <span className="w-[6rem] flex-none text-right tabular-nums">{formatCents(i.amount, i.currency)}</span>
            {i.url ? (
              <button aria-label="Rechnung öffnen" className="flex-none text-muted hover:text-ink" onClick={() => void call('billing.openInvoice', i.url!)}>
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
  const rank = (t: Tier) => TIER_ORDER.indexOf(t)
  // neben einem laufenden Abo kein zweites buchen: Wechsel über die Zahlungsverwaltung (bzw. nach Kündigung)
  const subscribed = b.tier !== 'free' && b.status !== 'canceled' && b.status !== 'none' && !b.cancelAtPeriodEnd && !b.downgraded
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
        {interval === 'year' && b.yearlyDiscountPercent ? (
          <span className="-mt-1 text-[12.5px] text-muted">
            {Math.abs(b.yearlyDiscountPercent - 100 / 6) < 0.01 ? 'Jährlich zahlen: 2 Monate gratis' : `Jährlich zahlen: ${Math.round(b.yearlyDiscountPercent)} % günstiger`}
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
                  {price ? (interval === 'month' ? ' / Monat' : ' / Jahr') : ''}
                  {price && p.perSeat ? ' je Platz' : ''}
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
                  ) : subscribed ? (
                    <span className="text-[12.5px] text-muted">Wechsel über „Zahlung verwalten“</span>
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
