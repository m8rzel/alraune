// Gemeinsame Typen des Gerätewechsels (ohne Electron, testbar).
import type { BundleLibrary } from './library'

/** Fester Port des Peer-Servers, per LEITSTAND_PEER_PORT überschreibbar. */
export const DEFAULT_PEER_PORT = 47821
export function peerPort(): number {
  const n = Number(process.env.LEITSTAND_PEER_PORT)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_PEER_PORT
}

/**
 * Version des Gerätewechsel-Protokolls. Erhöhen, wenn ein älteres Ziel einen neuen Arbeitsstand nicht
 * vollständig einspielen könnte (neue Tabellen/Felder, geänderte Endpunkte). v1: bis ecfd788 (12 Tabellen),
 * v2: Projekt-Rechte, Pins, Hub-Artefakte/Docs/Zeitpläne, Schema-Prüfung und Platzprüfung am Ziel.
 * v3: Bibliothek (genutzte Skills, Plugins, Connector-Definitionen ohne Geheimnisse), Auswahl je Projekt/Thread,
 *     Rechte-Stufe des Projekts und „Immer erlauben“ je Thread.
 * v4: Chats ohne Projekt einzeln (BundleData.threadScope) mit Sperre je Thread. Ein reiner Projektwechsel braucht
 *     am Ziel weiter nur v3 (PROJECT_HANDOFF_MIN_PROTOCOL).
 * v5: Designs mit Formen (auch Farben), Zeichnungen, Gruppen (cluster), Sperre und Vorschaubild (design.json). Ein älteres Ziel läse Formen als leere
 *     Notizen und verlöre sie beim nächsten Speichern – darum brauchen jetzt auch Projektwechsel v5.
 */
export const HANDOFF_PROTOCOL = 5
/** Mindestversion des Ziels für einen Projektwechsel (seit v5 wegen der Design-Felder gleich HANDOFF_PROTOCOL). */
export const PROJECT_HANDOFF_MIN_PROTOCOL = 5

/** Reserve, die am Ziel nach dem Einspielen frei bleiben muss. */
export const FREE_SPACE_RESERVE = 256 * 1024 * 1024

/** Dateien ab dieser Größe gehen in Teilen (mit Wiederaufnahme) über die Leitung. */
export const CHUNK_SIZE = 8 * 1024 * 1024

/** Build- und Abhängigkeitsordner, die nie mitwandern (Name auf beliebiger Tiefe). Konfigurierbar. */
export const DEFAULT_EXCLUDE_DIRS = [
  'node_modules',
  '.next',
  '.nuxt',
  '.turbo',
  '.parcel-cache',
  '.vite',
  '.svelte-kit',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.venv',
  'venv',
  '.gradle',
  'DerivedData'
]
export const DEFAULT_EXCLUDE_FILES = ['.DS_Store']

/**
 * project/worktree/artifacts: vollständige Bäume. claude: ausgewählte Transkripte.
 * artifact-file: Datei(en) einer Artefakt-Version, die außerhalb des Artefaktordners des Projekts liegen.
 * skill/plugin: Ordner eines genutzten Skills bzw. Plugins (v3); am Ziel nur geschrieben, wenn es den Eintrag dort nicht gibt.
 */
export type BundleRootKind = 'project' | 'worktree' | 'artifacts' | 'claude' | 'artifact-file' | 'skill' | 'plugin'
export const BUNDLE_ROOT_KINDS: BundleRootKind[] = ['project', 'worktree', 'artifacts', 'claude', 'artifact-file', 'skill', 'plugin']

/** Wurzel eines Teilbaums im Arbeitsstand. Manifest-Pfade lauten `<key>/<relativer Pfad>`. */
export interface BundleRoot {
  key: string
  kind: BundleRootKind
  /** Absoluter Pfad auf der Quelle. */
  sourcePath: string
  /** true = nur ausgewählte Dateien (Claude-Transkripte, Artefakt-Dateien); beim Import wird nichts gelöscht. */
  partial: boolean
  threadId?: string
  /** Nur claude: Arbeitsordner, zu dem die Sitzung gehört (für die neue Ordner-Kodierung). */
  cwd?: string
}

export interface ManifestEntry {
  /** `<rootKey>/<rel>` mit `/` als Trenner. */
  path: string
  type: 'file' | 'dir' | 'symlink'
  size: number
  /** sha256 (hex) des Inhalts; bei Symlinks des Linkziels; bei Ordnern leer. */
  sha256: string
  /** Unix-Modus (nur Rechte-Bits). */
  mode: number
  /** Nur symlink: Linkziel. */
  linkTarget?: string
}

/**
 * Reihenfolge = Einfügereihenfolge (Fremdschlüssel). Jede Tabelle der Datenbank steht entweder hier
 * oder in HANDOFF_EXCLUDED_TABLES (geprüft in tests/handoff-tables.test.ts).
 */
export const TABLE_ORDER = [
  'projects',
  'project_permissions',
  'project_pins',
  'browser_origin_grants',
  'threads',
  'thread_sessions',
  'messages',
  'checklist_items',
  'decisions',
  'memory_docs',
  'memory_versions',
  'routing_rules',
  'routing_suggestions',
  'routing_decisions',
  'events',
  'artifacts',
  'hub_artifact_meta',
  'hub_artifact_versions',
  'hub_artifact_comments',
  'hub_docs',
  'hub_doc_versions',
  'hub_doc_comments',
  'hub_schedules',
  // nur die thread-bezogenen Schlüssel (threads.fallback.<id>, threads.nextModel.<id>)
  'settings'
] as const

export type TableName = (typeof TABLE_ORDER)[number]

/** Tabellen, die bewusst nicht mitwandern, mit Begründung. */
export const HANDOFF_EXCLUDED_TABLES: Record<string, string> = {
  devices: 'Each device keeps its own device list (isSelf, Tailscale addresses)',
  applied_migrations: 'Migration state of the local database',
  deleted_messages: 'Deletion markers only apply on the device where something was deleted (like deleted_threads)',
  deleted_threads: 'Deletion markers only apply on the device where something was deleted; other devices keep their copy (like deleting a project)',
  harness_quota: 'Quotas belong to the account/device, not to the project',
  location_checks: 'Check results only apply to the device that ran the check (reachability, Docker, SSH keys)',
  location_containers: 'Containers only exist in the source device’s Docker',
  hub_connectors: 'Connectors are device setup (values in the keychain), not part of the project',
  hub_skills: 'Skills are the device’s library (files in the data folder), not part of the project',
  hub_plugins: 'Plugins are the device’s library (files in the data folder), not part of the project',
  hub_marketplaces: 'Marketplaces are device setup (copies in the data folder), not part of the project',
  hub_connector_scopes: 'Assignment depends on the device’s connectors; the target uses its own assignment',
  hub_connector_secrets: 'encrypted with safeStorage and bound to the device’s keychain',
  app_control_grants: 'App control applies to this Mac’s apps and Accessibility permission',
  simulator_device_grants: 'Simulators exist only on this Mac (device ids of its Xcode)',
  sync_objects: 'Device’s sync mapping; the target device syncs through its own account',
  sync_pushed: 'Device’s sync state (checksums); the target device keeps its own',
  sync_files: 'Device’s transfer state of synced attachments; the references themselves are in the messages',
  sync_crdt: 'This device’s Yjs state of shared docs/designs; the target device fetches it through its own account',
  sync_crdt_outbox: 'This device’s Yjs changes not uploaded yet',
  sync_crdt_entries: 'Log entries in this device’s Yjs state (for compaction)',
  sync_design_assets: 'Checksums and references of this device’s design files; the references themselves are in the Yjs state',
  share_pieces: 'Hulls of individually shared pieces; they arrive through sync (field piece in the project row), not through handoff',
  artifact_store: 'Live page storage: syncs through the account (Yjs store:<artifact>); without an account it stays on the device',
  hub_comment_tombstones: 'Deletion markers for this device’s sync; deleted comments don’t move anyway'
}

export type Row = Record<string, unknown>

export interface BundleData {
  format: 1
  /** Protokollversion der Quelle (fehlt bei v1). */
  protocol?: number
  exportedAt: string
  sourceDevice: string
  projectId: string
  /** Arbeitsort des Projekts ('local' heute; ssh/cloud später). */
  location: string
  source: { home: string; dataDir: string; projectPath: string }
  roots: BundleRoot[]
  tables: Record<TableName, Row[]>
  /** Threads, die auf der Quelle für den Wechsel angehalten wurden und auf dem Ziel weiterlaufen sollen. */
  resumeThreadIds: string[]
  /** Auf der Quelle ausgelassene Ordnernamen – werden auch am Ziel nie gelöscht. */
  excludeDirs: string[]
  /** Hinweise für den Bericht (z. B. .env-Dateien im Projektordner). */
  notes: { sensitiveFiles: string[]; missingTranscripts: string[] }
  /** Genutzte Bibliothek und Connector-Auswahl (ab v3; fehlt = Ziel bleibt unverändert). */
  library?: BundleLibrary
  /**
   * Ab v4, nur bei „Ohne Projekt“: die Chats, die umziehen. Dann gibt es keinen Projektordner und keine Projektzeile;
   * am Ziel wird nur innerhalb dieser Threads gelöscht, andere Chats ohne Projekt dort bleiben unberührt.
   */
  threadScope?: string[]
}

/** Ziel-Wurzeln beim Einspielen. Heute lokal; ein entfernter Ort käme als weiteres Feld dazu. */
export interface TargetRoots {
  home: string
  dataDir: string
  /** Explizit vorgegebener Projektpfad (sonst: bestehendes Projekt, sonst Home-relativ). */
  projectPath?: string
  excludeDirs?: string[]
}

/** Vom Ziel berechnete Zuordnung Quelle → Ziel. */
export interface ImportPlan {
  projectId: string
  projectPath: string
  rootTargets: Record<string, string>
  /** Präfix-Regeln für Pfade in DB-Zeilen und Dateien, längste zuerst. */
  rules: { from: string; to: string }[]
  /** Wurzeln, die das Ziel nicht braucht (Skill/Plugin dort schon vorhanden): weder angefordert noch geschrieben. */
  skipRoots?: string[]
}

/** Von Tailscale bestätigte Identität der Gegenstelle. */
export interface PeerIdentity {
  loginName: string
  nodeId: string | null
  nodeName: string | null
}
export type PeerVerifier = (remoteIp: string) => Promise<PeerIdentity | null>
