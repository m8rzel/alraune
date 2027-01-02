// IPC channels and types: move a thread to another project, pinned files, storage display per project
// with cleanup of orphaned worktrees, CLI path and terminal for the harness login, artifact lookup.
// Mixed into LeitstandApi (src/shared/ipc.ts).
import type { Artifact, HarnessId, HarnessInfo, Project, Thread } from '../types'
import type { FolderState } from '../folder-state'
import type { HarnessLoginHint } from './harness-login'
import type { ScheduleDevice } from './hub'

// ---------- Move thread ----------

/**
 * How a thread moves:
 * - plain: no own worktree (anymore) – the next run creates a new one in the target project.
 * - same-repo: target is the same Git repo – the worktree moves along via `git worktree move`, the branch stays.
 * - other-repo: other repo, worktree without changes and without own commits – the worktree stays in the source repo
 *   (appears as orphaned in the storage display), the thread starts in the target without a worktree.
 */
export type ThreadMoveMode = 'plain' | 'same-repo' | 'other-repo'

export interface ThreadMoveTarget {
  projectId: string
  name: string
  color: string
  /** null = allowed; otherwise the reason (German, one sentence). */
  blocked: string | null
  mode: ThreadMoveMode | null
  /** What happens when moving (for the dialog). */
  note: string | null
}

export interface ThreadMoveResult {
  thread: Thread
  mode: ThreadMoveMode
  notes: string[]
}

// ---------- Notifications per project ----------

export interface ProjectNotifyPrefs {
  /** Decisions and questions ("needs you"). */
  decisions: boolean
  finished: boolean
  failed: boolean
  reminders: boolean
  /** The coordinator reports on its own in the project chat when a thread is done, asks or fails. */
  coordinatorAuto: boolean
}

// ---------- Pinned files ----------

export interface PinnedFile {
  /** Path relative to the project folder, separated by `/`. */
  path: string
  /** false = missing or (after realpath) no longer inside the project folder. */
  ok: boolean
  isDir: boolean
  size: number | null
  /** Reason if ok = false. */
  problem: string | null
  createdAt: string
}

// ---------- Own project icon ----------

/** Upper limit for .leitstand/icon.png (the UI saves 256 × 256 px). */
export const PROJECT_ICON_MAX_BYTES = 512 * 1024

// ---------- New project from the phone or another computer ----------

export interface FolderListing {
  path: string
  name: string
  /** null = the way up ends here. */
  parent: string | null
  /** Name of the active project that already uses this folder. */
  project: string | null
  /** false = too wide for a project (home folder, whole drive). */
  selectable: boolean
  folders: { name: string; path: string; project: string | null }[]
  /** This many more folders are not listed. */
  more: number
  /** Shortcuts: home folder, folders with projects, external drives. */
  places: { name: string; path: string }[]
}

/** New project on another computer of the user */
export interface ProjectSetUp {
  /** Given by the asking computer: the same ID never leads to a second project. */
  id: string
  /** The folder itself, or with `repo` the folder to clone into. */
  path: string
  /** owner/name on GitHub; the project then has the name of the repo. */
  repo?: string | null
  name?: string
  color?: string | null
}

/** A computer a new project can be created on. */
export type ProjectDevice = Pick<ScheduleDevice, 'id' | 'name' | 'state'>

// ---------- Default folder for projects ----------

export interface ProjectsDirSetting {
  /** null = automatic. */
  path: string | null
  /** The chosen folder does not exist right now; the automatic choice applies meanwhile. */
  missing: boolean
}

// ---------- Storage ----------

export interface StorageEntry {
  key: 'worktrees' | 'artifacts' | 'thumbs' | 'history' | 'handoff'
  label: string
  bytes: number
  /** Short: where the number comes from. */
  detail: string
}

export interface WorktreeInfo {
  /** Absolute path <dataDir>/worktrees/<projectId>/<folder>. */
  path: string
  name: string
  bytes: number
  threadId: string | null
  threadTitle: string | null
  /** A thread still uses the worktree (then never cleanable). */
  inUse: boolean
  branch: string | null
  /** May be removed after confirmation (own, registered leitstand/* worktree without unsaved changes). */
  removable: boolean
  /** Reason why it is (not) removable. */
  reason: string
}

export interface ProjectStorage {
  projectId: string
  entries: StorageEntry[]
  total: number
  worktrees: WorktreeInfo[]
  computedAt: string
}

export interface WorktreeCleanResult {
  removed: string[]
  skipped: { path: string; reason: string }[]
}

// ---------- Connect harness ----------

export interface HarnessBinaryState {
  harness: HarnessId
  /** Self-chosen path (null = automatic search in PATH). */
  custom: string | null
}

// ---------- Look up artifacts ----------

export interface ArtifactLookup {
  id: string
  /** null = no longer exists. */
  artifact: Artifact | null
  /** true = marked as deleted (event artifact.deleted). */
  deleted: boolean
}

export interface ProjectToolsApi {
  /** Possible target projects with a reason if blocked. */
  'threads.moveTargets': (threadId: string) => ThreadMoveTarget[]
  /** Moves the thread including messages, decisions, events (cost), artifacts. Checks everything again. */
  'threads.move': (threadId: string, targetProjectId: string) => ThreadMoveResult

  'projects.notify.get': (projectId: string) => ProjectNotifyPrefs
  /** Change only the named switches; returns the new state. */
  'projects.notify.set': (projectId: string, patch: Partial<ProjectNotifyPrefs>) => ProjectNotifyPrefs

  /** Own images as project icons (.leitstand/icon.png in the project folder): project id → data URL. */
  'projects.icons': () => Record<string, string>
  /** Save a PNG (data URL) as the project's icon; null removes it. */
  'projects.setIcon': (projectId: string, dataUrl: string | null) => void

  /** Default folder for projects of this device: clones and projects taken over from other devices land there. */
  'projects.defaultDir': () => ProjectsDirSetting
  /** null = back to automatic. */
  'projects.setDefaultDir': (path: string | null) => ProjectsDirSetting

  /** Folders below `path`; null = where most projects lie. Only names of folders, only in approved places. deviceId: on another computer. */
  'projects.folders': (path: string | null, deviceId?: string) => FolderListing
  /** Create a folder in `parent`; returns its path. */
  'projects.makeFolder': (parent: string, name: string, deviceId?: string) => string
  /** Phone app: turn an existing folder into a project (each folder only once). */
  'projects.addFolder': (input: { path: string; name: string }) => Project
  /** This computer (SCHEDULE_HERE) first, then the user's other ones */
  'projects.devices': () => ProjectDevice[]
  /** Called by another computer: create a project here. null = still working on it, ask again with the same ID. */
  'projects.setUp': (input: ProjectSetUp) => Project | null
  /** Called by another computer: stop a `setUp` that is still running; returns the project if it was created after all. */
  'projects.settle': (id: string) => Project | null
  /** Create a project on another computer. null = the connection broke off, the outcome is unclear: try again with the same ID. */
  'projects.createOn': (deviceId: string, input: ProjectSetUp) => Project | null
  /** Clear up such an unclear outcome. Fails while the computer does not answer. */
  'projects.settleOn': (deviceId: string, id: string) => Project | null

  /**
   * Bring the project folder up to date with its remote branch if nothing can be lost (fetches at most once a minute).
   * null = up to date or nothing to do, otherwise how far it is behind and why.
   */
  'projects.folderSync': (projectId: string) => FolderState | null
  /** On click: update now, also with uncommitted changes the update does not touch. Fails with the reason. */
  'projects.updateFolder': (projectId: string) => void

  'projects.pins.list': (projectId: string) => PinnedFile[]
  /** File picker (starts in the project folder) and pin. Only paths inside the project folder (realpath). */
  'projects.pins.pick': (projectId: string) => PinnedFile[]
  'projects.pins.add': (projectId: string, path: string) => PinnedFile[]
  'projects.pins.remove': (projectId: string, path: string) => PinnedFile[]

  /** Sizes in the data folder (asynchronously via du), including the worktree list. */
  'projects.storage': (projectId: string) => ProjectStorage
  /** Removes only the named orphaned worktrees after checking them again (git worktree remove without --force). */
  'projects.cleanWorktrees': (projectId: string, paths: string[]) => WorktreeCleanResult

  /** Login command of a harness (even if it is already signed in). */
  'harness.loginCommand': (id: HarnessId) => HarnessLoginHint
  /** Opens Terminal.app and puts the login command on the clipboard. Runs nothing. */
  'harness.openLoginTerminal': (id: HarnessId) => { opened: boolean; command: string }
  'harness.binaryPaths': () => HarnessBinaryState[]
  /** File picker for the CLI; null = cancelled. Checks executability, then re-detects. */
  'harness.pickBinary': (id: HarnessId) => HarnessInfo[] | null
  /** Remove the own path (back to automatic search). */
  'harness.resetBinary': (id: HarnessId) => HarnessInfo[]

  'artifacts.lookup': (ids: string[]) => ArtifactLookup[]
}
