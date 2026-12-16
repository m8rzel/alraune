// Gemeinsame Typen des Gerätewechsels (ohne Electron, testbar).

/** Fester Port des Peer-Servers, per LEITSTAND_PEER_PORT überschreibbar. */
export const DEFAULT_PEER_PORT = 47821
export function peerPort(): number {
  const n = Number(process.env.LEITSTAND_PEER_PORT)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_PEER_PORT
}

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

/** Wurzel eines Teilbaums im Arbeitsstand. Manifest-Pfade lauten `<key>/<relativer Pfad>`. */
export interface BundleRoot {
  key: string
  kind: 'project' | 'worktree' | 'artifacts' | 'claude'
  /** Absoluter Pfad auf der Quelle. */
  sourcePath: string
  /** true = nur ausgewählte Dateien (Claude-Transkripte); beim Import wird nichts gelöscht. */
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

export type TableName =
  | 'projects'
  | 'threads'
  | 'messages'
  | 'checklist_items'
  | 'decisions'
  | 'memory_docs'
  | 'memory_versions'
  | 'routing_rules'
  | 'routing_suggestions'
  | 'routing_decisions'
  | 'events'
  | 'artifacts'

/** Reihenfolge = Einfügereihenfolge (Fremdschlüssel). */
export const TABLE_ORDER: TableName[] = [
  'projects',
  'threads',
  'messages',
  'checklist_items',
  'decisions',
  'memory_docs',
  'memory_versions',
  'routing_rules',
  'routing_suggestions',
  'routing_decisions',
  'events',
  'artifacts'
]

export type Row = Record<string, unknown>

export interface BundleData {
  format: 1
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
}

/** Von Tailscale bestätigte Identität der Gegenstelle. */
export interface PeerIdentity {
  loginName: string
  nodeId: string | null
  nodeName: string | null
}
export type PeerVerifier = (remoteIp: string) => Promise<PeerIdentity | null>
