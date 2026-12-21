// Reine Helfer für Teilen, Links, Abo und Organisation (ohne React, getestet in tests/share-model.test.ts).
import type { LinkImportResult, LinkTargetOption, LocalFilesInfo, OrgRole, PlanLimits, ShareLink, ShareRole, ShareWaiting, Tier } from '@shared/api/share'
import { translatedLabels } from '../../lib/format'
import { localeTag, t, tn } from '@shared/i18n'

/** A name in typographic quotes of the app language (“…” / „…“) */
const quoted = (name: string): string => t('“{name}”', { name })

/** “A, B and C” */
const listText = (items: string[]): string => (items.length <= 1 ? (items[0] ?? '') : t('{list} and {last}', { list: items.slice(0, -1).join(', '), last: items[items.length - 1] }))

export const ROLE_LABELS: Record<ShareRole, string> = translatedLabels({
  viewer: 'Viewer',
  guest: 'Guest',
  commenter: 'Commenter',
  editor: 'Editor',
  admin: 'Admin',
  owner: 'Owner'
})

export const ROLE_HINTS: Record<ShareRole, string> = translatedLabels({
  viewer: 'Sees the project, chats and results.',
  guest: 'Only this project: reads and comments, sees only the owner among the members. No organization needed.',
  commenter: 'Sees everything and can comment.',
  editor: 'Can run chats and change content.',
  admin: 'Can also manage people and links.',
  owner: 'Created the project.'
})

/** Rollen, die man beim Teilen vergeben kann (Eigentümer wird man nicht per Auswahl) */
export const ASSIGNABLE_ROLES: ShareRole[] = ['viewer', 'guest', 'commenter', 'editor', 'admin']

/** Darf Personen und Links verwalten */
export function canManage(role: ShareRole): boolean {
  return role === 'admin' || role === 'owner'
}

/** Richtlinie „Artefakt-Connectors“: was sie ist und was nicht (Regel für die Apps, keine Sperre) */
export const ARTIFACT_POLICY_HINT =
  'Whether live pages in the organization’s projects may read data from the members’ connectors or change something there. This is a rule the app follows – not a technical lock: a modified app does not stop at it.'

/** Richtlinie „Erlaubte Harnesses“: was sie ist und was nicht (Regel für die Apps, keine Sperre) */
export const HARNESS_POLICY_HINT =
  'Off: the members’ apps start the organization’s projects only with the checked harnesses. This is a rule the app follows – not a technical lock: a modified app does not stop at it.'

/** Lese-Links anlegen und verwalten bietet die App nur, wer Personen verwaltet (der Server lässt Bearbeiter zu, Gäste nie) */
export function canCreateLinks(role: ShareRole): boolean {
  return role !== 'guest' && canManage(role)
}

/** Rolle einer anderen Person ändern bzw. sie entfernen: nur mit Verwaltungsrecht, nie sich selbst, nie den Eigentümer */
export function canEditMember(myRole: ShareRole, member: { role: ShareRole; self: boolean }): boolean {
  return canManage(myRole) && !member.self && member.role !== 'owner'
}

export const ORG_ROLE_LABELS: Record<OrgRole, string> = translatedLabels({
  owner: 'Owner',
  admin: 'Admin',
  member: 'Member'
})

export function isOrgAdmin(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin'
}

// ---- Links ----

export type ExpiryChoice = '1' | '7' | '30' | 'none'
type ExpiryOption = { value: ExpiryChoice; label: string; days: number | null }
export const EXPIRY_OPTIONS: ExpiryOption[] = (
  [
  { value: '1', label: '1 day', days: 1 },
  { value: '7', label: '7 days', days: 7 },
  { value: '30', label: '30 days', days: 30 },
  { value: 'none', label: 'No expiry', days: null }
  ] as ExpiryOption[]
).map((o) => ({
  ...o,
  get label() {
    return t(o.label)
  }
}))

export function expiryDays(choice: ExpiryChoice): number | null {
  return EXPIRY_OPTIONS.find((o) => o.value === choice)?.days ?? null
}

const dateFmt = (iso: string) => new Date(iso).toLocaleDateString(localeTag(), { day: 'numeric', month: 'long', year: 'numeric' })

/** „Läuft am … ab“ / „Abgelaufen“ / „Ohne Ablauf“ */
export function expiryText(expiresAt: string | null, now: Date = new Date()): string {
  if (!expiresAt) return t('No expiry')
  if (new Date(expiresAt).getTime() <= now.getTime()) return t('Expired')
  return t('Expires on {date}', { date: dateFmt(expiresAt) })
}

export function dateText(iso: string): string {
  return dateFmt(iso)
}

/** Was ein Link zeigt: ganzes Projekt oder nur ein Thread als Kopie */
export function linkScopeText(l: Pick<ShareLink, 'threadId' | 'threadTitle'> & Partial<Pick<ShareLink, 'target'>>): string {
  const tg = l.target
  if (tg && tg.kind !== 'thread') {
    if (tg.kind === 'doc') return tg.title ? t('Only doc “{title}”', { title: tg.title }) : t('Only a doc (since deleted)')
    if (tg.kind === 'artifact') return tg.title ? t('Only artifact “{title}”', { title: tg.title }) : t('Only an artifact (since deleted)')
    return tg.title ? t('Only design “{title}”', { title: tg.title }) : t('Only a design (since deleted)')
  }
  if (!l.threadId) return t('Whole project')
  return l.threadTitle ? t('Only thread “{title}”', { title: l.threadTitle }) : t('Only a thread (since deleted)')
}

/** Gehört ein Link zu diesem Stück (Link-Dialog im Kopf)? Ein Artefakt kann auch als „design“ verlinkt sein (Teilen-Dialog) */
export function linkIsFor(l: Pick<ShareLink, 'target'>, target: { kind: LinkTargetOption['kind']; id: string }): boolean {
  const tg = l.target
  if (!tg || tg.id !== target.id) return false
  return target.kind === 'doc' ? tg.kind === 'doc' : tg.kind === 'artifact' || tg.kind === 'design'
}

/** Auswahl „Inhalt des Links“: Wert 'project' oder '<art>:<id>' */
export type LinkTargetValue = 'project' | `${LinkTargetOption['kind']}:${string}`
const TARGET_KIND_LABEL: Record<LinkTargetOption['kind'], string> = translatedLabels({ thread: 'Thread', doc: 'Doc', design: 'Design', artifact: 'Artifact' })

export function linkTargetSelectOptions(options: LinkTargetOption[]): { value: LinkTargetValue; label: string; description?: string }[] {
  return [
    { value: 'project', label: t('Whole project'), description: t('All threads, docs and designs') },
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
  const n = (k: number, one: string, many: string): string | null => (k === 0 ? null : k === 1 ? t(one) : t(many, { count: k }))
  const parts = [n(r.threads, 'one thread', '{count} threads'), n(r.docs ?? 0, 'one doc', '{count} docs'), n(r.designs ?? 0, 'one design', '{count} designs')].filter((x): x is string => x !== null)
  if (!parts.length) return ''
  return t(' – with {parts}', { parts: listText(parts) })
}

// ---- Wartet auf Freigabe ----

/** Zustand beim Empfänger, solange der Schlüssel fehlt */
export function waitingText(w: ShareWaiting): string {
  if (w.reason === 'code') return w.by ? t('Waiting for {who} to confirm your safety code', { who: w.by }) : t('Waiting for someone with admin rights to confirm your safety code')
  return w.by ? t('Waiting for a device of {who} to come online', { who: w.by }) : t('Waiting for the new key')
}

// ---- Dateien auf diesem Rechner ----

/** Was beim Teilen mit Personen wegfällt (siehe sharedContent in @shared/attachments); Logins/Schlüssel gehen nie in Nachrichten */
export const SHARED_OMITTED = 'What is not shared: where files are on your computer (from usual paths only the file name remains) and command lines that were run.'

/**
 * Hinweis vor dem Teilen: Dateien gehen nicht mit, nur Text. null = es gibt keine.
 * 'share' (Personen): der Text der Nachricht nennt die Datei noch; 'link': Lese-Links lassen auch die Dateinamen weg.
 */
export function localFilesText(info: LocalFilesInfo | null | undefined, via: 'share' | 'link' = 'share'): string | null {
  const n = (info?.attachments ?? 0) + (info?.resultFiles ?? 0)
  if (n <= 0) return null
  if (via === 'share')
    return n === 1
      ? t('One file on your computer stays here, only the text is shared. The others see at most the file name.')
      : t('{count} files on your computer stay here, only the text is shared. The others see at most the file name.', { count: n })
  return n === 1 ? t('One file on your computer stays here, only the text is shared.') : t('{count} files on your computer stay here, only the text is shared.', { count: n })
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
  const units = [t('bytes'), 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  const num = i === 0 ? String(Math.round(v)) : v.toLocaleString(localeTag(), { maximumFractionDigits: v < 10 ? 1 : 0 })
  return `${num} ${units[i]}`
}

/**
 * Preis aus der Stufenliste: ganze Währungseinheiten (8 = 8 €), wie der Server sie in plans.ts führt.
 * null = auf Anfrage.
 */
export function formatPrice(amount: number | null, currency: string): string {
  if (amount === null) return t('On request')
  if (amount === 0) return t('Free')
  return amount.toLocaleString(localeTag(), { style: 'currency', currency: currency.toUpperCase() || 'EUR', minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 })
}

/** Vorschau beim Ändern der Plätze: „3 Plätze × 10 € = 30 € / Monat“; null ohne festen Preis */
export function seatsPriceText(pricePerSeat: number | null, currency: string, seats: number, interval: 'month' | 'year' | null): string | null {
  if (pricePerSeat === null || pricePerSeat === 0 || seats < 1) return null
  const vars = { price: formatPrice(pricePerSeat, currency), total: formatPrice(pricePerSeat * seats, currency) }
  return interval === 'year'
    ? tn(seats, '{count} seat × {price} = {total} / year', '{count} seats × {price} = {total} / year', vars)
    : tn(seats, '{count} seat × {price} = {total} / month', '{count} seats × {price} = {total} / month', vars)
}

export const TIER_ORDER: Tier[] = ['free', 'pro', 'team', 'enterprise']

/** Grenzen einer Stufe als kurze Zeilen für den Stufen-Vergleich */
export function limitLines(l: PlanLimits): string[] {
  return [
    l.devices === null ? t('Unlimited devices') : tn(l.devices, '{count} device', '{count} devices'),
    l.storageBytes === null ? t('Unlimited storage') : t('{size} storage', { size: formatBytes(l.storageBytes) }),
    l.shareMembers === null ? t('Share with any number of people') : l.shareMembers === 0 ? t('No sharing with people') : t('Share with up to {count} people', { count: l.shareMembers }),
    l.links === null ? t('Unlimited links') : tn(l.links, '{count} link', '{count} links'),
    l.orgs ? (l.seats === null ? t('Organizations without a seat limit') : t('Organizations up to {count} seats', { count: l.seats })) : t('No organizations')
  ]
}

export const BILLING_STATUS_LABELS: Record<'active' | 'trialing' | 'past_due' | 'canceled' | 'none', string> = translatedLabels(
  {
    active: 'Active',
    trialing: 'Trial',
    past_due: 'Payment due',
    canceled: 'Canceled',
    none: 'No plan'
  },
  'billing'
)

// ---- Fehler ----

/** Fehlertexte, die auf eine höhere Stufe verweisen („… Upgrade …“) */
export function isUpgradeError(message: string): boolean {
  // „weitere Plätze buchst du unter Abo“ / „add more seats under Billing“ führt ebenso zur Abo-Seite
  // (ältere Server schreiben Deutsch, neuere Englisch; die App übersetzt je nach Sprache)
  return /upgrade|unter Abo\b|under Billing\b/i.test(message)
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
  const names = orgs.filter((o) => !o.locked && o.name).map((o) => quoted(o.name))
  if (names.length === 0) return t('Only owners and admins can put projects into an organization.')
  return t('Only owners and admins can put projects into an organization. In {orgs} you are a member – ask the owners or admins there to set your role to “{role}” under Settings → Organization.', {
    orgs: listText(names),
    role: ORG_ROLE_LABELS.admin
  })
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
    const org = p.orgName ? t('organization “{name}”', { name: p.orgName }) : t('an organization')
    const where = p.teamName ? t('team “{team}” in {org}', { team: p.teamName, org }) : org
    // audience zählt dich mit: ohne weitere Mitglieder sieht niemand sonst das Projekt
    const n = p.audience == null ? null : Math.max(0, p.audience - 1)
    if (n === 0) return { shared: false, title: t('Not shared with anyone yet'), detail: t('The project is in {where}, but nobody else is there yet.', { where }) }
    const detail =
      n == null
        ? t('All members see the whole project with all threads.')
        : n === 1
          ? t('One other person sees the whole project with all threads.')
          : t('{count} other people see the whole project with all threads.', { count: n })
    return { shared: true, title: t('Shared with {where}', { where }), detail }
  }
  const others = p.others ?? 0
  if (scope === 'shared' && others > 0)
    return { shared: true, title: others === 1 ? t('Shared with one person') : t('Shared with {count} people', { count: others }), detail: t('They see the whole project with all threads.') }
  if (scope === 'local') return { shared: false, title: t('Not shared'), detail: t('The project is only on this device.') }
  return { shared: false, title: t('Not shared'), detail: t('Only you see the project, on your devices.') }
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
  if (scope === 'local') return t('Only on this device')
  if (scope === 'private') return t('Private – only your devices')
  if (scope === 'shared') return t('Shared with individual people')
  const org = orgName ? t('Organization “{name}”', { name: orgName }) : t('In an organization')
  return teamName ? t('{org} · team “{team}”', { org, team: teamName }) : org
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
  if (target.orgId === null) access = t('Afterwards only your own devices have access.')
  else if (target.teamId) access = t('Afterwards all members of team “{team}” have access – including anyone who joins the team later.', { team: names.teamName ?? t('Team') })
  else access = t('Afterwards all members of organization “{org}” have access – including anyone who joins later.', { org: names.orgName ?? t('Organization') })
  return { access, losing }
}

/** Fehler beim Verschieben in Klartext (der Server antwortet technisch) */
export function moveErrorText(message: string): string {
  if (/älteren Schlüsseln|Schlüsselwechsel|older keys|key rotation/i.test(message))
    return t('After a key change (for example because someone was removed) this project can no longer be moved. It stays where it is.')
  if (/Schlüssel-Version|key version/i.test(message)) return t('Something just changed in the organization. Please try again in a moment.')
  if (/nach außen|outside it\b|external links/i.test(message)) return t('The organization does not allow taking projects out of it.')
  if (/Verschieben dürfen nur|Nur Besitzer und Admins|fehlen in der Organisation die Rechte|may move it|Only owners and admins can move|rights for this in the organization/i.test(message))
    return t('Only owners and admins can move – in the project and in the organization.')
  if (/schon in diesem Bereich|already in this space/i.test(message)) return t('The project is already there.')
  if (/Team nicht gefunden|Team not found/i.test(message)) return t('This team no longer exists. Please choose again.')
  return message
}

/** Hinweis, wenn die Richtlinie „Teilen nach außen“ das Herausnehmen aus der Organisation sperrt (wie der Server prüft) */
export const LEAVE_ORG_BLOCKED = 'The organization does not allow this (policy “Sharing outside” is off).'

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

export const NOT_ORG_ADMIN_TARGET = 'Only owners and admins of the organization can change this.'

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

const people = (n: number) => tn(n, '{count} person', '{count} people')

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
    if (sourceLocked || org?.manage === false) return t(NOT_ORG_ADMIN_TARGET)
    return blocked(org ? org.id : null)
  }
  const why = reason(PRIVATE_TARGET, null)
  const out: { value: string; label: string; description: string; disabled?: string }[] = [
    { value: PRIVATE_TARGET, label: t('Only invited people'), description: why ?? t('You share the project individually by email.'), disabled: why }
  ]
  for (const o of orgs) {
    const value = accessValue({ orgId: o.id, teamId: null })
    const orgWhy = reason(value, o)
    out.push({ value, label: t('Everyone in “{org}”', { org: o.name }), description: orgWhy ?? t('Whole organization · {people}, including anyone who joins later', { people: people(o.memberCount) }), disabled: orgWhy })
    for (const team of o.teams ?? []) {
      const teamValue = accessValue({ orgId: o.id, teamId: team.id })
      const teamWhy = reason(teamValue, o)
      out.push({
        value: teamValue,
        label: t('Team “{team}”', { team: team.name }),
        description: teamWhy ?? t('In “{org}” · {people}', { org: o.name, people: team.memberCount === 0 ? t('nobody in the team yet') : people(team.memberCount) }),
        disabled: teamWhy
      })
    }
  }
  return out
}
