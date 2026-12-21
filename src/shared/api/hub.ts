// IPC-Kanäle und Typen für Phase 4: Bibliothek, Docs, geplante Aufgaben, Connectors.
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { DownloadFormat } from '../download'
import type { Artifact, HarnessId } from '../types'

/** Artefakt-Karte im Verlauf (Thread, Projekt-Chat): Stand, Ort und bei Designs die Boards. */
export interface ArtifactCardInfo {
  id: string
  title: string
  projectId: string
  projectName: string
  kind: Artifact['kind']
  version: number
  isDesign: boolean
  slides: boolean
  /** Whiteboard: Notizen, Bereiche und Verbinder statt Boards; dann zählt notes. */
  whiteboard?: boolean
  notes?: number
  boards: { id: string; name: string }[]
}

/** Eigener MCP-Server (Connector), der für alle Harnesses gilt. Zugangsdaten trägt nur der Nutzer selbst ein. */
export interface McpServerSpec {
  /** Eindeutiger Name, nur [a-z0-9_-]. */
  name: string
  /** sse = alter MCP-Transport (2024-11-05); geht nur über Leitstands Brücke, Harnesses bekommen dann http */
  transport: 'http' | 'stdio' | 'sse'
  /** http/sse: URL */
  url?: string
  /** stdio: Befehl und Argumente */
  command?: string
  args?: string[]
  /** Kopfzeilen (http) bzw. Umgebungsvariablen (stdio); Werte kommen aus dem Connector-Speicher. */
  headers?: Record<string, string>
  env?: Record<string, string>
}

// ---------- Bibliothek ----------

/** Herkunft eines Artefakts. thread/coordinator = in Leitstand erzeugt, der Rest importiert. */
export type ArtifactSource = 'thread' | 'coordinator' | 'upload' | 'link' | 'chatgpt' | 'gemini' | 'v0'
/** English labels; show them with t(). */
export const ARTIFACT_SOURCE_LABELS: Record<ArtifactSource, string> = {
  thread: 'Thread',
  coordinator: 'Coordinator',
  upload: 'Upload',
  link: 'Link',
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  v0: 'v0'
}
/** Quellen, die man beim Import wählen kann. */
export const IMPORT_SOURCES: ArtifactSource[] = ['upload', 'link', 'chatgpt', 'gemini', 'v0']

export interface HubArtifact extends Artifact {
  source: ArtifactSource
  /** Ursprungs-URL bei Link-Importen (sonst null). */
  originUrl: string | null
  commentCount: number
  /** Mehrseitiges Design (Boards, siehe hub/design.ts) */
  isDesign?: boolean
}

// ---------- Designs (mehrseitige Artefakte) ----------

export const DESIGN_BOARD_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
/** Pin auf einer einfachen HTML-Seite (kein Design): steht statt einer Board-id */
export const PAGE_PIN_BOARD = '_page'
/** Pin auf einem Whiteboard (keine Boards): x/y in Leinwand-Koordinaten, anchor = Element-ID, falls auf eines geklickt */
export const WHITEBOARD_PIN_BOARD = '_wb'

export interface DesignBoard {
  /** Stabil: beim Anlegen aus dem Namen, danach unveränderlich */
  id: string
  name: string
  /** Einstufige Gruppe, z. B. „Onboarding“; null = oben ohne Gruppe */
  group: string | null
  width: number
  height: number
  /** Lage auf der Leinwand seiner Gruppe; fehlt = automatisch in einer Reihe */
  x?: number
  y?: number
  /** Abspielen: füllt das Fenster (z. B. responsive Webseiten) statt in fester Größe eingepasst zu werden */
  fill?: boolean
  /** Abspielen: Prototyp – Klicks gehen an die Seite, Links auf andere Boards springen dorthin */
  interactive?: boolean
  /** Gesperrt: auf der Leinwand nicht verschiebbar, nicht löschbar */
  locked?: boolean
  /** Dieses Board ist das Vorschaubild des Designs (höchstens eins; sonst das erste) */
  cover?: boolean
  /** Gruppe auf der Leinwand (⌘G): Boards und Elemente mit derselben Kennung werden zusammen gewählt und bewegt */
  cluster?: string
  /**
   * Nur in der Ansicht der App, nie gespeichert: die Seite hat Skripte oder Bedienelemente – beim Abspielen gehen Klicks,
   * Tasten und Mausrad an sie, auch ohne „Prototyp“
   */
  scripted?: boolean
}

export type DesignShape = 'rect' | 'ellipse' | 'arrow'

/** Feste Farben der Notizzettel und Bereiche (Whiteboard); fehlt = gelb */
export type NoteColor = 'yellow' | 'orange' | 'green' | 'blue' | 'purple' | 'pink' | 'gray'
export const NOTE_COLORS: readonly NoteColor[] = ['yellow', 'orange', 'green', 'blue', 'purple', 'pink', 'gray']

/**
 * Freies Element auf der Leinwand: Notizzettel, Text, Form, Stiftzeichnung, Bereich (Rahmen mit Überschrift) oder
 * Verbinder (Linie von einem Element zum anderen, folgt beim Verschieben).
 */
export interface DesignNote {
  id: string
  group: string | null
  kind: 'note' | 'heading' | 'shape' | 'drawing' | 'frame' | 'connector'
  text: string
  x: number
  y: number
  width: number
  /** Formen und Zeichnungen: Höhe des Rahmens */
  height?: number
  /** Formen: Rechteck, Ellipse oder Pfeil */
  shape?: DesignShape
  /** Zeichnungen: Punkte x0,y0,x1,y1,… relativ zu x/y; Pfeil: genau Anfang und Spitze */
  points?: number[]
  /** Formen: Füllfarbe (#rrggbb); fehlt = durchsichtig */
  fill?: string
  /** Formen und Zeichnungen: Linienfarbe (#rrggbb); fehlt = Textfarbe */
  stroke?: string
  /** Gruppe auf der Leinwand (⌘G), wie bei Boards */
  cluster?: string
  /** Notizzettel und Bereiche: Farbe aus der festen Palette */
  color?: NoteColor
  /** Verbinder: ID des Start- und des Zielelements; text = Beschriftung */
  from?: string
  to?: string
}

/**
 * canvas: Boards nebeneinander auf Leinwänden (App-Designs); slides: eins nach dem anderen (Folien);
 * whiteboard: nur Notizen, Bereiche und Verbinder auf der Leinwand, ohne Boards
 */
export type DesignMode = 'canvas' | 'slides' | 'whiteboard'

export interface DesignManifest {
  format: 'leitstand-design'
  version: 1
  title: string
  mode?: DesignMode
  boards: DesignBoard[]
  notes?: DesignNote[]
}

export const DESIGN_BOARD_GAP = 120

/** Alter HTML-Entwurf in der Bearbeitungsfläche: eine Seite unter dieser Board-ID, bis die erste Änderung ihn umwandelt */
export const DRAFT_BOARD_ID = 'seite'

/** Lage jedes Boards auf seiner Leinwand: gespeicherte Position oder automatisch rechts neben dem vorigen. */
export function designLayout(boards: DesignBoard[]): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  for (const g of designGroups(boards)) {
    let right = 0
    for (const b of g.boards) {
      if (b.x !== undefined && b.y !== undefined) {
        out.set(b.id, { x: b.x, y: b.y })
        right = Math.max(right, b.x + b.width + DESIGN_BOARD_GAP)
      }
    }
    for (const b of g.boards) {
      if (out.has(b.id)) continue
      out.set(b.id, { x: right, y: 0 })
      right += b.width + DESIGN_BOARD_GAP
    }
  }
  return out
}

/** Boards nach Gruppen in Manifest-Reihenfolge, ohne Gruppe zuerst – gleiche Ordnung in Übersicht und Seitenliste. */
export function designGroups(boards: DesignBoard[]): { group: string | null; boards: DesignBoard[] }[] {
  const out: { group: string | null; boards: DesignBoard[] }[] = []
  const none = boards.filter((b) => !b.group)
  if (none.length) out.push({ group: null, boards: none })
  for (const b of boards) {
    if (!b.group) continue
    const g = out.find((x) => x.group === b.group)
    if (g) g.boards.push(b)
    else out.push({ group: b.group, boards: [b] })
  }
  return out
}

export interface DesignView {
  artifactId: string
  title: string
  version: number
  /** false = ältere Version (nur ansehen) */
  current: boolean
  manifest: DesignManifest
  /** Alter HTML-Entwurf, gezeigt als ein Board (DRAFT_BOARD_ID); die erste Änderung wandelt ihn in ein Design um */
  draft?: boolean
  /** Projekt des Designs (Anzeige „Gerade auch bearbeitet von …“) */
  projectId?: string
  /** Geteiltes Projekt, Rechte je Artefakt: hier nur lesen bzw. kommentieren (current ist dann false) */
  locked?: 'viewer' | 'commenter'
  /** Nur in der Antwort auf eine Änderung: sie beruhte auf einem überholten Stand und wurde zusammengeführt */
  merge?: DesignMergeInfo
}

/**
 * Wie bei Claude je nach Art des Dokuments: eine einfache HTML-Seite (Übersicht, Bericht, Daten) oder ein Design aus genau
 * einer fensterfüllenden Seite öffnet als volle, scrollbare Seite. Leinwand nur für Designs mit festen Boards, mehrere
 * Boards, Folien und Whiteboards.
 */
export function designOpensAsPage(v: DesignView): boolean {
  if (v.draft) return true
  const m = v.manifest
  return (!m.mode || m.mode === 'canvas') && m.boards.length === 1 && !!m.boards[0]?.fill && !m.notes?.length
}

/** Zusammenführen einer Änderung auf überholtem Stand (gleiche Regeln wie im Abgleich, docs/CRYPTO.md) */
export interface DesignMergeInfo {
  /** Version, auf der die Änderung beruhte */
  from: number
  /** Dasselbe Board bzw. Element auf beiden Seiten geändert: eine Fassung gilt als Ganzes */
  conflicts: { kind: 'title' | 'mode' | 'board' | 'note'; id: string; label: string; kept: 'mine' | 'theirs' }[]
  /** Board-HTML, das beide Seiten geändert haben (zeichengenau zusammengeführt) */
  mergedHtml: string[]
  /** Boards, deren gespeichertes HTML jetzt anders ist als das gesendete (Editor neu laden) */
  rebased: string[]
}

export interface DesignBoardInput {
  name: string
  group?: string | null
  html: string
  width?: number
  height?: number
}

export interface DesignChange {
  /** Board-Inhalte ersetzen; baseHtml: Text, von dem diese Fassung ausging (Board-Editor nach einem Zusammenführen) */
  setHtml?: { id: string; html: string; baseHtml?: string }[]
  /** Neue Boards; after = Board-ID, hinter der sie eingefügt werden (sonst ans Ende); x/y = Lage auf der Leinwand */
  add?: (DesignBoardInput & { after?: string; x?: number; y?: number })[]
  /** Umbenennen, Gruppe, Größe, Lage auf der Leinwand */
  update?: { id: string; name?: string; group?: string | null; width?: number; height?: number; x?: number; y?: number; fill?: boolean; interactive?: boolean; locked?: boolean; cover?: boolean; cluster?: string | null }[]
  /** Alle Notizen und Überschriften ersetzen (Breite optional) */
  notes?: (Omit<DesignNote, 'width'> & { width?: number })[]
  mode?: DesignMode
  /** Stand, auf dem die Änderung beruht: ist das Design inzwischen weiter, wird dreifach zusammengeführt (wie im Abgleich) */
  baseVersion?: number
  /** Editor: an die eigene, kurz zuvor gespeicherte Version anhängen (gleiche Notiz, ≤ 10 min) statt eine neue anzulegen */
  amend?: boolean
  /** Neue Reihenfolge (alle oder ein Teil der IDs; der Rest folgt in alter Reihenfolge) */
  order?: string[]
  remove?: string[]
  duplicate?: { id: string; name?: string }[]
  title?: string
}

export interface ArtifactVersion {
  id: string
  artifactId: string
  version: number
  kind: Artifact['kind']
  /** Pfad relativ zum Artefakt-Ordner bzw. URL bei kind=link. */
  path: string
  note: string | null
  createdAt: string
  /** Wer sie angelegt hat: „Du“, Harness-Name oder „Koordinator“; null = unbekannt (ältere Versionen) */
  author: string | null
  /** Was sich gegenüber der Version davor geändert hat (bei Designs aus den Boards ermittelt), sonst die Notiz */
  summary: string | null
  /** Wiederherstellung: aus welcher Version */
  restoredFrom: number | null
}

/** Inhalt einer (älteren) Version für die Vorschau. */
export interface ArtifactVersionPreview {
  kind: Artifact['kind']
  /** html/markdown: fertiges HTML für ein abgeschottetes iframe (srcdoc). */
  html?: string
  /** Design: Adresse der Übersicht dieser Version im abgeschotteten Schema (Boards relativ dazu). */
  designUrl?: string
  /** markdown: der Quelltext, wenn er neben der Vorschauseite liegt (gerendert wie im Chat). */
  markdown?: string
  /** image: data-URL. */
  dataUrl?: string
  /** link: URL. */
  url?: string
  /** Dateiname bei kind=file ohne Vorschau (bei .pdf zeigt die Oberfläche den PDF-Betrachter). */
  fileName?: string
  /** .csv/.tsv: Rohtext (Anfang der Datei) für die Tabellen-Vorschau. */
  csv?: string
  /** csv: Datei war größer und ist abgeschnitten. */
  csvTruncated?: boolean
}

/** Eintrag der Bibliothek mit Vorschau-Angaben (Block 5). */
export interface LibraryItem extends HubArtifact {
  projectName: string
  /** Erzeugender Thread (falls vorhanden): Titel und Harness für Logo und Filter. */
  threadTitle: string | null
  threadHarness: HarnessId | null
  /** Dateiname der Hauptdatei (bei Markdown die .md-Quelle), null bei Links. */
  fileName: string | null
  /** Kurzer Textauszug für Markdown/Text-Dateien (sonst null). */
  excerpt: string | null
  /** Dateien der aktuellen Version fehlen im Datenordner. */
  missing: boolean
}

/** Treffer der Inhaltssuche: Ausschnitt um die Fundstelle. */
export interface LibrarySearchHit {
  artifactId: string
  snippet: string
}

/** Angepinnter Bibliothekseintrag (Artefakt-ID bzw. „doc:<id>“); Titel und Projekt kommen aktuell aus der DB. */
export interface LibraryPin {
  key: string
  title: string
  projectId: string
  /** Inhaltliche Art aus der Oberfläche (LibraryType). */
  type: string
  at: string
}

/** Angepinntes und Ordner-Zuordnung (Eintrag → Ordnername), liegen in settings und ziehen beim Gerätewechsel mit. */
export interface LibraryPrefs {
  pins: LibraryPin[]
  folders: Record<string, string>
}

/** Ergebnis von hub.artifacts.delete. */
export interface ArtifactDeleteResult {
  /** Der eigene Artefakt-Ordner <dataDir>/artifacts/<projekt>/<artefakt> wurde entfernt. */
  removedFiles: boolean
  /** Dateien, die zum Artefakt gehören könnten, aber bewusst nicht gelöscht wurden (nur gemeldet). */
  keptPaths: string[]
}

export interface ArtifactComment {
  id: string
  artifactId: string
  version: number
  body: string
  /** Wohin der Kommentar ging: an den erzeugenden Thread oder in den Projekt-Chat. */
  deliveredTo: 'thread' | 'chat' | null
  threadId: string | null
  error: string | null
  createdAt: string
  /** Pin auf einem Design-Board (Stelle in px im Board-Dokument), sonst null */
  pin: CommentPin | null
  /** Erledigt (von dir oder der Harness), mit Notiz der Harness */
  resolvedAt: string | null
  resolution: string | null
  /** Antwort auf diesen Kommentar (Faden am Pin); null = Kommentar selbst */
  parentId: string | null
  /** Wer schrieb: du oder die Harness (über design_reply_comment) */
  author: 'user' | 'harness'
  /** Gesammelt, noch nicht gesendet (geht mit „Alle senden“ gebündelt raus) */
  draft: boolean
  /** Geteilte Projekte: Konto und E-Mail des Autors (null = hier entstanden, noch nicht abgeglichen) */
  by: CommentAuthor | null
  /** Eigener Kommentar (darf bearbeitet und gelöscht werden) */
  own: boolean
  /** Löschen erlaubt: eigener Kommentar oder Besitzer/Admin im geteilten Projekt */
  canDelete: boolean
  editedAt: string | null
}

export interface CommentAuthor { account: string; email: string | null }

export interface CommentPin {
  board: string
  x: number
  y: number
  /** data-ls-id des Elements – nur ein Hinweis, die Harness kann das Board neu schreiben */
  anchor?: string | null
  /** Lesbare Beschreibung des Elements, z. B. h1 „Willkommen zurück“ */
  target?: string | null
}

// ---------- Docs ----------

export interface HubDoc {
  id: string
  projectId: string
  title: string
  content: string
  version: number
  openComments: number
  createdAt: string
  updatedAt: string
}

export interface HubDocVersion {
  id: string
  docId: string
  version: number
  title: string
  content: string
  author: string
  createdAt: string
}

export interface HubDocComment {
  id: string
  docId: string
  /** Version des Docs beim Kommentieren. */
  version: number
  /** Anker: zitierte Textstelle. Leer = Kommentar zum ganzen Doc. */
  quote: string
  body: string
  resolved: boolean
  /** An diesen Thread geschickt (oder null). */
  threadId: string | null
  sentAt: string | null
  createdAt: string
  /** Antwort auf diesen Kommentar; null = Kommentar selbst */
  parentId: string | null
  by: CommentAuthor | null
  own: boolean
  canDelete: boolean
  editedAt: string | null
}

// ---------- Geplante Aufgaben ----------

export type ScheduleFrequency = 'daily' | 'weekly' | 'interval'
/** coordinator: Auftrag in den Projekt-Chat; thread: je Lauf ein neuer Thread; followup: Nachricht an einen bestehenden Thread. */
export type ScheduleMode = 'coordinator' | 'thread' | 'followup'

/** Kürzester Abstand bei frequency=interval (Minuten). */
export const SCHEDULE_MIN_INTERVAL_MINUTES = 5

export interface ScheduleInput {
  id?: string
  projectId: string
  title: string
  frequency: ScheduleFrequency
  /** Lokale Uhrzeit HH:MM. */
  time: string
  /** Wochentage 0 = Sonntag … 6 = Samstag; nur bei weekly. */
  weekdays: number[]
  /** Nur bei interval: Abstand in Minuten (mindestens SCHEDULE_MIN_INTERVAL_MINUTES). */
  intervalMinutes?: number | null
  mode: ScheduleMode
  /** Nur bei mode=followup: der Thread, der den Auftrag jedes Mal als Nachricht bekommt. */
  targetThreadId?: string | null
  prompt: string
  /** Nur mode=thread; leer = Router entscheidet. */
  harness?: HarnessId | null
  model?: string | null
  enabled?: boolean
}

export interface ScheduledTask extends Required<Omit<ScheduleInput, 'id' | 'harness' | 'model' | 'intervalMinutes' | 'targetThreadId'>> {
  id: string
  intervalMinutes: number | null
  targetThreadId: string | null
  /** Titel des Ziel-Threads (mode=followup); null, wenn er gelöscht ist. */
  targetThreadTitle: string | null
  /** Wer die Aufgabe angelegt hat: null = Nutzer in der Bibliothek, sonst z. B. 'thread:<id>' oder 'coordinator'. */
  createdBy: string | null
  harness: HarnessId | null
  model: string | null
  nextRunAt: string | null
  lastRunAt: string | null
  /** Bei mode=thread: der zuletzt gestartete Thread. */
  lastThreadId: string | null
  lastStatus: 'ok' | 'error' | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

// ---------- Connectors ----------

/** Kopfzeile/Umgebungsvariable in der Oberfläche: der Wert wird nie zurückgegeben, nur ob einer gesetzt ist. */
export interface MaskedEntry {
  key: string
  hasValue: boolean
}

/**
 * Woher ein Connector stammt. verified: Herausgeber von der MCP-Registry geprüft (Domain oder GitHub-Konto) –
 * alles andere ist ungeprüft. kind 'source' ist für eigene Quellen (Bereich „Quellen“) reserviert.
 */
export interface ConnectorOrigin {
  kind: 'registry' | 'source' | 'manual' | 'import' | 'device'
  /** Registry-Name, Quelle, Programm („Claude Code“) oder Gerät */
  label?: string
  verified: boolean
}

export interface ConnectorView {
  id: string
  name: string
  transport: 'http' | 'stdio' | 'sse'
  url: string | null
  command: string | null
  args: string[]
  enabled: boolean
  headers: MaskedEntry[]
  env: MaskedEntry[]
  status: 'unknown' | 'ok' | 'error'
  statusDetail: string | null
  tools: string[]
  /** Werkzeuge mit Beschreibung, Schreib-Kennzeichen und geschätzten Kontextkosten (seit der letzten Prüfung). */
  toolInfo: ConnectorTool[]
  /** Abgeschaltete Werkzeuge: Harnesses sehen sie nicht, Aufrufe sind gesperrt. */
  disabledTools: string[]
  /** Harnesses, die diesen Connector nicht bekommen. */
  offHarnesses: string[]
  checkedAt: string | null
  createdAt: string
  updatedAt: string
  /** Anmeldung: keine/statische Kopfzeilen oder OAuth (Anmeldung im Browser). Fehlt bei Altdaten = 'none'. */
  auth?: ConnectorAuth
  /** Nur bei auth 'oauth': Zustand ohne Geheimnisse. */
  oauth?: ConnectorOAuthState
  /** 'all' = in allen Projekten (außer offIn), 'only' = nur in onlyIn. „Ohne Projekt“ (prj_inbox) zählt wie ein Projekt. */
  scope: ConnectorScope
  onlyIn: string[]
  offIn: string[]
  /** Beim Gerätewechsel ohne Zugangsdaten übernommen: von welchem Gerät. Einschalten/Prüfen erst nach Bestätigung. */
  handoffFrom?: string | null
  /** Dabei in Adresse/Argumenten geleerte Werte (neu eintragen). */
  handoffMasked?: string[]
  /** Herkunft; fehlt bei Connectors von vor dieser Angabe. */
  origin?: ConnectorOrigin
}

/** Einstellungs-Schlüssel des Übernahme-Hinweises (Gerätewechsel, handoff/library.ts). */
export const connectorHandoffNoteKey = (connectorId: string): string => `connectors.handoffNote.${connectorId}`
export interface ConnectorHandoffNote {
  from: string
  at: string
  /** Namen der Kopfzeilen/Umgebungsvariablen der Quelle – Werte wandern nie. */
  headers: string[]
  env: string[]
  /** In Adresse/Argumenten geleerte Werte, die wie Zugangsdaten aussahen (z. B. „?api_key“, „--token“). */
  masked?: string[]
}

export type ConnectorScope = 'all' | 'only'

export interface ConnectorTool {
  name: string
  description: string
  /** Ändert etwas (laut MCP-Angabe readOnlyHint nicht gesetzt); destructive: löscht oder überschreibt. */
  writes: boolean
  destructive: boolean
  /** Geschätzte Token, die die Werkzeug-Beschreibung im Kontext belegt (Zeichen / 4). */
  tokens: number
}

/** Wo im Plus-Menü Connectors gewählt werden: bestehender Thread, Entwurf eines neuen Chats, Projekt-Koordinator. */
export type ConnectorPick = { kind: 'thread'; threadId: string } | { kind: 'draft'; projectId: string; harness?: string | null } | { kind: 'coordinator'; projectId: string }

/** Agent-Skills-Spezifikation: Kleinbuchstaben, Ziffern, Bindestriche, höchstens 64 Zeichen. */
export const SKILL_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

/** Skill der Leitstand-Bibliothek (Ordner mit SKILL.md). */
export interface SkillView {
  name: string
  description: string
  /** Woher: 'own' (selbst angelegt) oder die CLI, aus der er übernommen wurde. */
  source: string
  enabled: boolean
  offHarnesses: string[]
  /** Ständig im Kontext (Name + Beschreibung), geschätzt. */
  tokens: number
  files: number
  missing: boolean
  updatedAt: string
}

export interface SkillInput {
  name: string
  description: string
  body: string
  /** Beim Bearbeiten: bisheriger Name (Umbenennen). */
  originalName?: string
}

/** Fund in den Skill-Ordnern der CLIs. */
export interface SkillCandidate {
  path: string
  source: string
  name: string
  description: string
  exists: boolean
  problem: string | null
}

export interface SkillPickItem {
  name: string
  description: string
  on: boolean
  unavailable: string | null
  tokens: number
}

export interface PluginComponents {
  skills: number
  commands: number
  agents: number
  /** Hooks führen Befehle ohne Rückfrage aus. */
  hooks: boolean
  mcp: boolean
  lsp: boolean
}

/** Hooks, MCP- oder LSP-Server: Claude Code startet beim Laden Befehle ohne Rückfrage. */
export const pluginRunsCommands = (c: PluginComponents): boolean => c.hooks || c.mcp || c.lsp
/** Gründe für die Kennzeichnung in der Oberfläche. */
export const pluginCommandKinds = (c: PluginComponents): string[] => [c.hooks && 'Hooks', c.mcp && 'MCP-Server', c.lsp && 'LSP-Server'].filter((x): x is string => !!x)

/** Plugin im Format von Claude Code in der Leitstand-Bibliothek. */
export interface PluginView {
  /** <name>@<marktplatz> wie bei Claude Code */
  id: string
  name: string
  marketplace: string
  version: string | null
  description: string
  origin: string
  enabled: boolean
  offHarnesses: string[]
  components: PluginComponents
  missing: boolean
  updatedAt: string
  /** nur direkt nach Installation: Manifest-Name weicht vom Eintrag ab */
  warning?: string
}

/** Was eine Aktualisierung des Marktplatz-Katalogs ändern würde (installierte Plugins bleiben, bis du sie aktualisierst). */
export interface MarketplaceChanges {
  added: string[]
  removed: string[]
  changed: { name: string; from: string | null; to: string | null }[]
}

export interface MarketplaceCheck {
  at: string
  changes: MarketplaceChanges | null
  error: string | null
}

/** Skill in einer Quelle (skills/<name>/SKILL.md). */
export interface SourceSkillDef {
  name: string
  description: string
}
/** Connector in einer Quelle (.mcp.json). Platzhalter wie ${TOKEN} kommen als value null an. */
export interface SourceConnectorDef {
  name: string
  description: string
  transport: 'http' | 'stdio' | 'sse'
  url: string | null
  command: string | null
  args: string[]
  headers: { key: string; value: string | null }[]
  env: { key: string; value: string | null }[]
}
/** Vorschau vor dem Hinzufügen einer Quelle; token gilt 15 min. */
export interface SourcePreview {
  token: string
  name: string
  description: string
  source: string
  plugins: { name: string; description: string }[]
  skills: SourceSkillDef[]
  connectors: SourceConnectorDef[]
}
export interface SourceSkill extends SourceSkillDef {
  source: string
  installed: boolean
}
export interface SourceConnector extends SourceConnectorDef {
  source: string
  installed: boolean
}

export interface MarketplaceView {
  name: string
  description: string
  /** besitzer/repo, Git-Adresse oder „lokal“ */
  source: string
  canUpdate: boolean
  origin: string
  plugins: number
  /** Skills (skills/<name>/SKILL.md) und Connectors (.mcp.json) in der Quelle */
  skills: number
  connectors: number
  missing: boolean
  updatedAt: string
  /** im Hintergrund prüfbar (https-Quelle); SSH-Quellen nur auf Klick, damit kein Schlüssel-Dialog von selbst aufgeht */
  autoCheck: boolean
  /** letzte Prüfung auf Änderungen, null = noch nicht geprüft */
  check: MarketplaceCheck | null
  /** nur direkt nach Übernahme: Name in Claude Code weicht vom Namen im Repo ab */
  warning?: string
}

export interface MarketplaceEntry {
  marketplace: string
  name: string
  description: string
  category: string | null
  version: string | null
  author: string | null
  homepage: string | null
  sourceKind: string
  /** festgelegter Stand (Tag/Zweig, Commit, npm-Version, Prüfsumme) */
  pin: string | null
  /** Eintrag führt beim Installieren diesen Befehl aus (nur nach Bestätigung) */
  command: string | null
  supported: boolean
  installed: boolean
  /** installiert, aber der Katalog nennt eine andere Version */
  updateAvailable: { from: string | null; to: string | null } | null
  /** Manifest-Name weicht vom Eintragsnamen ab (nur bei Quellen im Marktplatz prüfbar) */
  nameWarning: string | null
}

export interface MarketplaceCandidate {
  name: string
  source: string
  plugins: number
  exists: boolean
  problem: string | null
}

export interface PluginCandidate {
  id: string
  name: string
  marketplace: string
  version: string | null
  description: string
  exists: boolean
  problem: string | null
}

export interface PluginPickItem {
  id: string
  name: string
  on: boolean
  unavailable: string | null
  /** ohne Skills: wirkt nur in Claude Code */
  onlyClaude: boolean
}

/** Connector in einem Thread: im Projekt aktiv, für diese Harness zugelassen, im Thread an/aus. */
export interface ThreadConnector {
  id: string
  name: string
  on: boolean
  /** Grund, warum er hier nicht verfügbar ist (Harness ausgeschlossen, gestört …). */
  unavailable: string | null
  tokens: number
  tools: number
}

export interface ProjectConnector {
  connector: ConnectorView
  /** Gilt in diesem Projekt (der globale Schalter „aktiv“ kommt noch dazu). */
  inProject: boolean
}

export type ConnectorAuth = 'none' | 'oauth'
/**
 * Woher der OAuth-Client kommt. auto = Reihenfolge der MCP-Spezifikation (eigene Client-Daten → veröffentlichte
 * Identität, wenn der Server sie annimmt → dynamische Registrierung). own = eigene Client-ID ist Pflicht.
 */
export type ConnectorClientMode = 'auto' | 'published' | 'dynamic' | 'own'
/** Einstellungs-Schlüssel: https-Adresse des Client-ID-Metadaten-Dokuments (veröffentlichte Identität); leer = übersprungen. */
export const CONNECTOR_CLIENT_METADATA_URL_KEY = 'connectors.clientMetadataUrl'
/** Höchstzahl Kopfzeilen je Connector (wie in Claude). */
export const MAX_CONNECTOR_HEADERS = 4

export interface ConnectorOAuthState {
  signedIn: boolean
  /** Ablauf des Zugriffstokens (wird vorher automatisch aufgefrischt, solange ein Refresh-Token da ist). */
  expiresAt: string | null
  hasRefreshToken: boolean
  /** Autorisierungsserver (Aussteller), falls bekannt. */
  issuer: string | null
  /** Eigene Client-ID (Server ohne dynamische Registrierung); sonst null. */
  clientId: string | null
  clientMode: ConnectorClientMode
  /** Zur eigenen Client-ID ist ein Secret gespeichert (Wert nie sichtbar). */
  hasClientSecret: boolean
  /** Weiterleitungs-Adresse für eine eigene Client-ID (zum Eintragen beim Anbieter). */
  redirectUrl: string | null
  /** Letzter Fehler (z. B. Auffrischen fehlgeschlagen → neu anmelden). */
  error: string | null
}

/** Ein in einer CLI-Konfiguration gefundener MCP-Server (Vorschau; Werte nur maskiert). */
export interface ConnectorImportCandidate {
  /** Stabil je Quelle/Ort/Name, für importApply. */
  id: string
  source: 'claude-code' | 'codex' | 'gemini' | 'opencode' | 'grok'
  /** Wo gefunden, z. B. „~/.claude.json (global)“ oder „Projekt …/.mcp.json“. */
  origin: string
  /** Name in der Quelle */
  originalName: string
  /** Vorgeschlagener Leitstand-Name */
  name: string
  transport: 'http' | 'stdio' | 'sse' | 'unknown'
  url: string | null
  command: string | null
  /** Argumente, geheim aussehende maskiert */
  args: string[]
  headers: { key: string; masked: string; resolved: boolean }[]
  env: { key: string; masked: string; resolved: boolean }[]
  /** 'new' = übernehmbar, 'duplicate' = gleicher Server schon vorhanden, 'unsupported' = nicht übernehmbar */
  status: 'new' | 'duplicate' | 'unsupported'
  /** Bei duplicate: Name des vorhandenen Connectors bzw. id des gleichen Kandidaten aus einer anderen Quelle. */
  duplicateOf: string | null
  /** Bei duplicate: true = gleicher Server nur in einer anderen Quelle dieses Scans (noch kein Connector) – darf ersatzweise übernommen werden. */
  duplicateInScan?: boolean
  warnings: string[]
}

/** Eingabe für einen Katalog-Eintrag: Kopfzeile (entfernter Server) oder Umgebungsvariable (Paket). */
export interface CatalogInputField {
  name: string
  description: string
  required: boolean
  secret: boolean
  default: string | null
  target: 'header' | 'env'
  /** Vorlage mit einem Platzhalter, z. B. „Bearer {api_key}“: eingegeben wird nur der Platzhalter. */
  template: string | null
  /** Fester Wert aus der Registry (keine Eingabe). */
  fixed: string | null
}

/** Ein Installationsweg eines Katalog-Eintrags. */
export interface CatalogOption {
  id: string
  kind: 'remote' | 'package'
  /** Nur Pakete: npm, pypi, oci … */
  registryType?: string
  identifier?: string
  label: string
  url: string | null
  command: string | null
  args: string[]
  version: string | null
  inputs: CatalogInputField[]
  /** Entfernter Server liegt auf der geprüften Domain des Herausgebers. */
  fromPublisher: boolean
  /** Gesetzt, wenn Leitstand diesen Weg nicht selbst einrichten kann (Grund). */
  unsupported: string | null
}

/** Eintrag aus der offiziellen MCP-Registry. */
export interface CatalogEntry {
  id: string
  /** Registry-Name, z. B. com.notion/mcp */
  name: string
  title: string
  description: string
  version: string | null
  /** Herausgeber laut Namensraum (Domain bzw. GitHub-Konto, von der Registry geprüft). */
  publisher: string
  publisherKind: 'domain' | 'github' | 'other'
  repository: string | null
  website: string | null
  options: CatalogOption[]
}

export interface CatalogPage {
  entries: CatalogEntry[]
  nextCursor: string | null
}

export interface CatalogInstallInput {
  registryName: string
  version?: string | null
  /** id einer Option des Eintrags; Leitstand löst sie selbst aus der Registry auf. */
  optionId: string
  /** Werte für option.inputs (Name → Wert). */
  values: Record<string, string>
  /** Eigener Connector-Name (sonst aus dem Registry-Namen). */
  name?: string
}

export interface ConnectorImportResult {
  imported: ConnectorView[]
  skipped: { id: string; reason: string }[]
}

export interface ConnectorInput {
  id?: string
  name: string
  transport: 'http' | 'stdio' | 'sse'
  url?: string | null
  command?: string | null
  args?: string[]
  enabled?: boolean
  /** value undefined/null = vorhandenen Wert behalten; Einträge, die fehlen, werden gelöscht. */
  headers?: { key: string; value?: string | null }[]
  env?: { key: string; value?: string | null }[]
  /** Nur http: Anmeldung per OAuth. Fehlt = unverändert (neu: 'none'). */
  auth?: ConnectorAuth
  /** Nur OAuth: eigene Client-ID, falls der Server keine dynamische Registrierung anbietet (leer = dynamisch). */
  oauthClientId?: string | null
  /** Nur OAuth mit eigener Client-ID: Client-Secret (vertrauliche Clients). undefined = behalten, null/leer = löschen. */
  oauthClientSecret?: string | null
  /** Nur OAuth: Herkunft des Clients. Fehlt = unverändert (neu: 'auto'; mit Client-ID immer 'own'). */
  oauthClientMode?: ConnectorClientMode
}

/** Datei unter .leitstand/artifacts/ im Arbeitsordner eines Threads (Ablage für Harnesses ohne Leitstand-Werkzeuge). */
export interface WorkdirArtifactFile {
  /** Pfad relativ zum Arbeitsordner, z. B. .leitstand/artifacts/bericht.html */
  relPath: string
  size: number
  modifiedAt: string
  /** Schon übernommenes Artefakt aus genau dieser Datei, sonst null. */
  artifactId: string | null
  /** Inhalt entspricht der aktuellen Version des Artefakts. */
  upToDate: boolean
}

export interface HubApi {
  'hub.artifacts.list': (projectId: string | null) => HubArtifact[]
  /** Datei-Dialog; htmlOnly beschränkt auf .html/.htm. */
  'hub.artifacts.pickFile': (opts?: { htmlOnly?: boolean }) => string | null
  'hub.artifacts.importFile': (input: { projectId: string; filePath: string; title?: string; source?: ArtifactSource }) => HubArtifact
  'hub.artifacts.importLink': (input: { projectId: string; url: string; title?: string; source?: ArtifactSource }) => HubArtifact
  'hub.artifacts.setSource': (artifactId: string, source: ArtifactSource) => HubArtifact
  'hub.artifacts.versions': (artifactId: string) => ArtifactVersion[]
  'hub.artifacts.uploadVersion': (artifactId: string, filePath: string, note?: string) => HubArtifact
  /** Legt genau dann eine neue Version an, wenn sich der Inhalt wirklich ändert (sonst bleibt alles, wie es ist). */
  'hub.artifacts.restoreVersion': (artifactId: string, version: number) => HubArtifact
  /** Design: Boards einer älteren Version als neue Boards in den aktuellen Stand holen (ersetzt nichts). */
  'hub.design.addFromVersion': (artifactId: string, version: number) => DesignView
  'hub.artifacts.versionPreview': (artifactId: string, version: number) => ArtifactVersionPreview
  /** Bytes eines PDF-Artefakts für die Ansicht mit Kommentar-Pins (höchstens 64 MB). */
  'hub.artifacts.pdfData': (artifactId: string, version?: number) => Uint8Array
  'hub.artifacts.comments': (artifactId: string) => ArtifactComment[]
  'hub.artifacts.comment': (artifactId: string, body: string, pin?: CommentPin, opts?: { draft?: boolean }) => ArtifactComment
  /** Antwort im Faden eines Kommentars; geht an die Harness */
  'hub.artifacts.replyComment': (commentId: string, body: string) => ArtifactComment
  /** Gesammelte Kommentare gebündelt senden; Anzahl oder Fehler (dann bleiben sie gesammelt) */
  'hub.artifacts.sendDrafts': (artifactId: string) => { sent: number; error: string | null }
  /** Gesammelten (noch nicht gesendeten) Kommentar verwerfen */
  'hub.artifacts.discardDraft': (commentId: string) => void
  /** Erledigt setzen oder wieder öffnen (sendet nichts an die Harness) */
  'hub.artifacts.resolveComment': (commentId: string, resolved: boolean) => ArtifactComment
  /** Eigenen Kommentar ändern (nur der Autor) */
  'hub.artifacts.editComment': (commentId: string, body: string) => ArtifactComment
  /** Kommentar samt Antworten löschen (Autor; in geteilten Projekten auch Besitzer/Admin) */
  'hub.artifacts.deleteComment': (commentId: string) => void
  /** Nicht zugestellten Kommentar erneut an Thread bzw. Projekt-Chat schicken */
  'hub.artifacts.resendComment': (commentId: string) => ArtifactComment
  /** null, wenn das Artefakt kein Design ist */
  'hub.design.get': (artifactId: string, version?: number, asDraft?: boolean) => DesignView | null
  'hub.design.change': (artifactId: string, change: DesignChange, note: string) => DesignView
  /** Alten HTML-Entwurf als neue Version in ein Design mit einer Seite umwandeln */
  'hub.design.convert': (artifactId: string) => HubArtifact
  /** Quelltext eines Boards (Reiter „Code“), auch aus älteren Versionen */
  'hub.design.boardHtml': (artifactId: string, boardId: string, version?: number) => string
  /** Ein Board als PNG; null = abgebrochen */
  'hub.design.exportBoard': (artifactId: string, boardId: string, version?: number) => string | null
  /** Ziel für „Im Chat besprechen“: Thread des Designs, sonst Projekt-Chat */
  'hub.design.chatTarget': (artifactId: string) => { projectId: string; threadId: string | null; title: string }
  /** Auftrag „neue Seite“ an den Thread des Designs bzw. den Projekt-Chat */
  'hub.design.requestBoard': (artifactId: string, input: { name: string; group: string | null; brief: string }) => ArtifactComment
  /** Dateien unter .leitstand/artifacts/ im Arbeitsordner des Threads. */
  'hub.artifacts.workdirList': (threadId: string) => WorkdirArtifactFile[]
  /** Datei als Artefakt übernehmen; schon übernommen → neue Version. */
  'hub.artifacts.adoptWorkdir': (threadId: string, relPath: string) => HubArtifact
  /** Bibliothek mit Vorschau-Angaben (alle nicht archivierten Projekte), neueste zuerst. */
  'hub.artifacts.library': () => LibraryItem[]
  /** Volltextsuche im Textinhalt (Markdown, Text, HTML ohne Tags); den Titel filtert die Oberfläche selbst. */
  'hub.artifacts.searchText': (query: string) => LibrarySearchHit[]
  /** Daten für die Artefakt-Karte im Verlauf; null = gelöscht. */
  'hub.artifacts.card': (artifactId: string) => ArtifactCardInfo | null
  /** Miniatur als data-URL (jede Art, beim ersten Anzeigen gerendert); null = keine → Symbol der Art. */
  /** changed: bei Designs das in dieser Version geänderte Board statt des Titelboards (Versionsliste) */
  'hub.artifacts.thumbnail': (artifactId: string, version?: number, changed?: boolean) => string | null
  'hub.artifacts.rename': (artifactId: string, title: string) => HubArtifact
  /** Löscht nur den DB-Eintrag und den eigenen Artefakt-Ordner im Datenordner, nie Projektdateien. */
  'hub.artifacts.delete': (artifactId: string) => ArtifactDeleteResult
  /** Herunterladen in einem Format: Speichern-Dialog, oder mit toProjectFolder in den Ordner „Exporte“ des Projekts. null = abgebrochen. */
  'hub.artifacts.download': (artifactId: string, format: DownloadFormat | null, opts?: { version?: number; toProjectFolder?: boolean }) => string | null
  /** Alle Artefakte eines Projekts als ein ZIP (Speichern-Dialog); null bei Abbruch. */
  'hub.projects.downloadZip': (projectId: string) => string | null
  /** In die Zwischenablage: Text/HTML-Quelle, Bild oder Link. */
  'hub.artifacts.copy': (artifactId: string) => 'text' | 'image' | 'link'
  /** Aktuelle Versionsdatei im Finder zeigen (Links: Fehler). */
  'hub.artifacts.reveal': (artifactId: string) => void
  /** In ein anderes Projekt verschieben; Dateien im eigenen Artefakt-Ordner ziehen mit. */
  'hub.artifacts.move': (artifactId: string, projectId: string) => HubArtifact
  /** Kopie mit allen Versionen und Dateien, Titel „<Titel> (Kopie)“, gleiches Projekt und gleiche Quelle. */
  'hub.artifacts.duplicate': (artifactId: string) => HubArtifact

  'hub.docs.list': (projectId: string) => HubDoc[]
  'hub.docs.create': (projectId: string, title: string) => HubDoc
  /** baseVersion: Version, von der die Bearbeitung ausging – ist das Doc inzwischen neuer (z. B. gemeinsam bearbeitet),
   *  werden beide Änderungen am Text zusammengeführt statt die neuere Fassung zu überschreiben */
  'hub.docs.save': (docId: string, patch: { content?: string; title?: string; baseVersion?: number }) => HubDoc
  'hub.docs.versions': (docId: string) => HubDocVersion[]
  'hub.docs.restore': (docId: string, version: number) => HubDoc
  'hub.docs.comments': (docId: string) => HubDocComment[]
  'hub.docs.comment': (input: { docId: string; quote: string; body: string; threadId?: string | null }) => HubDocComment
  'hub.docs.resolveComment': (commentId: string, resolved: boolean) => HubDocComment
  'hub.docs.sendComment': (commentId: string, threadId: string) => HubDocComment
  'hub.docs.replyComment': (commentId: string, body: string) => HubDocComment
  'hub.docs.editComment': (commentId: string, body: string) => HubDocComment
  'hub.docs.deleteComment': (commentId: string) => void
  /** Doc samt Versionen und Kommentaren löschen. */
  'hub.docs.delete': (docId: string) => void
  'hub.docs.move': (docId: string, projectId: string) => HubDoc

  /** Angepinntes und Ordner der Bibliothek. */
  'hub.library.prefs': () => LibraryPrefs
  /** Anpinnen ({ type, at }) oder lösen (null). */
  'hub.library.setPin': (key: string, pin: { type: string; at: string } | null) => void
  /** In einen Ordner (Name) legen oder auf die oberste Ebene (null). */
  'hub.library.setFolder': (key: string, folder: string | null) => void
  /** Einmalige Übernahme der früheren lokalen Werte; liefert die Zahl übernommener Werte. */
  'hub.library.importLocal': (input: { pins?: { key: string; type: string; at: string }[]; folders?: Record<string, string> }) => number

  'hub.schedules.list': (projectId?: string | null) => ScheduledTask[]
  'hub.schedules.save': (input: ScheduleInput) => ScheduledTask
  'hub.schedules.setEnabled': (id: string, enabled: boolean) => ScheduledTask
  'hub.schedules.runNow': (id: string) => ScheduledTask
  'hub.schedules.delete': (id: string) => void

  'hub.connectors.list': () => ConnectorView[]
  'hub.connectors.save': (input: ConnectorInput) => ConnectorView
  'hub.connectors.setEnabled': (id: string, enabled: boolean) => ConnectorView
  /** Status prüfen bzw. „Neu verbinden“: initialize + tools/list. */
  'hub.connectors.check': (id: string) => ConnectorView
  /** Übernommenen Connector (Gerätewechsel) freigeben: Hinweis weg, danach Einschalten/Prüfen wie üblich. */
  'hub.connectors.confirmHandoff': (id: string) => ConnectorView
  'hub.connectors.delete': (id: string) => void
  /** Bereich: alle Projekte oder nur die genannten (gilt ab dem nächsten Lauf). */
  'hub.connectors.setScope': (id: string, scope: ConnectorScope, projectIds?: string[]) => ConnectorView
  /** Alle Connectors mit „gilt in diesem Projekt?“. */
  'hub.connectors.forProject': (projectId: string) => ProjectConnector[]
  /** Werkzeuge ab-/anschalten (Liste der abgeschalteten). */
  'hub.connectors.setDisabledTools': (id: string, tools: string[]) => ConnectorView
  /** Harnesses, die den Connector nicht bekommen. */
  'hub.connectors.setOffHarnesses': (id: string, harnesses: string[]) => ConnectorView
  'hub.skills.list': () => SkillView[]
  'hub.skills.get': (name: string) => SkillView & { body: string }
  /** Anlegen oder SKILL.md ändern (Umbenennen über originalName). */
  'hub.skills.save': (input: SkillInput) => SkillView
  'hub.skills.setEnabled': (name: string, enabled: boolean) => SkillView
  'hub.skills.setOffHarnesses': (name: string, harnesses: string[]) => SkillView
  /** Entfernen: Ordner wandert nach <Datenordner>/skills-entfernt. */
  'hub.skills.delete': (name: string) => void
  /** Skills in den Ordnern von Claude Code, Codex, Gemini CLI und OpenCode finden (nur lesend). */
  'hub.skills.scan': () => SkillCandidate[]
  'hub.skills.import': (paths: string[]) => { imported: SkillView[]; failed: { name: string; reason: string }[] }
  'hub.skills.forPick': (pick: ConnectorPick) => SkillPickItem[]
  'hub.plugins.list': () => PluginView[]
  'hub.plugins.setEnabled': (id: string, enabled: boolean) => PluginView
  'hub.plugins.setOffHarnesses': (id: string, harnesses: string[]) => PluginView
  /** Entfernen: Ordner wandert nach <Datenordner>/plugins-entfernt. */
  'hub.plugins.uninstall': (id: string) => void
  /** confirmedCommand: bei Einträgen, die einen Befehl ausführen, genau der angezeigte und bestätigte Befehl. */
  'hub.plugins.install': (marketplace: string, name: string, confirmedCommand?: string) => PluginView
  /** In Claude Code installierte Plugins (nur lesend). */
  'hub.plugins.scanClaude': () => PluginCandidate[]
  'hub.plugins.importClaude': (ids: string[]) => { imported: PluginView[]; failed: { name: string; reason: string }[] }
  'hub.plugins.forPick': (pick: ConnectorPick) => PluginPickItem[]
  'hub.plugins.setForPick': (pick: ConnectorPick, id: string, on: boolean) => PluginPickItem[]
  'hub.marketplaces.list': () => MarketplaceView[]
  /** „besitzer/repo“ oder https-Adresse; holt das Repo (öffentlich, ohne Anmeldung). */
  'hub.marketplaces.add': (input: string) => MarketplaceView
  'hub.sources.preview': (input: string) => SourcePreview
  'hub.sources.add': (token: string) => MarketplaceView
  'hub.sources.discard': (token: string) => void
  'hub.sources.skills': () => SourceSkill[]
  'hub.sources.installSkill': (source: string, name: string) => SkillView
  'hub.sources.connectors': () => SourceConnector[]
  'hub.sources.installConnector': (source: string, name: string) => { connector: ConnectorView; missing: string[] }
  'hub.marketplaces.update': (name: string) => MarketplaceView
  'hub.marketplaces.remove': (name: string) => void
  /** Holt die Quelle und zeigt, was sich am Katalog ändern würde (nichts wird übernommen). */
  'hub.marketplaces.check': (name: string) => MarketplaceCheck
  /** Was beim Entfernen verschwindet: Einträge im Katalog und installierte Plugins (die bleiben, bekommen aber keine Aktualisierung mehr). */
  'hub.marketplaces.removalInfo': (name: string) => { entries: number; installed: string[] }
  /** Installiertes Plugin auf den Stand des Katalogs bringen (nur auf Klick). */
  'hub.plugins.update': (id: string, confirmedCommand?: string) => PluginView
  'hub.marketplaces.catalog': (name: string) => MarketplaceEntry[]
  'hub.marketplaces.scanClaude': () => MarketplaceCandidate[]
  'hub.marketplaces.importClaude': (names: string[]) => { imported: MarketplaceView[]; failed: { name: string; reason: string }[] }
  'hub.skills.setForPick': (pick: ConnectorPick, name: string, on: boolean) => SkillPickItem[]
  /** Connectors für das Plus-Menü (Thread, neuer Chat oder Koordinator). */
  'hub.connectors.forPick': (pick: ConnectorPick) => ThreadConnector[]
  /** Connector dort an/aus (gilt ab der nächsten Nachricht). */
  'hub.connectors.setForPick': (pick: ConnectorPick, id: string, on: boolean) => ThreadConnector[]
  /** In einem Projekt ein- oder ausschalten. */
  'hub.connectors.setForProject': (id: string, projectId: string, on: boolean) => ConnectorView
  /** MCP-Server aus den Konfigurationen von Claude Code, Codex, Gemini CLI und OpenCode lesen (nur lesend, Werte maskiert). */
  'hub.connectors.importScan': () => ConnectorImportCandidate[]
  /** Ausgewählte Kandidaten übernehmen (liest die Quellen neu; Werte gehen nur in den verschlüsselten Speicher). */
  'hub.connectors.importApply': (ids: string[]) => ConnectorImportResult
  /** OAuth-Anmeldung im Browser starten und auf die Rückleitung warten (bis 5 min). */
  'hub.connectors.oauthSignIn': (id: string) => ConnectorView
  /** Adresse des Client-ID-Metadaten-Dokuments (veröffentlichte Identität, für alle Connectors); '' = keine. */
  'hub.connectors.clientMetadataUrl': () => string
  'hub.connectors.setClientMetadataUrl': (url: string) => string
  /** Offizielle MCP-Registry durchsuchen (leer = Vorschläge). */
  'hub.catalog.search': (query: string, cursor?: string | null) => CatalogPage
  /** Connector aus einem Katalog-Eintrag anlegen; startet nichts. needsSignIn: Server verlangt OAuth. */
  'hub.catalog.install': (input: CatalogInstallInput) => { connector: ConnectorView; needsSignIn: boolean }
  /** OAuth-Token und registrierte Client-Daten löschen. */
  'hub.connectors.oauthSignOut': (id: string) => ConnectorView
}
