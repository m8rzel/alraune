// Shared types of the device handoff (without Electron, testable).
import type { BundleLibrary } from './library'

/** Fixed port of the peer server, overridable via LEITSTAND_PEER_PORT. */
export const DEFAULT_PEER_PORT = 47821
export function peerPort(): number {
  const n = Number(process.env.LEITSTAND_PEER_PORT)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : DEFAULT_PEER_PORT
}

/**
 * Version of the device handoff protocol. Increase it when an older target couldn't fully apply a new working
 * state (new tables/fields, changed endpoints). v1: up to ecfd788 (12 tables),
 * v2: project permissions, pins, hub artifacts/docs/schedules, schema check and space check at the target.
 * v3: library (used skills, plugins, connector definitions without secrets), selection per project/thread,
 *     the project's permission level and "Always allow" per thread.
 * v4: chats without a project individually (BundleData.threadScope) with a lock per thread. A pure project handoff still
 *     only needs v3 at the target (PROJECT_HANDOFF_MIN_PROTOCOL).
 * v5: designs with shapes (also colors), drawings, groups (cluster), lock and preview image (design.json). An older target would read shapes as empty
 *     notes and lose them on the next save – that's why project handoffs now need v5 too.
 */
export const HANDOFF_PROTOCOL = 5
/** Minimum target version for a project handoff (since v5 equal to HANDOFF_PROTOCOL because of the design fields). */
export const PROJECT_HANDOFF_MIN_PROTOCOL = 5

/** Reserve that must remain free at the target after the import. */
export const FREE_SPACE_RESERVE = 256 * 1024 * 1024

/** Files of this size and up go over the wire in chunks (with resumption). */
export const CHUNK_SIZE = 8 * 1024 * 1024

/** Build and dependency folders that never move along (name at any depth). Configurable. */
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
 * project/worktree/artifacts: complete trees. claude: selected transcripts.
 * artifact-file: file(s) of an artifact version that lie outside the project's artifact folder.
 * skill/plugin: folder of a used skill or plugin (v3); only written at the target if the entry doesn't exist there.
 */
export type BundleRootKind = 'project' | 'worktree' | 'artifacts' | 'claude' | 'artifact-file' | 'skill' | 'plugin'
export const BUNDLE_ROOT_KINDS: BundleRootKind[] = ['project', 'worktree', 'artifacts', 'claude', 'artifact-file', 'skill', 'plugin']

/** Root of a subtree in the working state. Manifest paths read `<key>/<relative path>`. */
export interface BundleRoot {
  key: string
  kind: BundleRootKind
  /** Absolute path on the source. */
  sourcePath: string
  /** true = only selected files (Claude transcripts, artifact files); nothing is deleted on import. */
  partial: boolean
  threadId?: string
  /** claude only: working folder the session belongs to (for the new folder encoding). */
  cwd?: string
}

export interface ManifestEntry {
  /** `<rootKey>/<rel>` with `/` as separator. */
  path: string
  type: 'file' | 'dir' | 'symlink'
  size: number
  /** sha256 (hex) of the content; for symlinks of the link target; empty for folders. */
  sha256: string
  /** Unix mode (permission bits only). */
  mode: number
  /** symlink only: link target. */
  linkTarget?: string
}

/**
 * Order = insertion order (foreign keys). Every table of the database is either here
 * or in HANDOFF_EXCLUDED_TABLES (checked in tests/handoff-tables.test.ts).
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
  // only the thread-related keys (threads.fallback.<id>, threads.nextModel.<id>)
  'settings'
] as const

export type TableName = (typeof TABLE_ORDER)[number]

/** Tables that deliberately don't move along, with the reason. */
export const HANDOFF_EXCLUDED_TABLES: Record<string, string> = {
  devices: 'Each device keeps its own device list (isSelf, Tailscale addresses)',
  applied_migrations: 'Migration state of the local database',
  deleted_messages: 'Deletion markers only apply on the device where something was deleted (like deleted_threads)',
  deleted_threads: 'Deletion markers only apply on the device where something was deleted; other devices keep their copy (like deleting a project)',
  harness_quota: 'Quotas belong to the account/device, not to the project',
  location_checks: 'Check results only apply to the device that ran the check (reachability, Docker, SSH keys)',
  location_containers: 'Containers only exist in the source device’s Docker',
  hub_schedules: 'A task belongs to the device chosen for it; it only moves when asked for (hub/schedule-devices.ts)',
  hub_connectors: 'Connectors are device setup (values in the keychain), not part of the project',
  hub_skills: 'Skills are the device’s library (files in the data folder), not part of the project',
  hub_plugins: 'Plugins are the device’s library (files in the data folder), not part of the project',
  hub_marketplaces: 'Marketplaces are device setup (copies in the data folder), not part of the project',
  hub_connector_scopes: 'Assignment depends on the device’s connectors; the target uses its own assignment',
  hub_connector_secrets: 'encrypted with safeStorage and bound to the device’s keychain',
  app_control_grants: 'App control applies to this Mac’s apps and Accessibility permission',
  runa_mandates: 'Runa looks at a project from one device only; on the target she gets her task again',
  runa_log: 'Diary of the Runa on this device',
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
  /** Protocol version of the source (missing for v1). */
  protocol?: number
  exportedAt: string
  sourceDevice: string
  projectId: string
  /** Work location of the project ('local' today; ssh/cloud later). */
  location: string
  source: { home: string; dataDir: string; projectPath: string }
  roots: BundleRoot[]
  tables: Record<TableName, Row[]>
  /** Threads that were paused on the source for the handoff and should continue on the target. */
  resumeThreadIds: string[]
  /** Folder names excluded on the source – never deleted at the target either. */
  excludeDirs: string[]
  /** Notes for the report (e.g. .env files in the project folder). */
  notes: { sensitiveFiles: string[]; missingTranscripts: string[] }
  /** Used library and connector selection (from v3; missing = target stays unchanged). */
  library?: BundleLibrary
  /**
   * From v4, only for "Ohne Projekt": the chats that move. Then there is no project folder and no project row;
   * at the target, deletion happens only within these threads, other chats without a project there stay untouched.
   */
  threadScope?: string[]
}

/** Target roots on import. Local today; a remote location would come as an additional field. */
export interface TargetRoots {
  home: string
  dataDir: string
  /** Explicitly given project path (otherwise: existing project, otherwise projectsDir, otherwise relative to home). */
  projectPath?: string
  /** Default folder for projects of this device: a project that is new here lands in it. */
  projectsDir?: string | null
  excludeDirs?: string[]
}

/** Source → target mapping computed by the target. */
export interface ImportPlan {
  projectId: string
  projectPath: string
  rootTargets: Record<string, string>
  /** Prefix rules for paths in DB rows and files, longest first. */
  rules: { from: string; to: string }[]
  /** Roots the target doesn't need (skill/plugin already present there): neither requested nor written. */
  skipRoots?: string[]
}

/** The peer's identity as confirmed by Tailscale. */
export interface PeerIdentity {
  loginName: string
  nodeId: string | null
  nodeName: string | null
}
/** What Tailscale gives as login for all devices that have a tag: it says nothing about whose they are */
export const TAGGED_LOGIN = 'tagged-devices'
export type PeerVerifier = (remoteIp: string) => Promise<PeerIdentity | null>
