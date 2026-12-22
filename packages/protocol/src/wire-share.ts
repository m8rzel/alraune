// Vertrag für Phase 2–4 (Teilen, Links, Stufen, Organisationen). Ergänzt wire.ts; alle Pfade unter /v1, angemeldet,
// sofern nicht anders vermerkt. Fehler wie in wire.ts (ErrorWire, code 'limit' bei Stufen-Grenzen → HTTP 402).
// Grundsatz bleibt: der Server sieht keine Inhalte und keine Titel. Namen von Organisationen und Teams sind
// verschlossen (meta, mit dem Bereichs-Schlüssel); E-Mail-Adressen und Rollen sieht er.

import { b64, sodium, utf8 } from './sodium'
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
/**
 * Signaturschlüssel aller Mitglieder eines Bereichs, ohne E-Mail-Adressen (GET /v1/spaces/:space/signers) – damit auch ein
 * Gast signierte Einträge (Kommentare) anderer Mitglieder prüfen kann, ohne die Mitgliederliste zu sehen.
 */
export interface SignerWire { account: string; role: SpaceRole; identity: Pick<PublicIdentityWire, 'id' | 'signPublic'> | null }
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
 * Rechte, vom Server durchgesetzt: viewer liest nur; guest/commenter lesen und schreiben nur Kommentar-Einträge
 * (COMMENT_ENTRY_PREFIX); editor schreibt Log; admin verwaltet Mitglieder; owner alles.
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

/** Inhalt der Momentaufnahme (JSON, verschlossen). Texte, Docs, Board-HTML – keine Pfade. */
export interface LinkSnapshot {
  v: 1
  title: string
  createdAt: string
  threads: { id: string; title: string; messages: { role: 'user' | 'assistant'; text: string; at: string }[] }[]
  /** „Als Kopie teilen“: nur ein Thread, gedacht zum Übernehmen in die eigene App (die Web-Ansicht hebt das hervor) */
  copy?: true
  /** Was der Link zeigt (fehlt bei älteren Links: Projekt bzw. mit copy ein Thread) */
  scope?: LinkScope
  /** Markdown-Docs (nur, wenn welche dabei sind) */
  docs?: LinkDoc[]
  /** Designs: Manifest-Auszug und Board-HTML (nur, wenn welche dabei sind). Die Web-Ansicht zeigt Boards nur in <iframe sandbox>. */
  designs?: LinkDesign[]
  /** Ein einzelnes Artefakt (scope 'artifact'): Seite, Markdown, PDF, Bild oder Textdatei. Ältere Web-Ansichten kennen es nicht. */
  artifact?: LinkArtifact
}

/** 'artifact': einzelnes Artefakt ohne design.json (Designs bleiben 'design'); nur Server mit SERVER_FEATURE_ARTIFACT_LINKS */
export type LinkScope = 'project' | 'thread' | 'doc' | 'design' | 'artifact'

/**
 * Web-Ansicht (/l/:id) kennt Links auf einzelne Artefakte (scope 'artifact': Seite, Markdown, PDF, Bild, Text) und
 * erlaubt PDF-Rahmen aus blob:-Adressen. Ältere Server zeigen solche Links nicht – die App legt sie dort nicht an.
 */
export const SERVER_FEATURE_ARTIFACT_LINKS = 'artifact-links'

/**
 * Web-Ansicht lässt Skripte geteilter Seiten laufen (scripts: true): in <iframe sandbox="allow-scripts"> auf einer eigenen
 * Rahmenseite (/l/assets/frame.html, CSP ohne Netz), undurchsichtiger Origin, Inhalt per postMessage. Ältere Server zeigen
 * dieselben Links weiter ohne Skripte – nichts geht kaputt.
 */
export const SERVER_FEATURE_LINK_SCRIPTS = 'link-scripts'

/**
 * Web-Ansicht nimmt Dateien einer Seite bzw. eines Designs mit in den Link (LinkFile: eigene Module, Stylesheets, Bilder,
 * Schriften, Texturen, 3D-Modelle, JSON …) und lässt die Seite im Rahmen darauf zugreifen wie in der Vorschau der App:
 * relative Adressen in HTML, CSS, Modulen, fetch/XHR, Bild-, Ton- und Video-Quellen zeigen auf diese Dateien. Dafür nimmt
 * der Server größere Links an (bis LINK_FILES_SNAPSHOT_MAX_BYTES vor dem Verschließen). Ältere Server: wie bisher.
 */
export const SERVER_FEATURE_LINK_FILES = 'link-files'
/** Obergrenze der Momentaufnahme mit Dateien (JSON vor dem Verschließen); verschlossen base64 knapp ×4/3 */
export const LINK_FILES_SNAPSHOT_MAX_BYTES = 45_000_000
/** Größte verschlossene Momentaufnahme, die ein Server mit SERVER_FEATURE_LINK_FILES annimmt (Standard MAX_LINK_BYTES) */
export const LINK_FILES_SEALED_MAX_BYTES = 64 * 1024 * 1024

/** Datei einer Seite oder eines Designs im Link: MIME-Typ und Inhalt base64 (ohne data:-Vorspann) */
export interface LinkFile {
  t: string
  d: string
}

/** Art des Inhalts eines Artefakt-Links */
export type LinkArtifactType = 'html' | 'markdown' | 'pdf' | 'image' | 'text'

export interface LinkArtifact {
  id: string
  title: string
  type: LinkArtifactType
  /** html: Seite ohne Skripte, eigene Bilder und Stylesheets eingebettet. Die Web-Ansicht zeigt sie nur in <iframe sandbox>. */
  html?: string
  /** markdown, text: der Text */
  text?: string
  /** pdf, image: Inhalt base64 (ohne data:-Vorspann) und MIME-Typ */
  data?: string
  mime?: string
  /** Dateiname (zum Herunterladen) */
  fileName?: string
  /**
   * html: woher der Stand kommt – 'page' (Seite ohne Skripte, so wie sie ist), 'rendered' (fertig gerenderte Vorschau
   * aus der App, Stand renderedAt), 'source' (Live- oder Skriptseite ohne erfassten Stand: Quelltext ohne Skripte)
   */
  source?: 'page' | 'rendered' | 'source'
  /** Zeitpunkt des erfassten Stands (source 'rendered') */
  renderedAt?: string
  /** Bilder, die wegen der Grenzen nur als Platzhalter dabei sind */
  imagesOmitted?: number
  /**
   * html: Skripte sind drin und sollen laufen (Option „Skripte ausführen“ des Links). Die Web-Ansicht zeigt die Seite dann
   * in <iframe sandbox="allow-scripts"> (SERVER_FEATURE_LINK_SCRIPTS), sonst wie bisher ohne Skripte.
   */
  scripts?: true
  /** html mit Skripten: Dateien aus dem Ordner der Seite (Pfad relativ zum Versionsordner, „/“ als Trenner) */
  files?: Record<string, LinkFile>
  /** html: Pfad der Seite selbst im Versionsordner (z. B. index.html) – Ausgangspunkt relativer Adressen */
  path?: string
  /** Dateien, die wegen der Grenzen nicht mitkamen */
  filesOmitted?: number
}

export interface LinkDoc {
  id: string
  title: string
  /** Markdown-Text, lokale Pfade auf den Dateinamen gekürzt */
  markdown: string
  updatedAt: string
}

export interface LinkDesignBoard {
  id: string
  name: string
  group: string | null
  width: number
  height: number
  x?: number
  y?: number
  /** Board-HTML; eigene Bilder als data:-Adresse eingebettet oder durch einen Platzhalter ersetzt (docs/CRYPTO.md) */
  html: string
  /** Mit Dateien (LinkDesign.files): Pfad des Boards im Versionsordner (z. B. boards/start.html), HTML unverändert */
  path?: string
}

export interface LinkDesign {
  id: string
  title: string
  mode?: 'slides' | 'canvas' | 'whiteboard'
  boards: LinkDesignBoard[]
  /** Whiteboard-Elemente (Form wie DesignNote der App; beim Übernehmen erneut geprüft) */
  notes?: unknown[]
  /** Whiteboard als fertige, skriptfreie Seite (nur für die Web-Ansicht) */
  whiteboard?: string
  /** Bilder, die wegen der Grenzen nur als Platzhalter dabei sind */
  imagesOmitted?: number
  /** Boards dürfen ihre Skripte ausführen (wie LinkArtifact.scripts) */
  scripts?: true
  /** Dateien des Designs (wie LinkArtifact.files), nur mit scripts */
  files?: Record<string, LinkFile>
  /** Dateien, die wegen der Grenzen nicht mitkamen */
  filesOmitted?: number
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
  /** größte einzelne Datei (Anhang) in Byte; null = keine Grenze der Stufe (nur BLOB_MAX_BYTES, falls der Betreiber eine setzt). Ältere Server: fehlt */
  fileBytes?: number | null
}
/**
 * GET  /v1/billing → BillingWire. Selbst gehostet: { hosted:false, tier:'enterprise', limits: alles null/true }.
 * POST /v1/billing/checkout { tier, interval } → { url } (Zahlungsseite des Anbieters; Attrappe: /billing/mock/<id>)
 * POST /v1/billing/portal → { url } (Abo verwalten/kündigen)
 * POST /v1/billing/webhook OHNE Anmeldung – vom Anbieter; Signatur geprüft (Attrappe: HMAC mit BILLING_MOCK_SECRET)
 * POST /v1/billing/seats { seats } → BillingWire (Plätze eines Abos je Person ändern, anteilig abgerechnet)
 * POST /v1/billing/cancel → BillingWire (Kündigung zum Periodenende);  POST /v1/billing/resume → BillingWire (zurücknehmen)
 * GET  /v1/billing/invoices → InvoiceWire[] (neueste zuerst)
 * Schonfrist: eine fehlgeschlagene Zahlung lässt die Stufe bis graceUntil bestehen, danach gilt free (downgraded).
 * Über einer Grenze (z. B. Speicher nach Herabstufung) ist das Konto nur lesend: Lesen/Export geht, neues Schreiben → 402.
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
  plans: { tier: Tier; name: string; priceMonthly: number | null; priceYearly: number | null; currency: string; limits: TierLimits; perSeat?: boolean }[]
  provider: 'mock' | 'stripe' | 'none'
  // ---- ab Bezahlen-Ausbau; ältere Server liefern diese Felder nicht ----
  /** gebuchter Zeitraum */
  interval?: 'month' | 'year' | null
  /** gebuchte Plätze (Stufen je Person) */
  seats?: number | null
  /** gekündigt zum Periodenende (renewsAt = Ende); bis dahin gilt die Stufe */
  cancelAtPeriodEnd?: boolean
  /** Zahlung fehlgeschlagen: Stufe gilt bis zu diesem Zeitpunkt weiter (ISO) */
  graceUntil?: string | null
  /** Stufe wurde herabgesetzt, obwohl ein Abo besteht: Schonfrist abgelaufen bzw. Periode nach Kündigung vorbei */
  downgraded?: { from: Tier; reason: 'grace_expired' | 'period_ended' } | null
  /** über einer Grenze: nur Lesen und Export, neues Schreiben wird abgelehnt */
  readOnly?: { storage: boolean; message: string } | null
  /** Rabatt für jährliche Zahlung in Prozent (Anzeige) */
  yearlyDiscountPercent?: number
}

export interface InvoiceWire {
  id: string
  number: string | null
  status: 'paid' | 'open' | 'failed' | 'void'
  /** Beträge in Cent */
  amount: number
  tax: number | null
  currency: string
  createdAt: string
  periodStart: string | null
  periodEnd: string | null
  /** Rechnung beim Anbieter (Stripe: hosted_invoice_url); Attrappe: null */
  url: string | null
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
  /**
   * Connectors in Live-Seiten (Artefakte mit alraune.json): 'off' = keine, 'read' = nur lesende Werkzeuge (Standard),
   * 'on' = auch schreibende (mit Bestätigung je Aufruf), 'auto' = auch schreibende ohne Bestätigung je Aufruf (nur die
   * einmalige Zustimmung je Seite; die App verlangt zusätzlich die Einstellung des Mitglieds). hosts: erlaubte Connector-Hosts (exakt oder '*.example.com',
   * höchstens 50); null = alle, lokale (stdio) Connectors sind bei einer Liste nie erlaubt. Wie allowedHarnesses: nur
   * gespeichert und verteilt, die App hält sich daran. Fehlt das Feld (älterer Server), gilt 'read' ohne Liste.
   */
  artifactConnectors?: ArtifactConnectorPolicy
}
export interface ArtifactConnectorPolicy { mode: 'off' | 'read' | 'on' | 'auto'; hosts: string[] | null }
export const DEFAULT_ARTIFACT_CONNECTORS: ArtifactConnectorPolicy = { mode: 'read', hosts: null }
/** Host in der Richtlinie: exakt oder *.domain (mindestens zwei Labels nach *.) */
export const ARTIFACT_HOST_RE = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/
/** Eingang prüfen; null = ungültig */
export function parseArtifactConnectors(v: unknown): ArtifactConnectorPolicy | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (o.mode !== 'off' && o.mode !== 'read' && o.mode !== 'on' && o.mode !== 'auto') return null
  if (o.hosts === null || o.hosts === undefined) return { mode: o.mode, hosts: null }
  if (!Array.isArray(o.hosts) || o.hosts.length === 0 || o.hosts.length > 50) return null
  const hosts = o.hosts.map((h) => (typeof h === 'string' ? h.trim().toLowerCase() : ''))
  if (!hosts.every((h) => h.length <= 253 && ARTIFACT_HOST_RE.test(h) && !(h.startsWith('*.') && h.split('.').length < 3))) return null
  return { mode: o.mode, hosts: [...new Set(hosts)] }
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
  | { type: 'spaces'; reason: 'member' | 'rotate' | 'move' | 'rights' }
  | { type: 'orgs' }
  | { type: 'billing' }

// =====================================================================
// Rechte je Artefakt (Doc, Design, Whiteboard) innerhalb eines geteilten Projekts
// =====================================================================

/**
 * Docs, Designs und Whiteboards liegen als Yjs-Einträge im Log ihres Projekts (wire.ts, COMPACTABLE_PREFIX). Damit der
 * Server das Schreiben an einem einzelnen Artefakt sperren kann, trägt jede Yjs-Kennung eine Artefakt-Marke:
 *   ARTIFACT_ENTRY_PREFIX + tag (22 Zeichen) + hash (22 Zeichen)
 *   tag = base64url(BLAKE2b-128("alraune-artifact-v1\n" + Objekt-ID + "\n" + doc))   (doc: 'doc:<id>' | 'design:<id>')
 * Die Marke ist ohne Schlüssel berechnet (sie bleibt über Schlüsselwechsel gleich); der Server erfährt daraus, welche
 * Einträge zum selben Artefakt gehören (nicht zu welchem: die IDs sind zufällig, ~71 Bit). Die Kennung ist Teil der AAD
 * (`<objekt-id>/<eintrag-id>`), und Empfänger prüfen tag == artifactTag(Objekt, doc des Inhalts) – eine falsche oder
 * fehlende Marke an einem eingeschränkten Artefakt wird verworfen.
 *
 * Rechte sind nur Einschränkungen nach unten (nie mehr als die Rolle im Bereich) und gelten nur für editor; owner und
 * admin verwalten sie und sind nicht einschränkbar. account '*' = alle Mitglieder mit Schreibrecht (außer owner/admin).
 *   GET /v1/objects/:id/rights → ArtifactRightWire[]  (Mitglieder; wer nicht verwaltet, sieht nur eigene und '*')
 *   PUT /v1/objects/:id/rights { tag, account, role: 'viewer' | 'commenter' | null } → ArtifactRightWire[]
 *       nur owner/admin; null hebt die Einschränkung auf
 * Beim Anhängen (POST …/log) und Verdichten (POST …/compact) lehnt der Server Einträge mit einer Marke ab, an der das
 * Konto nur lesen/kommentieren darf (403). Wer an irgendeinem Artefakt des Objekts eingeschränkt ist, darf keine
 * Yjs-Einträge ohne Marke (ältere Clients) anhängen oder verdichten.
 *
 * Lesen lässt sich so NICHT einschränken: Wer das Projekt hat, hat den Inhalts-Schlüssel und kann jedes Artefakt
 * entschlüsseln. Nur ein eigener Bereich (eigenes Projekt) oder ein Lese-Link gibt einem Artefakt einen eigenen Schlüssel.
 */
export const ARTIFACT_ENTRY_PREFIX = 'yjs-a'
export const ARTIFACT_TAG_LEN = 22
export type ArtifactRole = 'viewer' | 'commenter'
export const ARTIFACT_ALL = '*'
export interface ArtifactRightWire { tag: string; account: string; role: ArtifactRole }
const TAG_RE = /^[A-Za-z0-9_-]{22}$/

/** Marke eines Artefakts (siehe oben) */
export async function artifactTag(objectId: string, doc: string): Promise<string> {
  const s = await sodium()
  return b64(s.crypto_generichash(16, utf8(`alraune-artifact-v1\n${objectId}\n${doc}`), null))
}
/** Yjs-Kennung mit Marke */
export function artifactEntryId(tag: string, hash: string): string {
  return ARTIFACT_ENTRY_PREFIX + tag + hash
}
/** Marke aus einer Eintrags-Kennung; null bei Kennungen ohne Marke (ältere Clients, gewöhnliche Datensätze) */
export function artifactTagOf(entryId: string): string | null {
  if (!entryId.startsWith(ARTIFACT_ENTRY_PREFIX) || entryId.length !== ARTIFACT_ENTRY_PREFIX.length + 2 * ARTIFACT_TAG_LEN) return null
  const tag = entryId.slice(ARTIFACT_ENTRY_PREFIX.length, ARTIFACT_ENTRY_PREFIX.length + ARTIFACT_TAG_LEN)
  return TAG_RE.test(tag) ? tag : null
}
export const isArtifactTag = (v: unknown): v is string => typeof v === 'string' && TAG_RE.test(v)

/**
 * Speicher von Live-Seiten, nur von Admins beschreibbar (`storeadmin:<artefakt>`): eigenes Präfix, sonst wie oben
 *   STORE_ADMIN_ENTRY_PREFIX + tag + hash   (tag = artifactTag(Objekt, 'storeadmin:<artefakt>'))
 * Der Server nimmt solche Einträge (Anhängen und Verdichten) nur von owner/admin an; Artefakt-Rechte gelten an der Marke
 * wie bei yjs-a. Clients senden das Präfix nur, wenn der Server SERVER_FEATURE_STORE_ADMIN meldet (ServerInfo.features).
 */
export const STORE_ADMIN_ENTRY_PREFIX = 'yjs-s'
export const SERVER_FEATURE_STORE_ADMIN = 'store-admin-entries'
export function storeAdminEntryId(tag: string, hash: string): string {
  return STORE_ADMIN_ENTRY_PREFIX + tag + hash
}
/** Marke einer Admin-Speicher-Kennung; null bei allen anderen */
export function storeAdminTagOf(entryId: string): string | null {
  if (!entryId.startsWith(STORE_ADMIN_ENTRY_PREFIX) || entryId.length !== STORE_ADMIN_ENTRY_PREFIX.length + 2 * ARTIFACT_TAG_LEN) return null
  const tag = entryId.slice(STORE_ADMIN_ENTRY_PREFIX.length, STORE_ADMIN_ENTRY_PREFIX.length + ARTIFACT_TAG_LEN)
  return TAG_RE.test(tag) ? tag : null
}
/** Marke einer Yjs-Kennung, gleich welches Präfix (yjs-a oder yjs-s); null ohne Marke */
export const crdtTagOf = (entryId: string): string | null => artifactTagOf(entryId) ?? storeAdminTagOf(entryId)

// =====================================================================
// Kommentare an Docs, Designs und Whiteboards
// =====================================================================

/**
 * Kommentare (samt Antworten, Erledigt-Status und Löschvermerk) liegen als gewöhnliche Datensätze im Log ihres Projekts,
 * aber mit eigener Kennung, damit der Server „Nur kommentieren“ durchsetzen kann, ohne Inhalte zu sehen:
 *   COMMENT_ENTRY_PREFIX + tag (22 Zeichen, dieselbe Artefakt-Marke wie bei Yjs) + hash (22 Zeichen)
 * Der Server nimmt solche Einträge an von owner/admin/editor sowie von commenter/guest des Bereichs – außer das Konto
 * (oder '*') ist an dieser Marke auf 'viewer' eingeschränkt. 'commenter' an der Marke sperrt nur Yjs-Einträge.
 * Projekt-Leser (viewer) schreiben gar nichts; commenter/guest nur Kommentar-Einträge.
 * Empfänger prüfen: Kommentar-Datensätze gelten nur unter dieser Kennung mit der Marke ihres Docs/Designs, und unter
 * dieser Kennung gilt nur ein Kommentar-Datensatz (sonst schriebe ein Kommentierender z. B. Nachrichten oder Yjs).
 * Kommentare tragen nicht verdichtbare Kennungen: POST …/compact löscht sie nie.
 */
export const COMMENT_ENTRY_PREFIX = 'cmt-a'
/** Kommentar-Kennung mit Marke */
export function commentEntryId(tag: string, hash: string): string {
  return COMMENT_ENTRY_PREFIX + tag + hash
}
/** Marke aus einer Kommentar-Kennung; null bei allen anderen Kennungen */
export function commentTagOf(entryId: string): string | null {
  if (!entryId.startsWith(COMMENT_ENTRY_PREFIX) || entryId.length !== COMMENT_ENTRY_PREFIX.length + 2 * ARTIFACT_TAG_LEN) return null
  const tag = entryId.slice(COMMENT_ENTRY_PREFIX.length, COMMENT_ENTRY_PREFIX.length + ARTIFACT_TAG_LEN)
  return TAG_RE.test(tag) ? tag : null
}
