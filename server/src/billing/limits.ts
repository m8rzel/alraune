// Grenzen der Stufen durchsetzen – NUR beim gehosteten Dienst (HOSTED=true). Selbst gehostet gibt es keine Prüfung:
// die Stufe ist dort immer 'enterprise' ohne Grenzen (Speicher regelt weiter QUOTA_BYTES).
// Grundsatz bei Herabstufung: Vorhandenes bleibt, begrenzt wird nur Neues.
import type { BillingWire, Tier, TierLimits } from '@alraune/protocol'
import type { Store } from '../store/types'
import { LimitError } from './errors'
import { planFor, UNLIMITED, type Plan } from './plans'

export type LimitKind = 'devices' | 'storage' | 'shareMembers' | 'links' | 'orgs' | 'seats'
/** zählt den aktuellen Stand; scopeId je nach Art: Bereich (shareMembers), Organisation (seats) */
export type LimitCounter = (accountId: string, scopeId?: string) => Promise<number>

/** Vertrag für Routen: wirft LimitError (402), wenn das Konto mit einem weiteren Element über der Grenze läge.
 *  accountId = das zahlende Konto: bei shareMembers der Besitzer des Bereichs (scopeId = Bereich),
 *  bei seats der Besitzer der Organisation (scopeId = Organisation). */
export interface Limits {
  check(accountId: string, kind: LimitKind, scopeId?: string): Promise<void>
}

export interface EffectiveTier {
  tier: Tier
  status: BillingWire['status']
  renewsAt: number | null
  providerRef: string | null
  plan: Plan
}

const GB = 1024 * 1024 * 1024
const MB = 1024 * 1024
export function formatBytes(n: number): string {
  if (n >= GB) return `${Number.isInteger(n / GB) ? n / GB : (n / GB).toFixed(1)} GB`
  if (n >= MB) return `${Math.round(n / MB)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} Byte`
}

const UPGRADE = ' – Upgrade unter Abo'
export function limitMessage(planName: string, kind: LimitKind, limit: number | boolean): string {
  const n = typeof limit === 'number' ? limit : 0
  const none = n === 0
  switch (kind) {
    case 'devices':
      return `${planName} erlaubt ${none ? 'keine Geräte' : n === 1 ? '1 Gerät' : `${n} Geräte`}${UPGRADE}`
    case 'storage':
      return `${planName} erlaubt ${formatBytes(n)} Speicher${UPGRADE}`
    case 'shareMembers':
      return `${planName} erlaubt ${none ? 'kein Teilen' : n === 1 ? 'Teilen mit 1 Person' : `Teilen mit ${n} Personen`} je Bereich${UPGRADE}`
    case 'links':
      return `${planName} erlaubt ${none ? 'keine Links' : n === 1 ? '1 Link' : `${n} Links`}${UPGRADE}`
    case 'orgs':
      return `${planName} erlaubt keine Organisationen${UPGRADE}`
    case 'seats':
      return `${planName} erlaubt ${n === 1 ? '1 Platz' : `${n} Plätze`} je Organisation${UPGRADE}`
  }
}

const ENTERPRISE_SELF_HOSTED: Plan = {
  tier: 'enterprise',
  name: 'Selbst gehostet',
  priceMonthly: null,
  priceYearly: null,
  currency: 'EUR',
  perSeat: false,
  limits: UNLIMITED,
  stripePriceMonthly: null,
  stripePriceYearly: null,
}

export class LimitChecker implements Limits {
  private readonly counters = new Map<LimitKind, LimitCounter>()

  constructor(private readonly opts: { hosted: boolean; plans: Plan[]; store: Store }) {
    const { store } = opts
    this.counters.set('devices', (a) => store.billing.countDevices(a))
    this.counters.set('storage', (a) => store.usageBytes(a))
    this.counters.set('shareMembers', (a, space) => {
      if (!space) throw new Error('shareMembers braucht die Bereichs-ID als scopeId')
      return store.billing.countSpaceMembers(space, a)
    })
  }

  get hosted(): boolean {
    return this.opts.hosted
  }

  /** Zähler für Arten, deren Tabellen andere Phasen anlegen (links, seats) – oder zum Ersetzen in Tests */
  setCounter(kind: LimitKind, fn: LimitCounter): void {
    this.counters.set(kind, fn)
  }

  async effective(accountId: string): Promise<EffectiveTier> {
    if (!this.opts.hosted) return { tier: 'enterprise', status: 'none', renewsAt: null, providerRef: null, plan: ENTERPRISE_SELF_HOSTED }
    const free = planFor(this.opts.plans, 'free')!
    const sub = await this.opts.store.billing.getSubscription(accountId)
    if (!sub) return { tier: 'free', status: 'none', renewsAt: null, providerRef: null, plan: free }
    const plan = planFor(this.opts.plans, sub.tier)
    // gekündigt (oder Stufe nicht mehr angeboten): zurück auf free; past_due behält die Stufe bis zur Kündigung
    if (sub.status === 'canceled' || !plan)
      return { tier: 'free', status: sub.status, renewsAt: null, providerRef: sub.provider_ref, plan: free }
    return { tier: sub.tier, status: sub.status, renewsAt: sub.renews_at === null ? null : Number(sub.renews_at), providerRef: sub.provider_ref, plan }
  }

  async limitsOf(accountId: string): Promise<TierLimits> {
    return (await this.effective(accountId)).plan.limits
  }

  async check(accountId: string, kind: LimitKind, scopeId?: string): Promise<void> {
    if (!this.opts.hosted) return
    const { plan } = await this.effective(accountId)
    if (kind === 'orgs') {
      if (!plan.limits.orgs) throw new LimitError(limitMessage(plan.name, 'orgs', false))
      return
    }
    const limit = kind === 'storage' ? plan.limits.storageBytes : plan.limits[kind]
    if (limit === null) return
    const count = this.counters.get(kind)
    if (!count) throw new Error(`Kein Zähler für die Grenze „${kind}“ hinterlegt (LimitChecker.setCounter)`)
    if ((await count(accountId, scopeId)) >= limit) throw new LimitError(limitMessage(plan.name, kind, limit))
  }

  /** Speichergrenze für Anhänge in einen Bereich (für store.appendLog): kleinste Grenze unter den Besitzern.
   *  Selbst gehostet: QUOTA_BYTES (selfHostedQuota). bytes = 0 heißt unbegrenzt. */
  async storageQuota(spaceId: string, selfHostedQuota: number): Promise<{ bytes: number; error: LimitError | null }> {
    if (!this.opts.hosted) return { bytes: selfHostedQuota, error: null }
    let best: { bytes: number; name: string } | null = null
    for (const owner of await this.opts.store.billing.spaceOwners(spaceId)) {
      const { plan } = await this.effective(owner)
      const b = plan.limits.storageBytes
      if (b !== null && (!best || b < best.bytes)) best = { bytes: b, name: plan.name }
    }
    if (!best) return { bytes: 0, error: null }
    // 0 hieße für appendLog „unbegrenzt“ – eine Grenze von 0 Byte als 1 Byte durchsetzen
    return { bytes: Math.max(1, best.bytes), error: new LimitError(limitMessage(best.name, 'storage', best.bytes)) }
  }

  /** Belegter Speicher des Kontos (nur eigene Bereiche), gesamt und aufgeteilt */
  private async storage(accountId: string): Promise<Pick<BillingWire['usage'], 'storageBytes' | 'storageLogBytes' | 'storageFileBytes'>> {
    const d = await this.opts.store.usageDetail(accountId)
    return { storageBytes: d.logBytes + d.fileBytes, storageLogBytes: d.logBytes, storageFileBytes: d.fileBytes }
  }

  async usage(accountId: string): Promise<BillingWire['usage']> {
    const links = this.counters.get('links')
    return {
      devices: await this.opts.store.billing.countDevices(accountId),
      ...(await this.storage(accountId)),
      links: links ? await links(accountId) : 0,
    }
  }
}
