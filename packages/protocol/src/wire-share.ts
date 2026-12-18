// Vertrag für Phase 2–4 (Teilen, Links, Stufen, Organisationen). Ergänzt wire.ts; alle Pfade unter /v1, angemeldet,
// sofern nicht anders vermerkt. Fehler wie in wire.ts (ErrorWire, code 'limit' bei Stufen-Grenzen → HTTP 402).
// Grundsatz bleibt: der Server sieht keine Inhalte und keine Titel. Namen von Organisationen und Teams sind
// verschlossen (meta, mit dem Bereichs-Schlüssel); E-Mail-Adressen und Rollen sieht er.

import type { PublicIdentityWire, SpaceRole } from './wire'

// =====================================================================
// Phase 2 – Teilen mit Personen
// =====================================================================

/**
 * GET /v1/accounts/lookup?email=<adresse> → AccountLookup | 404
 * Nur Konten mit hinterlegter Identität. Ratenbegrenzt (wie auth/email). Der Client zeigt danach den
 * Sicherheitscode (safety.ts: safetyCode(eigene Signatur-+Box-Schlüssel, fremde Signatur-+Box-Schlüssel)) zum Vergleich außerhalb der App.
 */
export interface AccountLookup { account: string; email: string; identity: PublicIdentityWire }

/**
 * Freigabe eines Bereichs-Schlüssels an ein Mitglied – signiert vom Gewährenden, damit der Server keine
 * fremden Bereiche unterschieben kann. Bytes für die Signatur: grantBytes() in share.ts:
 *   "alraune-grant-v1\n" + space + "\n" + account + "\n" + role + "\n" + keyVersion + "\n" + BLAKE2b-256(sealedKey)
 * sealedKey = sealForPerson(boxPublic des Mitglieds, Bereichs-Schlüssel dieser Version).
 */
export interface MemberGrant {
  account: string
  role: SpaceRole
  keyVersion: number
  sealedKey: string
  /** Kennung (identityId) und signPublic des Gewährenden */
  grantedBy: string
  grantedBySign: string
  sig: string
}

/**
 * POST /v1/spaces { id, kind: 'shared', sealedKey, meta } – wie bisher; meta = verschlossener Name (AAD `<space>/meta`).
 * GET  /v1/spaces → SpaceWire[] erweitert um SpaceShareInfo (alle Bereiche mit Mitgliedschaft).
 * GET  /v1/spaces/:space/members → MemberWire[] (jedes Mitglied darf lesen)
 * POST /v1/spaces/:space/members MemberGrant → 201 | 200 (Rolle/Schlüssel aktualisiert). Nur owner/admin.
 *      Niemand vergibt eine Rolle über seiner eigenen; owner nur durch owner.
 * DELETE /v1/spaces/:space/members/:account → 204. owner/admin, oder das Mitglied selbst (Verlassen).
 *      Danach MUSS ein owner/admin den Schlüssel wechseln (rotate); bis dahin meldet GET …/members `rotationDue: true`.
 * POST /v1/spaces/:space/rotate SpaceRotation → 200. Nur owner/admin. keyVersion = bisherige + 1, sonst 409.
 *      Server ersetzt atomar alle Mitglieds-Schlüssel (fehlt ein aktuelles Mitglied → 409) und legt für jedes Objekt
 *      einen neuen Inhalts-Schlüssel an (ObjectKeyWire). Neue Log-Einträge tragen danach die neue Version.
 */
export interface SpaceShareInfo {
  /** Verschlossener Name (für private Bereiche leer) */
  meta: string
  /** Wer hat mich aufgenommen (fehlt beim Ersteller) */
  grant: MemberGrant | null
  memberCount: number
  /** Organisation, zu der der Bereich gehört (Team- und Org-Bereiche) */
  org: string | null
}
export interface MemberWire {
  account: string
  email: string
  role: SpaceRole
  keyVersion: number
  identity: PublicIdentityWire | null
  grant: MemberGrant | null
  rotationDue: boolean
}
export interface SpaceRotation {
  keyVersion: number
  members: MemberGrant[]
  objects: { id: string; wrappedKey: string }[]
}

/**
 * Objekte haben je Schlüssel-Version einen Inhalts-Schlüssel. ObjectWire.wrappedKey bleibt die aktuelle Version;
 * GET /v1/objects/:id/keys → ObjectKeyWire[] liefert alle (für ältere Einträge).
 * LogEntryWire bekommt `keyVersion` (Version des Inhalts-Schlüssels, mit dem der Eintrag verschlossen ist).
 * POST /v1/objects/:id/log { entries, keyVersion } – keyVersion muss die aktuelle sein, sonst 409 (Client holt neu).
 */
export interface ObjectKeyWire { object: string; keyVersion: number; wrappedKey: string }

/**
 * Rechte, vom Server durchgesetzt: viewer/guest/commenter lesen nur; editor schreibt Log; admin verwaltet Mitglieder; owner alles.
 * guest (Gast) hat die Rechte von commenter, aber: nur in Bereichen 'shared' (ein Projekt je Bereich; solange ein Gast
 * Mitglied ist, nimmt der Bereich kein weiteres Projekt auf → 409), und GET …/members liefert ihm nur die Besitzer und
 * ihn selbst. Er muss kein Mitglied der Organisation sein.
 */
export const ROLE_RANK: Record<SpaceRole, number> = { viewer: 0, guest: 1, commenter: 1, editor: 2, admin: 3, owner: 4 }

/**
 * Ein Projekt teilen: der Client legt einen Bereich 'shared' an und verschiebt das Objekt:
 * POST /v1/objects/:id/move { space, wrappedKey, keyVersion } – nur owner/admin beider Bereiche; das Log bleibt,
 * der Inhalts-Schlüssel wird neu gewickelt (Inhalt bleibt lesbar). Zurück in den privaten Bereich ebenso.
 */
export interface ObjectMove { space: string; wrappedKey: string; keyVersion: number }
// Antwort: ObjectWire. 409 'history': das Objekt hat schon Einträge mehrerer Schlüssel-Versionen (nach einem
// Schlüsselwechsel) – Verschieben geht dann nicht (bewusste Grenze, die App erklärt es).
// POST …/rotate antwortet { keyVersion }.

// =====================================================================
// Phase 2 – Links (nur lesen)
// =====================================================================

/**
 * Ein Link ist eine verschlossene Momentaufnahme. Schlüssel nur im Fragment: https://<server>/l/<id>#<schlüssel>
 * (32 Byte base64url). Der Server sieht den Schlüssel nie.
 * POST   /v1/links { id, object, body, expiresAt|null } → LinkWire        (body = seal(linkKey, Snapshot, AAD `link/<id>`))
 * PUT    /v1/links/:id { body, expiresAt? } → LinkWire                    (Aktualisieren, gleicher Schlüssel)
 * PUT    /v1/links/:id { expiresAt|null } → LinkWire                      (nur Ablauf ändern; abgelaufen → 410)
 * GET    /v1/links → LinkWire[]                                           (eigene)
 * DELETE /v1/links/:id → 204                                              (sofort unerreichbar)
 * GET    /v1/links/:id/body  OHNE Anmeldung → { body, expiresAt } | 410 (abgelaufen) | 404 (gelöscht/unbekannt). Ratenbegrenzt.
 *        Abgelaufene Links verlieren beim Aufräumen sofort den Inhalt und verschwinden 30 Tage später ganz.
 * GET    /l/:id               OHNE Anmeldung → statische Web-Ansicht (server/web/), entschlüsselt im Browser.
 * Links nur, wenn die Organisations-Richtlinie es erlaubt (allowLinks), sonst 403.
 * Optional mit Passwort: body = "p1." + … (share.ts sealLinkWithPassword) statt "a1.…"; für den Server gleich undurchsichtig.
 */
export interface LinkWire { id: string; object: string; size: number; createdAt: string; updatedAt: string; expiresAt: string | null }

/** Inhalt der Momentaufnahme (JSON, verschlossen). Nur Texte, keine Pfade. */
export interface LinkSnapshot {
  v: 1
  title: string
  createdAt: string
  threads: { id: string; title: string; messages: { role: 'user' | 'assistant'; text: string; at: string }[] }[]
  /** „Als Kopie teilen“: nur ein Thread, gedacht zum Übernehmen in die eigene App (die Web-Ansicht hebt das hervor) */
  copy?: true
}

// =====================================================================
// Phase 3 – Stufen (nur beim gehosteten Dienst, HOSTED=true)
// =====================================================================

export type Tier = 'free' | 'pro' | 'team' | 'enterprise'
export interface TierLimits {
  /** null = unbegrenzt */
  devices: number | null
  storageBytes: number | null
  /** Personen, mit denen geteilt werden darf (je Bereich) */
  shareMembers: number | null
  links: number | null
  orgs: boolean
  /** Plätze je Organisation (team/enterprise) */
  seats: number | null
}
/**
 * GET  /v1/billing → BillingWire. Selbst gehostet: { hosted:false, tier:'enterprise', limits: alles null/true }.
 * POST /v1/billing/checkout { tier, interval } → { url } (Zahlungsseite des Anbieters; Attrappe: /billing/mock/<id>)
 * POST /v1/billing/portal → { url } (Abo verwalten/kündigen)
 * POST /v1/billing/webhook OHNE Anmeldung – vom Anbieter; Signatur geprüft (Attrappe: HMAC mit BILLING_MOCK_SECRET)
 * Grenzen werden serverseitig durchgesetzt → 402 { code:'limit', error } mit Klartext („Free erlaubt 2 Geräte“).
 * Preise und Grenzen stehen in der Server-Konfiguration (TIERS_JSON), nie im Code der App.
 */
export interface BillingWire {
  hosted: boolean
  tier: Tier
  status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none'
  renewsAt: string | null
  limits: TierLimits
  /**
   * storageBytes = storageLogBytes + storageFileBytes: Log (Projekte, Nachrichten, Docs) und Dateien (Anhänge, auch
   * angekündigte, noch nicht fertig hochgeladene) in Bereichen, deren Besitzer das Konto ist. Ältere Server liefern die
   * Aufteilung nicht.
   */
  usage: { devices: number; storageBytes: number; storageLogBytes?: number; storageFileBytes?: number; links: number }
  /** Preise in ganzen Währungseinheiten (8 = 8 €), null = auf Anfrage */
  plans: { tier: Tier; name: string; priceMonthly: number | null; priceYearly: number | null; currency: string; limits: TierLimits }[]
  provider: 'mock' | 'stripe' | 'none'
}

// =====================================================================
// Phase 4 – Organisationen
// =====================================================================

export type OrgRole = 'owner' | 'admin' | 'member'
/**
 * Eine Organisation hat einen eigenen Bereich (kind 'org') für gemeinsame Projekte und beliebige Team-Bereiche (kind 'team').
 * POST   /v1/orgs { id, meta, space: { id, sealedKey } } → OrgWire     (Ersteller = owner; Stufe team/enterprise beim Dienst)
 * GET    /v1/orgs → OrgWire[]
 * GET    /v1/orgs/:org → OrgDetailWire (Mitglieder, Teams, Einladungen, Richtlinien)
 * PATCH  /v1/orgs/:org { meta?, policies? } → OrgWire                   (admin+)
 * POST   /v1/orgs/:org/invites { email, role } → InviteWire              (admin+; Mail wie Anmeldecode, in der Entwicklung Log)
 * DELETE /v1/orgs/:org/invites/:id → 204
 * GET    /v1/invites → InviteWire[] (an meine E-Mail-Adresse)
 * POST   /v1/invites/:id/accept → OrgWire   – danach ist das Mitglied „wartet auf Schlüssel“, bis ein admin-Gerät
 *        ihm per MemberGrant (POST /v1/spaces/:space/members) die Bereichs-Schlüssel gibt (passiert automatisch,
 *        sobald ein Admin-Gerät online ist; Sicherheitscode wird dort angezeigt, wenn requireSafetyCode).
 * PATCH  /v1/orgs/:org/members/:account { role } → 200 (admin+, owner nur durch owner; letzter owner bleibt)
 * DELETE /v1/orgs/:org/members/:account → 204   – entfernt auch aus allen Team- und Org-Bereichen; die Bereiche stehen
 *        danach auf rotationDue, ein Admin-Gerät wechselt die Schlüssel.
 * POST   /v1/orgs/:org/teams { space: { id, sealedKey, meta } } → TeamWire;  DELETE /v1/orgs/:org/teams/:space
 * Team-Mitglieder werden über die Bereichs-Mitglieder gepflegt (nur Org-Mitglieder zulässig, sonst 403).
 *
 * Notfall-Zugang: eine eigene Identität der Organisation (24 Wörter, einmal angezeigt, ausdrucken, wie in Phase 1)
 * ist Mitglied (role admin) aller Bereiche der Organisation. Ihr Konto ist ein Pseudo-Konto ohne E-Mail
 * ('org-recovery:<org>').
 * PUT  /v1/orgs/:org/recovery { identity: PublicIdentityWire, endorsement: RecoveryEndorsement } (owner) – die
 *      Signatur muss von der Identität des anfragenden Besitzers stammen (endorseRecovery). Mitglieder prüfen sie selbst
 *      gegen den bei sich bestätigten Besitzer-Schlüssel, bevor sie der Notfall-Identität Schlüssel geben.
 * POST /v1/orgs/:org/recovery/keys RecoveryProof → RecoveryKeysWire (admin+) – Freigaben an die Notfall-Identität.
 * POST /v1/orgs/:org/recovery/claim RecoveryProof & { grants: MemberGrant[] } → { spaces: string[] } (admin+) – trägt
 *      das anfragende Konto mit selbst signierten Freigaben in die Bereiche ein. Rolle höchstens die zur Org-Rolle.
 * RecoveryProof = { at, sig }: sig = signRecoveryClaim(Notfall-Identität, org, eigenes Konto, at), höchstens 5 Minuten alt.
 * Der Server sieht dabei nur versiegelte Schlüssel und Signaturen.
 */
export interface RecoveryEndorsement {
  /** Kennung und signPublic des unterzeichnenden Besitzers */
  by: string
  bySign: string
  sig: string
}
export interface OrgRecoveryWire { identity: PublicIdentityWire; endorsement: RecoveryEndorsement | null }
export interface RecoveryProof { at: number; sig: string }
export interface RecoveryKeysWire { spaces: { space: string; keyVersion: number; grant: MemberGrant | null }[] }
export interface OrgPolicies {
  /** Sicherheitscode muss bestätigt sein, bevor ein Admin-Gerät Schlüssel an neue Mitglieder gibt */
  requireSafetyCode: boolean
  /** Links nach außen erlaubt */
  allowLinks: boolean
  /** Mitglieder dürfen Org-Projekte mit Personen außerhalb teilen */
  allowExternalSharing: boolean
  /**
   * Harnesses, mit denen Projekte der Organisation laufen dürfen (Kennungen wie 'claude-code', 'codex'); null = alle.
   * Der Server speichert und verteilt die Liste nur (Läufe passieren auf den Geräten) – die App hält sich beim Start
   * eines Laufs daran. Regel für kooperative Clients, keine Sperre gegen veränderte Apps. Leere Liste ist unzulässig (400).
   */
  allowedHarnesses: string[] | null
}
/** policies auch in der Liste, damit jedes Mitglieds-Gerät die Richtlinien (z. B. allowedHarnesses) kennt */
export interface OrgWire { id: string; meta: string; role: OrgRole; space: string; createdAt: string; tier: Tier; policies: OrgPolicies }
export interface OrgMemberWire { account: string; email: string; role: OrgRole; identity: PublicIdentityWire | null; awaitingKeys: boolean }
export interface InviteWire { id: string; org: string; orgMeta: string; email: string; role: OrgRole; invitedBy: string; createdAt: string; expiresAt: string }
export interface TeamWire { space: string; meta: string; memberCount: number }
export interface OrgDetailWire extends OrgWire {
  members: OrgMemberWire[]
  teams: TeamWire[]
  invites: InviteWire[]
  policies: OrgPolicies
  hasRecovery: boolean
  /** Notfall-Identität samt Signatur des Besitzers (null = nicht eingerichtet) */
  recovery: OrgRecoveryWire | null
  seats: { used: number; limit: number | null }
}

/** Live-Kanal: zusätzliche Meldungen */
export type LiveShareMessage =
  | { type: 'spaces'; reason: 'member' | 'rotate' | 'move' }
  | { type: 'orgs' }
  | { type: 'billing' }
