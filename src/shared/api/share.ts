// Teilen, Links, Abo und Organisationen (Phase 2–4). Hauptprozess: src/main/sync/ (share.ts, orgs.ts, billing.ts),
// Oberfläche: src/renderer/src/components/share/. Wird wie SyncApi in LeitstandApi eingemischt.
// Alles hier setzt phase 'ready' voraus; sonst werfen die Aufrufe „Erst Speicherort und Schlüssel einrichten“.
// Fehlertexte sind Klartext für Menschen. Event bei Änderungen: { type: 'share.updated' }.

export type ShareRole = 'viewer' | 'commenter' | 'editor' | 'admin' | 'owner'

export interface ShareMember {
  account: string
  email: string
  role: ShareRole
  /** Sicherheitscode zum Vergleichen außerhalb der App (6 Gruppen à 5 Ziffern) */
  safetyCode: string | null
  /** Hier am Gerät bestätigt („Code stimmt“) */
  verified: boolean
  /** Eingeladen/aufgenommen, aber noch ohne Schlüssel (wartet auf ein Admin-Gerät) */
  awaitingKey: boolean
  self: boolean
}

export interface ProjectShare {
  projectId: string
  /** 'private' = nur eigene Geräte; 'shared' = mit Personen; 'org' = in einer Organisation */
  scope: 'local' | 'private' | 'shared' | 'org'
  orgId: string | null
  myRole: ShareRole
  members: ShareMember[]
  links: ShareLink[]
  /** Schlüsselwechsel nach Entfernen steht noch aus (läuft automatisch, sobald ein berechtigtes Gerät online ist) */
  rotationDue: boolean
}

export interface ShareLink {
  id: string
  /** Vollständige Adresse inkl. Schlüssel nach # – nur auf diesem Gerät bekannt (null auf anderen Geräten) */
  url: string | null
  createdAt: string
  updatedAt: string
  expiresAt: string | null
}

export interface SharedWithMe {
  projectId: string
  name: string
  from: { email: string; safetyCode: string; verified: boolean } | null
  role: ShareRole
  orgId: string | null
  since: string
}

export type Tier = 'free' | 'pro' | 'team' | 'enterprise'
export interface PlanLimits { devices: number | null; storageBytes: number | null; shareMembers: number | null; links: number | null; orgs: boolean; seats: number | null }
export interface BillingInfo {
  /** false = eigener Server: keine Grenzen, keine Abo-Seite nötig */
  hosted: boolean
  tier: Tier
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none'
  renewsAt: string | null
  limits: PlanLimits
  usage: { devices: number; storageBytes: number; links: number }
  plans: { tier: Tier; name: string; priceMonthly: number | null; priceYearly: number | null; currency: string; limits: PlanLimits }[]
  /** 'mock' = Attrappe (Entwicklung), es fließt kein Geld */
  provider: 'mock' | 'stripe' | 'none'
}

export type OrgRole = 'owner' | 'admin' | 'member'
export interface OrgSummary { id: string; name: string; role: OrgRole; tier: Tier; memberCount: number }
export interface OrgPolicies { requireSafetyCode: boolean; allowLinks: boolean; allowExternalSharing: boolean }
export interface OrgMember { account: string; email: string; role: OrgRole; safetyCode: string | null; verified: boolean; awaitingKeys: boolean; self: boolean }
export interface OrgTeam { id: string; name: string; memberCount: number; members: { account: string; email: string }[] }
export interface OrgInvite { id: string; email: string; role: OrgRole; createdAt: string; expiresAt: string }
export interface OrgDetail extends OrgSummary {
  members: OrgMember[]
  teams: OrgTeam[]
  invites: OrgInvite[]
  policies: OrgPolicies
  hasRecovery: boolean
  seats: { used: number; limit: number | null }
  /** Projekte im Bereich der Organisation */
  projects: { id: string; name: string; teamId: string | null }[]
}
export interface IncomingInvite { id: string; orgName: string; role: OrgRole; invitedBy: string; expiresAt: string }

export interface ShareApi {
  // ---- Phase 2: Personen ----
  /** Teilen-Stand eines Projekts (lokal: scope 'local') */
  'share.get': (projectId: string) => ProjectShare
  /** Person per E-Mail suchen → Sicherheitscode zum Vergleichen, bevor geteilt wird; null = kein Konto mit Schlüssel */
  'share.lookup': (email: string) => { email: string; safetyCode: string } | null
  /** Projekt mit einer Person teilen (macht aus privat → geteilt, falls nötig) */
  /** confirmedCode: eben verglichener Sicherheitscode; passt er nicht mehr zur Identität, wird nicht geteilt */
  'share.add': (projectId: string, email: string, role: ShareRole, confirmedCode?: string) => ProjectShare
  'share.setRole': (projectId: string, account: string, role: ShareRole) => ProjectShare
  /** Person entfernen; der Schlüssel wird danach gewechselt (alte Inhalte, die sie schon hatte, bleiben bei ihr) */
  'share.remove': (projectId: string, account: string) => ProjectShare
  /** Sicherheitscode als verglichen markieren */
  /** shownCode: der angezeigte, verglichene Code */
  'share.verify': (account: string, shownCode: string) => boolean
  /** Ein geteiltes Projekt verlassen (bleibt lokal als Kopie, wird nicht mehr abgeglichen) */
  'share.leave': (projectId: string) => boolean
  'share.withMe': () => SharedWithMe[]
  // ---- Phase 2: Links ----
  /** Lese-Link (Momentaufnahme) anlegen; expiresInDays null = ohne Ablauf */
  'share.linkCreate': (projectId: string, expiresInDays: number | null) => ShareLink
  /** Momentaufnahme neu hochladen (gleiche Adresse) */
  'share.linkRefresh': (linkId: string) => ShareLink
  'share.linkDelete': (linkId: string) => boolean
  // ---- Phase 3: Abo ----
  'billing.get': () => BillingInfo
  /** Öffnet die Zahlungsseite im Browser; bei der Attrappe gleich auf der lokalen Testseite */
  'billing.checkout': (tier: Tier, interval: 'month' | 'year') => { url: string }
  'billing.portal': () => { url: string }
  // ---- Phase 4: Organisationen ----
  'org.list': () => OrgSummary[]
  'org.get': (orgId: string) => OrgDetail
  'org.create': (name: string) => OrgSummary
  'org.rename': (orgId: string, name: string) => OrgSummary
  'org.setPolicies': (orgId: string, p: OrgPolicies) => OrgDetail
  'org.invite': (orgId: string, email: string, role: OrgRole) => OrgDetail
  'org.cancelInvite': (orgId: string, inviteId: string) => OrgDetail
  'org.invites': () => IncomingInvite[]
  'org.accept': (inviteId: string) => OrgSummary
  'org.setRole': (orgId: string, account: string, role: OrgRole) => OrgDetail
  /** Mitglied entfernen: aus allen Teams und Bereichen, danach Schlüsselwechsel */
  'org.removeMember': (orgId: string, account: string) => OrgDetail
  'org.leave': (orgId: string) => boolean
  'org.createTeam': (orgId: string, name: string) => OrgDetail
  'org.deleteTeam': (orgId: string, teamId: string) => OrgDetail
  'org.setTeamMember': (orgId: string, teamId: string, account: string, on: boolean) => OrgDetail
  /** Projekt in die Organisation (optional in ein Team) verschieben; null = zurück in den privaten Bereich */
  'org.moveProject': (projectId: string, orgId: string | null, teamId: string | null) => ProjectShare
  /** Notfall-Zugang einrichten: 24 Wörter, genau einmal angezeigt */
  'org.createRecovery': (orgId: string) => { words: string[] }
  'org.confirmRecovery': (orgId: string, check: Record<number, string>) => OrgDetail
}
