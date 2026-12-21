// Reine Helfer für Teilen, Links, Abo und Organisation (ohne React, getestet in tests/share-model.test.ts).
import type { LinkImportResult, LinkTargetOption, LocalFilesInfo, OrgRole, PlanLimits, ShareLink, ShareRole, ShareWaiting, Tier } from '@shared/api/share'

export const ROLE_LABELS: Record<ShareRole, string> = {
  viewer: 'Lesen',
  guest: 'Gast',
  commenter: 'Kommentieren',
  editor: 'Bearbeiten',
  admin: 'Verwalten',
  owner: 'Eigentümer'
}

export const ROLE_HINTS: Record<ShareRole, string> = {
  viewer: 'Sieht Projekt, Chats und Ergebnisse.',
  guest: 'Nur dieses Projekt: liest und kommentiert, sieht von den Mitgliedern nur den Eigentümer. Keine Organisation nötig.',
  commenter: 'Sieht alles und kann kommentieren.',
  editor: 'Kann Chats führen und Inhalte ändern.',
  admin: 'Kann zusätzlich Personen und Links verwalten.',
  owner: 'Hat das Projekt angelegt.'
}

/** Rollen, die man beim Teilen vergeben kann (Eigentümer wird man nicht per Auswahl) */
export const ASSIGNABLE_ROLES: ShareRole[] = ['viewer', 'guest', 'commenter', 'editor', 'admin']

/** Darf Personen und Links verwalten */
export function canManage(role: ShareRole): boolean {
  return role === 'admin' || role === 'owner'
}

/** Richtlinie „Artefakt-Connectors“: was sie ist und was nicht (Regel für die Apps, keine Sperre) */
export const ARTIFACT_POLICY_HINT =
  'Ob Live-Seiten in Projekten der Organisation Daten aus den Connectors der Mitglieder lesen oder dort etwas ändern dürfen. ' +
  'Das ist eine Regel, an die sich die App hält – keine technische Sperre: eine veränderte App hält sie nicht auf.'

/** Richtlinie „Erlaubte Harnesses“: was sie ist und was nicht (Regel für die Apps, keine Sperre) */
export const HARNESS_POLICY_HINT =
  'Aus: Die Apps der Mitglieder starten Projekte der Organisation nur mit den angehakten Harnesses. ' +
  'Das ist eine Regel, an die sich die App hält – keine technische Sperre: eine veränderte App hält sie nicht auf.'

/** Lese-Links anlegen und verwalten bietet die App nur, wer Personen verwaltet (der Server lässt Bearbeiter zu, Gäste nie) */
export function canCreateLinks(role: ShareRole): boolean {
  return role !== 'guest' && canManage(role)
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

/** Was ein Link zeigt: ganzes Projekt oder nur ein Thread als Kopie */
export function linkScopeText(l: Pick<ShareLink, 'threadId' | 'threadTitle'> & Partial<Pick<ShareLink, 'target'>>): string {
  const t = l.target
  if (t && t.kind !== 'thread') {
    const what = t.kind === 'doc' ? 'Doc' : t.kind === 'artifact' ? 'Artefakt' : 'Design'
    return t.title ? `Nur ${what} „${t.title}“` : `Nur ein ${what} (inzwischen gelöscht)`
  }
  if (!l.threadId) return 'Ganzes Projekt'
  return l.threadTitle ? `Nur Thread „${l.threadTitle}“` : 'Nur ein Thread (inzwischen gelöscht)'
}

/** Gehört ein Link zu diesem Stück (Link-Dialog im Kopf)? Ein Artefakt kann auch als „design“ verlinkt sein (Teilen-Dialog) */
export function linkIsFor(l: Pick<ShareLink, 'target'>, target: { kind: LinkTargetOption['kind']; id: string }): boolean {
  const t = l.target
  if (!t || t.id !== target.id) return false
  return target.kind === 'doc' ? t.kind === 'doc' : t.kind === 'artifact' || t.kind === 'design'
}

/** Auswahl „Inhalt des Links“: Wert 'project' oder '<art>:<id>' */
export type LinkTargetValue = 'project' | `${LinkTargetOption['kind']}:${string}`
const TARGET_KIND_LABEL: Record<LinkTargetOption['kind'], string> = { thread: 'Thread', doc: 'Doc', design: 'Design', artifact: 'Artefakt' }

export function linkTargetSelectOptions(options: LinkTargetOption[]): { value: LinkTargetValue; label: string; description?: string }[] {
  return [
    { value: 'project', label: 'Ganzes Projekt', description: 'Alle Threads, Docs und Designs' },
    ...options.map((o) => ({ value: `${o.kind}:${o.id}` as LinkTargetValue, label: `${TARGET_KIND_LABEL[o.kind]} · ${o.title}` }))
  ]
}

/** Wert der Auswahl → Ziel für share.linkCreate (null = ganzes Projekt) */
export function linkTargetOf(v: LinkTargetValue): { kind: LinkTargetOption['kind']; id: string } | null {
  if (v === 'project') return null
  const i = v.indexOf(':')
  return { kind: v.slice(0, i) as LinkTargetOption['kind'], id: v.slice(i + 1) }
}

/** „ – mit 2 Threads, einem Doc und einem Design“ für die Meldung nach „Aus Link übernehmen“ */
export function importedParts(r: Pick<Extract<LinkImportResult, { status: 'imported' }>, 'threads' | 'docs' | 'designs'>): string {
  const n = (k: number, one: string, many: string): string | null => (k === 0 ? null : k === 1 ? `einem ${one}` : `${k} ${many}`)
  const parts = [n(r.threads, 'Thread', 'Threads'), n(r.docs ?? 0, 'Doc', 'Docs'), n(r.designs ?? 0, 'Design', 'Designs')].filter((x): x is string => x !== null)
  if (!parts.length) return ''
  return ` – mit ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} und ${parts[parts.length - 1]}`}`
}

// ---- Wartet auf Freigabe ----

/** Zustand beim Empfänger, solange der Schlüssel fehlt */
export function waitingText(w: ShareWaiting): string {
  if (w.reason === 'code') return w.by ? `Wartet, bis ${w.by} deinen Sicherheitscode bestätigt` : 'Wartet, bis jemand mit Verwaltungsrecht deinen Sicherheitscode bestätigt'
  return w.by ? `Wartet, bis ein Gerät von ${w.by} online ist` : 'Wartet auf den neuen Schlüssel'
}

// ---- Dateien auf diesem Rechner ----

/** Was beim Teilen mit Personen wegfällt (siehe sharedContent in @shared/attachments); Logins/Schlüssel gehen nie in Nachrichten */
export const SHARED_OMITTED = 'Was nicht mitgeht: der Ort von Dateien auf deinem Rechner (aus üblichen Pfaden bleibt nur der Dateiname) und ausgeführte Befehlszeilen.'

/**
 * Hinweis vor dem Teilen: Dateien gehen nicht mit, nur Text. null = es gibt keine.
 * 'share' (Personen): der Text der Nachricht nennt die Datei noch; 'link': Lese-Links lassen auch die Dateinamen weg.
 */
export function localFilesText(info: LocalFilesInfo | null | undefined, via: 'share' | 'link' = 'share'): string | null {
  const n = (info?.attachments ?? 0) + (info?.resultFiles ?? 0)
  if (n <= 0) return null
  const what = n === 1 ? 'Eine Datei auf deinem Rechner bleibt' : `${n} Dateien auf deinem Rechner bleiben`
  return `${what} hier, mitgeteilt wird nur der Text.${via === 'share' ? ' Die anderen sehen höchstens den Dateinamen.' : ''}`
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

/**
 * Speicher beim Server, aufgeteilt für die Abo-Seite: Anteile von Log (Projekte, Nachrichten, Docs) und Dateien an der
 * Grenze in Prozent. Liefert der Server keine Aufteilung (ältere Fassung), ist split null und es gibt nur die Summe.
 */
export function storageSplit(
  usage: { storageBytes: number; storageLogBytes?: number; storageFileBytes?: number },
  limit: number | null
): { total: number; percent: number | null; split: { logBytes: number; fileBytes: number; logPercent: number; filePercent: number } | null } {
  const total = usage.storageBytes
  const percent = usagePercent(total, limit)
  if (typeof usage.storageLogBytes !== 'number' || typeof usage.storageFileBytes !== 'number') return { total, percent, split: null }
  const logBytes = Math.max(0, usage.storageLogBytes)
  const fileBytes = Math.max(0, usage.storageFileBytes)
  // Ohne Grenze: Verhältnis der beiden Teile zueinander (Balken ganz gefüllt); mit Grenze: Anteil an der Grenze, gekappt
  const base = limit === null ? logBytes + fileBytes : limit
  const share = (n: number) => (base <= 0 ? 0 : Math.min(100, (n / base) * 100))
  const logPercent = share(logBytes)
  return { total, percent, split: { logBytes, fileBytes, logPercent, filePercent: Math.min(100 - logPercent, share(fileBytes)) } }
}

/** Farbstufe für einen Füllstand */
export function usageTone(pct: number | null): 'ok' | 'warn' | 'full' {
  if (pct === null || pct < 80) return 'ok'
  return pct >= 100 ? 'full' : 'warn'
}

/** Wie der Server rechnet (1 GB = 1024³ Byte, plans.ts) – sonst stünde bei „1 GB“ Free „1,1 GB“ */
export function formatBytes(n: number): string {
  const units = ['Byte', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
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

/** Vorschau beim Ändern der Plätze: „3 Plätze × 10 € = 30 € / Monat“; null ohne festen Preis */
export function seatsPriceText(pricePerSeat: number | null, currency: string, seats: number, interval: 'month' | 'year' | null): string | null {
  if (pricePerSeat === null || pricePerSeat === 0 || seats < 1) return null
  const per = interval === 'year' ? ' / Jahr' : ' / Monat'
  return `${seats} ${seats === 1 ? 'Platz' : 'Plätze'} × ${formatPrice(pricePerSeat, currency)} = ${formatPrice(pricePerSeat * seats, currency)}${per}`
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
  // „weitere Plätze buchst du unter Abo“ führt ebenso zur Abo-Seite
  return /upgrade|unter Abo\b/i.test(message)
}

// ---- Projekt in eine Organisation verschieben ----

/** Ziel der Verschiebung: Organisation (optional Team) oder zurück in den privaten Bereich */
export interface MoveTarget {
  orgId: string | null
  teamId: string | null
}

/** Wert der Auswahl „Ziel“ für den privaten Bereich (Organisationen haben eigene Kennungen, nie dieses Wort) */
export const PRIVATE_TARGET = 'private'

export type MoveAvailability = 'ok' | 'notManager' | 'noOrgs' | 'notOrgAdmin'

/** Organisationen, in die man Projekte verschieben darf (Eigentümer oder Verwaltende) */
export function adminOrgs<T extends { role: OrgRole }>(orgs: T[]): T[] {
  return orgs.filter((o) => isOrgAdmin(o.role))
}

/**
 * Darf man das Projekt verschieben? Verschieben braucht Verwaltungsrecht am Projekt und – wohin auch immer –
 * eine Organisation, in der man verwaltet. Liegt es schon in einer Organisation, geht zurück in privat auch ohne weitere.
 */
export function moveAvailability(myRole: ShareRole, scope: 'local' | 'private' | 'shared' | 'org', orgs: { role: OrgRole }[]): MoveAvailability {
  if (!canManage(myRole)) return 'notManager'
  if (scope === 'org') return 'ok'
  if (orgs.length === 0) return 'noOrgs'
  return adminOrgs(orgs).length > 0 ? 'ok' : 'notOrgAdmin'
}

/** Hinweis bei 'notOrgAdmin': nennt die Organisationen und wer die Rolle ändern kann */
export function notOrgAdminText(orgs: { name: string; locked?: boolean }[]): string {
  const names = orgs.filter((o) => !o.locked && o.name).map((o) => `„${o.name}“`)
  const base = 'Projekte in eine Organisation legen dürfen dort nur Eigentümer und Verwaltende.'
  if (names.length === 0) return base
  const where = names.length === 1 ? `In ${names[0]}` : `In ${names.slice(0, -1).join(', ')} und ${names[names.length - 1]}`
  return `${base} ${where} bist du Mitglied – bitte die Eigentümer oder Verwaltenden dort, deine Rolle unter Einstellungen → Organisation auf „${ORG_ROLE_LABELS.admin}“ zu setzen.`
}

export function sameTarget(a: MoveTarget, b: MoveTarget): boolean {
  return a.orgId === b.orgId && (a.orgId === null || a.teamId === b.teamId)
}

/**
 * Kopf des Teilen-Dialogs: Ist das Projekt geteilt, und mit wem? Steht ganz oben, damit der Stand ohne Lesen der Abschnitte klar ist.
 * others: Personen außer dir mit Einzelfreigabe; audience: Mitglieder von Organisation oder Team, dich eingerechnet (null = noch nicht geladen).
 */
export function shareStatus(
  scope: 'local' | 'private' | 'shared' | 'org',
  p: { others?: number; orgName?: string | null; teamName?: string | null; audience?: number | null } = {}
): { shared: boolean; title: string; detail: string } {
  if (scope === 'org') {
    const org = p.orgName ? `Organisation „${p.orgName}“` : 'einer Organisation'
    const where = p.teamName ? `Team „${p.teamName}“ in ${org}` : org
    // audience zählt dich mit: ohne weitere Mitglieder sieht niemand sonst das Projekt
    const n = p.audience == null ? null : Math.max(0, p.audience - 1)
    if (n === 0) return { shared: false, title: 'Noch mit niemandem geteilt', detail: `Das Projekt liegt in ${where}, außer dir ist dort aber noch niemand.` }
    const who = n == null ? 'Alle Mitglieder' : n === 1 ? 'Eine weitere Person' : `${n} weitere Personen`
    return { shared: true, title: `Geteilt mit ${where}`, detail: `${who} ${n === 1 ? 'sieht' : 'sehen'} das ganze Projekt mit allen Threads.` }
  }
  const others = p.others ?? 0
  if (scope === 'shared' && others > 0)
    return { shared: true, title: others === 1 ? 'Geteilt mit einer Person' : `Geteilt mit ${others} Personen`, detail: 'Sie sehen das ganze Projekt mit allen Threads.' }
  if (scope === 'local') return { shared: false, title: 'Nicht geteilt', detail: 'Das Projekt liegt nur auf diesem Gerät.' }
  return { shared: false, title: 'Nicht geteilt', detail: 'Nur du siehst das Projekt, auf deinen Geräten.' }
}

/** Team, in dem das Projekt innerhalb seiner Organisation liegt (null = ganze Organisation oder nicht geladen) */
export function projectTeam<T extends { id: string }>(org: { projects: { id: string; teamId: string | null }[]; teams: T[] } | null | undefined, projectId: string): T | null {
  const teamId = org?.projects.find((p) => p.id === projectId)?.teamId ?? null
  return org?.teams.find((t) => t.id === teamId) ?? null
}

/** Wie viele Menschen außer dir sehen das Projekt – ohne den Notfall-Zugang der Organisation (Pseudo-Konto org-recovery:…) */
export function otherPeopleCount(list: { account: string }[], me: string | null | undefined): number {
  return list.filter((m) => m.account !== me && !m.account.startsWith('org-recovery:')).length
}

/** Wo liegt das Projekt gerade – in Worten */
export function locationText(scope: 'local' | 'private' | 'shared' | 'org', orgName?: string | null, teamName?: string | null): string {
  if (scope === 'local') return 'Nur auf diesem Gerät'
  if (scope === 'private') return 'Privat – nur deine Geräte'
  if (scope === 'shared') return 'Mit einzelnen Personen geteilt'
  const org = orgName ? `Organisation „${orgName}“` : 'In einer Organisation'
  return teamName ? `${org} · Team „${teamName}“` : org
}

/**
 * Wer hat nach dem Verschieben Zugriff, wer verliert ihn?
 * currentOthers: E-Mails der anderen Personen, die jetzt Zugriff haben; targetMembers: Mitglieder des Ziels (ohne Bedeutung bei privat).
 */
export function moveConsequences(
  target: MoveTarget,
  names: { orgName?: string | null; teamName?: string | null },
  currentOthers: string[],
  targetMembers: string[]
): { access: string; losing: string[] } {
  const norm = (e: string) => e.trim().toLowerCase()
  const keep = new Set(target.orgId === null ? [] : targetMembers.map(norm))
  const losing = [...new Set(currentOthers.filter((e) => !keep.has(norm(e))))]
  let access: string
  if (target.orgId === null) access = 'Danach haben nur noch deine eigenen Geräte Zugriff.'
  else if (target.teamId) access = `Danach haben alle Mitglieder des Teams „${names.teamName ?? 'Team'}“ Zugriff – auch wer später ins Team kommt.`
  else access = `Danach haben alle Mitglieder der Organisation „${names.orgName ?? 'Organisation'}“ Zugriff – auch wer später dazukommt.`
  return { access, losing }
}

/** Fehler beim Verschieben in Klartext (der Server antwortet technisch) */
export function moveErrorText(message: string): string {
  if (/älteren Schlüsseln|Schlüsselwechsel/i.test(message))
    return 'Nach einem Schlüsselwechsel (zum Beispiel weil jemand entfernt wurde) lässt sich dieses Projekt nicht mehr verschieben. Es bleibt, wo es ist.'
  if (/Schlüssel-Version/i.test(message)) return 'In der Organisation hat sich gerade etwas geändert. Bitte gleich noch einmal versuchen.'
  if (/nach außen/i.test(message)) return 'Die Organisation erlaubt nicht, Projekte aus ihr herauszunehmen.'
  if (/Verschieben dürfen nur|Nur Besitzer und Admins|fehlen in der Organisation die Rechte/i.test(message))
    return 'Verschieben dürfen nur Eigentümer und Verwaltende – im Projekt und in der Organisation.'
  if (/schon in diesem Bereich/i.test(message)) return 'Das Projekt liegt schon dort.'
  if (/Team nicht gefunden/i.test(message)) return 'Dieses Team gibt es nicht mehr. Bitte die Auswahl neu treffen.'
  return message
}

/** Hinweis, wenn die Richtlinie „Teilen nach außen“ das Herausnehmen aus der Organisation sperrt (wie der Server prüft) */
export const LEAVE_ORG_BLOCKED = 'Die Organisation erlaubt das nicht (Richtlinie „Teilen nach außen“ ist aus).'

/** Gesperrt: Projekt liegt in einer Organisation, das Ziel ist eine andere oder privat, und Teilen nach außen ist aus */
export function leavingOrgBlocked(currentOrgId: string | null, targetOrgId: string | null, allowExternalSharing: boolean | undefined): boolean {
  return currentOrgId !== null && targetOrgId !== currentOrgId && allowExternalSharing === false
}

// ---- Wer Zugriff hat: einzelne Personen, ganze Organisation oder ein Team ----

/** Organisation als Ziel im Abschnitt „Wer Zugriff hat“ (teams null = Details noch nicht geladen) */
export interface AccessOrg {
  id: string
  name: string
  memberCount: number
  teams: { id: string; name: string; memberCount: number }[] | null
  /** false: man ist dort nicht Eigentümer oder Verwaltende – die Organisation ist kein wählbares Ziel */
  manage?: boolean
}

export const NOT_ORG_ADMIN_TARGET = 'Ändern dürfen hier nur Eigentümer und Verwaltende der Organisation.'

/** Wert der Auswahl „Wer Zugriff hat“: privat, ganze Organisation oder Team einer Organisation */
export function accessValue(t: MoveTarget): string {
  if (t.orgId === null) return PRIVATE_TARGET
  return t.teamId ? `team:${encodeURIComponent(t.orgId)}:${encodeURIComponent(t.teamId)}` : `org:${encodeURIComponent(t.orgId)}`
}

export function accessTarget(value: string): MoveTarget | null {
  if (value === PRIVATE_TARGET) return { orgId: null, teamId: null }
  const [kind, a, b] = value.split(':')
  if (kind === 'org' && a) return { orgId: decodeURIComponent(a), teamId: null }
  if (kind === 'team' && a && b) return { orgId: decodeURIComponent(a), teamId: decodeURIComponent(b) }
  return null
}

const people = (n: number) => (n === 1 ? '1 Person' : `${n} Personen`)

/**
 * Auswahl „Wer Zugriff hat“: zuerst „Nur eingeladene Personen“, dann je Organisation „Alle in …“ und ihre Teams.
 * blocked: Grund, warum ein Ziel gesperrt ist (Richtlinie der Organisation), sonst undefined.
 * current: Wert des aktuellen Orts – bleibt immer wählbar. Liegt das Projekt in einer Organisation ohne Verwaltungsrecht
 * (manage false), ist außer dem aktuellen Ort nichts wählbar; Organisationen ohne Verwaltungsrecht sind nie Ziel.
 */
export function accessOptions(
  orgs: AccessOrg[],
  blocked: (orgId: string | null) => string | undefined = () => undefined,
  current?: string
): { value: string; label: string; description: string; disabled?: string }[] {
  const currentOrg = current ? accessTarget(current)?.orgId : null
  const sourceLocked = currentOrg ? orgs.find((o) => o.id === currentOrg)?.manage === false : false
  const reason = (value: string, org: AccessOrg | null): string | undefined => {
    if (value === current) return undefined
    if (sourceLocked || org?.manage === false) return NOT_ORG_ADMIN_TARGET
    return blocked(org ? org.id : null)
  }
  const why = reason(PRIVATE_TARGET, null)
  const out: { value: string; label: string; description: string; disabled?: string }[] = [
    { value: PRIVATE_TARGET, label: 'Nur eingeladene Personen', description: why ?? 'Du gibst das Projekt einzeln per E-Mail frei.', disabled: why }
  ]
  for (const o of orgs) {
    const value = accessValue({ orgId: o.id, teamId: null })
    const orgWhy = reason(value, o)
    out.push({ value, label: `Alle in „${o.name}“`, description: orgWhy ?? `Ganze Organisation · ${people(o.memberCount)}, auch wer später dazukommt`, disabled: orgWhy })
    for (const t of o.teams ?? []) {
      const teamValue = accessValue({ orgId: o.id, teamId: t.id })
      const teamWhy = reason(teamValue, o)
      out.push({
        value: teamValue,
        label: `Team „${t.name}“`,
        description: teamWhy ?? `In „${o.name}“ · ${t.memberCount === 0 ? 'noch niemand im Team' : people(t.memberCount)}`,
        disabled: teamWhy
      })
    }
  }
  return out
}
