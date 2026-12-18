// Reine Helfer für Teilen, Links, Abo und Organisation (ohne React, getestet in tests/share-model.test.ts).
import type { OrgRole, PlanLimits, ShareRole, Tier } from '@shared/api/share'

export const ROLE_LABELS: Record<ShareRole, string> = {
  viewer: 'Lesen',
  commenter: 'Kommentieren',
  editor: 'Bearbeiten',
  admin: 'Verwalten',
  owner: 'Eigentümer'
}

export const ROLE_HINTS: Record<ShareRole, string> = {
  viewer: 'Sieht Projekt, Chats und Ergebnisse.',
  commenter: 'Sieht alles und kann kommentieren.',
  editor: 'Kann Chats führen und Inhalte ändern.',
  admin: 'Kann zusätzlich Personen und Links verwalten.',
  owner: 'Hat das Projekt angelegt.'
}

/** Rollen, die man beim Teilen vergeben kann (Eigentümer wird man nicht per Auswahl) */
export const ASSIGNABLE_ROLES: ShareRole[] = ['viewer', 'commenter', 'editor', 'admin']

/** Darf Personen und Links verwalten */
export function canManage(role: ShareRole): boolean {
  return role === 'admin' || role === 'owner'
}

/** Rolle einer anderen Person ändern bzw. sie entfernen: nur mit Verwaltungsrecht, nie sich selbst, nie den Eigentümer */
export function canEditMember(myRole: ShareRole, member: { role: ShareRole; self: boolean }): boolean {
  return canManage(myRole) && !member.self && member.role !== 'owner'
}

export const ORG_ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Eigentümer',
  admin: 'Verwalten',
  member: 'Mitglied'
}

export function isOrgAdmin(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin'
}

// ---- Links ----

export type ExpiryChoice = '1' | '7' | '30' | 'none'
export const EXPIRY_OPTIONS: { value: ExpiryChoice; label: string; days: number | null }[] = [
  { value: '1', label: '1 Tag', days: 1 },
  { value: '7', label: '7 Tage', days: 7 },
  { value: '30', label: '30 Tage', days: 30 },
  { value: 'none', label: 'Ohne Ablauf', days: null }
]

export function expiryDays(choice: ExpiryChoice): number | null {
  return EXPIRY_OPTIONS.find((o) => o.value === choice)?.days ?? null
}

const dateFmt = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })

/** „Läuft am … ab“ / „Abgelaufen“ / „Ohne Ablauf“ */
export function expiryText(expiresAt: string | null, now: Date = new Date()): string {
  if (!expiresAt) return 'Ohne Ablauf'
  if (new Date(expiresAt).getTime() <= now.getTime()) return 'Abgelaufen'
  return `Läuft am ${dateFmt(expiresAt)} ab`
}

export function dateText(iso: string): string {
  return dateFmt(iso)
}

// ---- Sicherheitscode ----

/** 30 Ziffern in Gruppen à 5 (unabhängig davon, wie der Hauptprozess trennt) */
export function safetyGroups(code: string): string[] {
  const digits = code.replace(/\D/g, '')
  if (!digits) return []
  return digits.match(/.{1,5}/g) ?? []
}

// ---- Abo ----

/** Füllstand in Prozent (0–100); null = ohne Grenze */
export function usagePercent(used: number, limit: number | null): number | null {
  if (limit === null) return null
  if (limit <= 0) return used > 0 ? 100 : 0
  return Math.max(0, Math.min(100, (used / limit) * 100))
}

/** Farbstufe für einen Füllstand */
export function usageTone(pct: number | null): 'ok' | 'warn' | 'full' {
  if (pct === null || pct < 80) return 'ok'
  return pct >= 100 ? 'full' : 'warn'
}

export function formatBytes(n: number): string {
  const units = ['Byte', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000
    i++
  }
  const num = i === 0 ? String(Math.round(v)) : v.toLocaleString('de-DE', { maximumFractionDigits: v < 10 ? 1 : 0 })
  return `${num} ${units[i]}`
}

/**
 * Preis aus der Stufenliste: ganze Währungseinheiten (8 = 8 €), wie der Server sie in plans.ts führt.
 * null = auf Anfrage.
 */
export function formatPrice(amount: number | null, currency: string): string {
  if (amount === null) return 'Auf Anfrage'
  if (amount === 0) return 'Kostenlos'
  return amount.toLocaleString('de-DE', { style: 'currency', currency: currency.toUpperCase() || 'EUR', minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 })
}

export const TIER_ORDER: Tier[] = ['free', 'pro', 'team', 'enterprise']

/** Grenzen einer Stufe als kurze Zeilen für den Stufen-Vergleich */
export function limitLines(l: PlanLimits): string[] {
  const n = (v: number | null, one: string, many: string) => (v === null ? `Unbegrenzt ${many}` : `${v} ${v === 1 ? one : many}`)
  return [
    n(l.devices, 'Gerät', 'Geräte'),
    l.storageBytes === null ? 'Unbegrenzt Speicher' : `${formatBytes(l.storageBytes)} Speicher`,
    l.shareMembers === null ? 'Teilen mit beliebig vielen Personen' : l.shareMembers === 0 ? 'Kein Teilen mit Personen' : `Teilen mit bis zu ${l.shareMembers} Personen`,
    n(l.links, 'Link', 'Links'),
    l.orgs ? (l.seats === null ? 'Organisationen ohne Platzgrenze' : `Organisationen bis ${l.seats} Plätze`) : 'Keine Organisationen'
  ]
}

export const BILLING_STATUS_LABELS: Record<'active' | 'trialing' | 'past_due' | 'canceled' | 'none', string> = {
  active: 'Aktiv',
  trialing: 'Testphase',
  past_due: 'Zahlung offen',
  canceled: 'Gekündigt',
  none: 'Kein Abo'
}

// ---- Fehler ----

/** Fehlertexte, die auf eine höhere Stufe verweisen („… Upgrade …“) */
export function isUpgradeError(message: string): boolean {
  return /upgrade/i.test(message)
}
