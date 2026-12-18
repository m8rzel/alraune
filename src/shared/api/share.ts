// Teilen, Links, Abo und Organisationen (Phase 2–4). Hauptprozess: src/main/sync/ (share.ts, orgs.ts, billing.ts),
// Oberfläche: src/renderer/src/components/share/. Wird wie SyncApi in LeitstandApi eingemischt.
// Alles hier setzt phase 'ready' voraus; sonst werfen die Aufrufe „Erst Speicherort und Schlüssel einrichten“.
// Fehlertexte sind Klartext für Menschen. Event bei Änderungen: { type: 'share.updated' }.
import type { HarnessId } from '../types'

/** guest: Gast – nur dieses eine Projekt, liest und kommentiert, sieht von den Mitgliedern nur die Besitzer */
export type ShareRole = 'viewer' | 'guest' | 'commenter' | 'editor' | 'admin' | 'owner'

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
  /** Mit Passwort geschützt (nur auf dem anlegenden Gerät bekannt; sonst false) */
  hasPassword: boolean
  createdAt: string
  updatedAt: string
  expiresAt: string | null
  /** Nur dieser Thread als Kopie (sonst das ganze Projekt); nur auf dem anlegenden Gerät bekannt */
  threadId?: string | null
  threadTitle?: string | null
}

/** Ergebnis von „Aus Link übernehmen“: neues lokales Projekt oder Rückfrage nach dem Passwort */
export type LinkImportResult =
  | { status: 'imported'; projectId: string; title: string; threads: number; messages: number }
  | { status: 'password'; wrong: boolean }

/** Warum ein geteiltes Projekt hier noch nicht lesbar ist: Schlüssel fehlt, bis jemand ihn freigibt */
export interface ShareWaiting {
  /** E-Mail der Person, die freigeben kann (null = unbekannt) */
  by: string | null
  /** 'code' = sie muss deinen Sicherheitscode bestätigen; 'online' = ihr Gerät muss online sein */
  reason: 'code' | 'online'
  /** Sicherheitscode zwischen dir und ihr, zum Vergleichen am Telefon (null = unbekannt) */
  safetyCode: string | null
}

/** Organisation, der ich beigetreten bin, deren Schlüssel ich aber noch nicht habe */
export interface PendingOrg {
  orgId: string
  role: OrgRole
  waiting: ShareWaiting
}

/** Was beim Teilen nicht mitgeht: Dateien und Bilder auf diesem Rechner (nur ihr Name steht im Text) */
export interface LocalFilesInfo {
  /** Anhänge (Dateien, Bilder) in Nachrichten */
  attachments: number
  /** Ergebnis-Dateien von Läufen */
  resultFiles: number
}

export interface SharedWithMe {
  projectId: string
  name: string
  from: { email: string; safetyCode: string; verified: boolean } | null
  role: ShareRole
  orgId: string | null
  since: string
  /** Neuer Schlüssel steht noch aus (z. B. nach einem Schlüsselwechsel) */
  waiting?: ShareWaiting | null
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
  /** storageLogBytes/storageFileBytes: Aufteilung des Speichers (fehlt bei älteren Servern) */
  usage: { devices: number; storageBytes: number; storageLogBytes?: number; storageFileBytes?: number; links: number }
  plans: { tier: Tier; name: string; priceMonthly: number | null; priceYearly: number | null; currency: string; limits: PlanLimits }[]
  /** 'mock' = Attrappe (Entwicklung), es fließt kein Geld */
  provider: 'mock' | 'stripe' | 'none'
}

export type OrgRole = 'owner' | 'admin' | 'member'
/** locked: Schlüssel der Organisation fehlt noch (Name und Projekte erst nach der Freigabe durch einen Admin) */
export interface OrgSummary { id: string; name: string; role: OrgRole; tier: Tier; memberCount: number; locked: boolean }
export interface OrgPolicies {
  requireSafetyCode: boolean
  allowLinks: boolean
  allowExternalSharing: boolean
  /** Erlaubte Harnesses für Projekte der Organisation; null = alle */
  allowedHarnesses: HarnessId[] | null
}
export interface OrgMember { account: string; email: string; role: OrgRole; safetyCode: string | null; verified: boolean; awaitingKeys: boolean; self: boolean }
export interface OrgTeam { id: string; name: string; memberCount: number; members: { account: string; email: string }[] }
export interface OrgInvite { id: string; email: string; role: OrgRole; createdAt: string; expiresAt: string }
/** Ein Teil der aufgeteilten Notfall-Wörter: Kennziffer (1–255) und 24 Wörter gehören zusammen */
export interface OrgRecoveryPart {
  tag: number
  words: string[]
}

export interface OrgDetail extends OrgSummary {
  members: OrgMember[]
  teams: OrgTeam[]
  invites: OrgInvite[]
  policies: OrgPolicies
  hasRecovery: boolean
  /** Warum dieses Gerät der Notfall-Identität keine Schlüssel gibt (fehlende oder ungültige Signatur des Besitzers); null = in Ordnung */
  recoveryProblem: string | null
  seats: { used: number; limit: number | null }
  /** Projekte im Bereich der Organisation */
  projects: { id: string; name: string; teamId: string | null }[]
}
/** orgName ist vor dem Annehmen null: der Name ist mit dem Schlüssel der Organisation verschlossen */
export interface IncomingInvite { id: string; orgName: string | null; role: OrgRole; invitedBy: string; expiresAt: string }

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
  /** Organisationen, deren Schlüssel noch fehlt (Beitritt wartet auf Freigabe durch ein Admin-Gerät) */
  'share.waiting': () => PendingOrg[]
  /** Wie viele Dateien auf diesem Rechner beim Teilen nicht mitgehen (threadId: nur dieser Thread) */
  'share.localFiles': (projectId: string, threadId?: string | null) => LocalFilesInfo
  /** Harnesses, die die Organisation in diesem Projekt nicht erlaubt, mit Hinweis (leer = keine Einschränkung) */
  'share.blockedHarnesses': (projectId: string) => Partial<Record<HarnessId, string>>
  // ---- Phase 2: Links ----
  /** Lese-Link (Momentaufnahme) anlegen; expiresInDays null = ohne Ablauf; threadId = nur dieser Thread als Kopie; password optional (mind. 8 Zeichen) */
  'share.linkCreate': (projectId: string, expiresInDays: number | null, threadId?: string | null, password?: string | null) => ShareLink
  /** Momentaufnahme neu hochladen (gleiche Adresse) */
  'share.linkRefresh': (linkId: string) => ShareLink
  'share.linkDelete': (linkId: string) => boolean
  /** Ablauf eines eigenen Links ändern (Tage ab jetzt; null = ohne Ablauf). Abgelaufene Links lassen sich nicht verlängern. */
  'share.linkSetExpiry': (linkId: string, expiresInDays: number | null) => ShareLink
  /** Link (auch fremder Server, ohne Konto) als eigenes, unabhängiges Projekt übernehmen; password bei Passwort-Links */
  'share.linkImport': (url: string, password?: string | null) => LinkImportResult
  /** Über alraune://link/… angekommene Adresse (geprüft, https/http) einmal abholen; übernommen wird erst nach Bestätigung */
  'share.takeIncomingLink': () => string | null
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
  /** Kontrolle an drei Stellen; part = Teil 0–2, wenn aufgeteilt (sonst die 24 Wörter) */
  'org.confirmRecovery': (orgId: string, check: Record<number, string>, part?: number | null) => OrgDetail
  /** Während des Einrichtens: in 3 Teile aufteilen, 2 genügen (Shamir, Bibliothek shamir-secret-sharing) */
  'org.splitRecovery': (orgId: string) => { parts: OrgRecoveryPart[] }
  /** Kit als PDF über den Speichern-Dialog; part null = die 24 Wörter. false = abgebrochen */
  'org.saveRecoveryPdf': (orgId: string, part: number | null) => boolean
  /** Aus mindestens 2 Teilen den Notfall-Zugang zusammensetzen (geprüft gegen die hinterlegte Notfall-Identität) und den Zugriff auf die Bereiche der Organisation übernehmen */
  'org.restoreRecovery': (orgId: string, parts: { tag: number; words: string }[]) => { words: string[]; regained: { spaces: number; projects: number } }
  /** Wie org.restoreRecovery, aber mit den 24 Notfall-Wörtern am Stück (Notfall-Zugang nicht aufgeteilt verwahrt) */
  'org.restoreRecoveryWords': (orgId: string, words: string) => { words: string[]; regained: { spaces: number; projects: number } }
}
