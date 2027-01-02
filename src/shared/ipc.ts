// IPC contract between UI and main process.
// Every method is an ipcMain.handle channel with exactly this name.
// The UI calls: window.leitstand.invoke('threads.list', projectId)
import type {
  Artifact,
  ChecklistItem,
  Decision,
  Device,
  DevicePairing,
  HarnessId,
  HarnessInfo,
  MemoryDoc,
  MemoryVersion,
  Message,
  Project,
  RoutingDecision,
  RoutingResolution,
  RoutingRule,
  RoutingSuggestion,
  Thread,
  ThreadStatus,
  UiEvent
} from './types'
import type { BrowserApi } from './api/browser'
import type { BuddyApi } from './api/buddy'
import type { SimFrameEvent, SimulatorApi } from './api/simulator'
import type { CoordinatorChoice } from './api/coordinator'
import type { DictationApi } from './api/dictation'
import type { GithubApi } from './api/github'
import type { HubApi } from './api/hub'
import type { IncognitoApi } from './api/incognito'
import type { InterruptedApi } from './api/interrupted'
import type { SidebarApi } from './api/sidebar'
import type { FilesApi } from './api/files'
import type { HarnessAccountsApi } from './api/harness-accounts'
import type { HarnessLoginApi } from './api/harness-login'
import type { HarnessMcpApi } from './api/harness-mcp'
import type { LocationsApi } from './api/locations'
import type { PeersApi } from './api/peers'
import type { Phase2Api } from './api/phase2'
import type { ProjectToolsApi } from './api/project-tools'
import type { ReviewApi } from './api/review'
import type { RunaApi } from './api/runa'
import type { RuntimeApi } from './api/runtime'
import type { SearchApi } from './api/search'
import type { SyncApi } from './api/sync'
import type { ShareApi } from './api/share'
import type { UiApi } from './api/ui'

export interface ThreadDeletePreview {
  /** Is working and would be stopped */
  running: boolean
  /** Files changed in the thread's own worktree that aren't in the project yet; null = could not be determined */
  unappliedFiles: number | null
}

export interface ThreadDeleteConfirmed {
  /** Stop the running thread */
  stop?: boolean
  /** Lose changes that aren't in the project yet */
  discardChanges?: boolean
}

export interface ThreadDetail {
  thread: Thread
  messages: Message[]
  checklist: ChecklistItem[]
  decisions: Decision[]
  routing: RoutingDecision | null
}

export interface StartThreadInput {
  projectId: string
  title: string
  prompt: string
  /** Explicit choice; otherwise the router decides. */
  harness?: HarnessId
  model?: string
  /** Effort (e.g. low, high); only if the chosen harness knows it, otherwise the value from routing applies. */
  effort?: string
  taskKind?: string
  /** From the input field of the start page: connectors deselected there in the plus menu apply to the new thread. */
  fromDraft?: boolean
}

export interface SendToThreadOptions {
  /** Switch the harness for this message. */
  harness?: HarnessId
  /** On harness switch: 'once' = only this time, 'rule' = remember as a rule. */
  switchMode?: 'once' | 'rule'
  /** Account for this and the following messages (harness above, otherwise the thread's current one). */
  accountId?: string
}

export interface HandoffStatus {
  projectId: string
  phase: 'idle' | 'pausing' | 'packing' | 'transferring' | 'importing' | 'resuming' | 'done' | 'failed'
  percent: number
  targetDevice: string | null
  detail: string | null
}

/** What a device handoff would replace on the target device, because it changed there since the last one */
export interface HandoffChanges {
  /** Target device */
  device: string
  /** Confirms exactly this state (ReplaceOptions.replace) */
  states: string[]
  total: number
  /** The most important ones: commits first, then files */
  top: { name: string; kind: 'commits' | 'changed' | 'new' | 'deleted' }[]
  /** Too little space there to keep a copy of what is replaced */
  noBackup: boolean
  neededBytes: number
  /** Older version there: it can't check, nothing is known */
  unchecked?: boolean
}

/** ask: return the changes instead of an error; replace: states the user has confirmed */
export interface ReplaceOptions {
  ask?: boolean
  replace?: string[]
}

/** State of app updates (src/main/updater.ts) */
export interface UpdateState {
  /** unsupported: unpackaged/test; none: up to date; ready: downloaded, waiting for restart */
  status: 'unsupported' | 'idle' | 'checking' | 'downloading' | 'ready' | 'none' | 'error'
  current: string
  version?: string
  percent?: number
  error?: string
  checkedAt?: string
}

export interface AppInfo {
  version: string
  dataDir: string
  deviceName: string
  platform: string
}

export interface LeitstandApi extends Phase2Api, BrowserApi, SimulatorApi, LocationsApi, HubApi, HarnessLoginApi, HarnessAccountsApi, HarnessMcpApi, UiApi, SearchApi, ReviewApi, ProjectToolsApi, InterruptedApi, DictationApi, GithubApi, FilesApi, SyncApi, ShareApi, RuntimeApi, IncognitoApi, PeersApi, RunaApi, SidebarApi, BuddyApi {
  'app.info': () => AppInfo
  'update.state': () => UpdateState
  'update.check': () => UpdateState
  'update.install': () => void

  'projects.list': () => Project[]
  'projects.get': (projectId: string) => Project | null
  /** Built-in project for chats without a project (created on first call). */
  'inbox.ensure': () => Project
  'projects.create': (input: { name: string; path: string; color?: string }) => Project
  'projects.update': (projectId: string, patch: Partial<Pick<Project, 'name' | 'color' | 'instructions' | 'pinned' | 'archived' | 'coordinatorModel'>>) => Project
  'projects.pickFolder': () => string | null

  /** Project chat (messages without threadId). */
  /** The newest messages, oldest first (default limit 5000) */
  'chat.list': (projectId: string, limit?: number) => Message[]
  'chat.send': (projectId: string, text: string) => void
  'chat.stop': (projectId: string) => void
  /** Start the coordinator process for the next turn in advance (only if the harness supports it). */
  'chat.prewarm': (projectId: string) => void
  /** Toggle one's own reaction to a message (project chat, thread, chat without a project). */
  'messages.react': (messageId: string, emoji: string) => Message
  /** Delete one's own message (only role user, not on another device). */
  'messages.delete': (messageId: string) => void
  /** Change the visible text of one's own message (tasks and attachments stay); sent along as a note with the next turn. */
  'messages.edit': (messageId: string, text: string) => Message

  /** Coordinator: harness, model, effort. Every installed and signed-in harness can be chosen. */
  'coordinator.effective': (projectId: string) => CoordinatorChoice & { inherited: boolean }
  /** harness null = follow the global default. A switch keeps the chat and hands over with a summary. */
  'coordinator.set': (projectId: string, choice: { harness: HarnessId | null; model?: string | null; effort?: string | null }) => Project
  'coordinator.default': () => CoordinatorChoice
  'coordinator.setDefault': (choice: CoordinatorChoice) => CoordinatorChoice

  'threads.list': (projectId: string) => Thread[]
  'threads.get': (threadId: string) => ThreadDetail
  'threads.start': (input: StartThreadInput) => Thread
  'threads.send': (threadId: string, text: string, opts?: SendToThreadOptions) => void
  'threads.stop': (threadId: string) => void
  /** Prewarm the harness process for the next message (thread opened, input field focused). Silent, without errors. */
  'threads.prewarm': (threadId: string) => void
  /** New chat without a project with a fixed harness: start the CLI already while typing. Silent, without errors. */
  'threads.prewarmNew': (input: { projectId: string; harness: HarnessId; model?: string | null }) => void
  'threads.resume': (threadId: string) => void
  'threads.setStatus': (threadId: string, status: ThreadStatus) => void
  'threads.setReminder': (threadId: string, at: string | null) => void
  'threads.markRead': (threadId: string) => void
  /** What deleting would end or lose, for the confirmation. Fails with the reason if the thread can't be deleted at all. */
  'threads.deletePreview': (threadId: string) => ThreadDeletePreview
  /**
   * Delete a thread/chat permanently. A running thread and changes that aren't in the project yet only go if the user
   * confirmed exactly that (confirmed). trashedFolder: chat folder in the trash.
   */
  'threads.delete': (threadId: string, confirmed?: ThreadDeleteConfirmed) => { trashedFolder: string | null }

  'decisions.list': (projectId: string) => Decision[]
  'decisions.answer': (decisionId: string, answer: string) => void

  'memory.list': (projectId: string) => MemoryDoc[]
  'memory.versions': (docId: string) => MemoryVersion[]
  'memory.save': (docId: string, content: string) => MemoryDoc
  'memory.create': (projectId: string | null, title: string, kind?: MemoryDoc['kind']) => MemoryDoc

  'routing.rules': (projectId?: string | null) => RoutingRule[]
  'routing.saveRule': (rule: Partial<RoutingRule> & Pick<RoutingRule, 'taskKind' | 'harness'>) => RoutingRule
  'routing.deleteRule': (ruleId: string) => void
  'routing.suggestions': (projectId?: string | null) => RoutingSuggestion[]
  'routing.acceptSuggestion': (suggestionId: string) => RoutingRule
  'routing.rejectSuggestion': (suggestionId: string) => void
  'routing.preview': (projectId: string, prompt: string, taskKind?: string) => RoutingResolution

  /** projectId: as seen by the computer this project runs on */
  'harness.list': (projectId?: string) => HarnessInfo[]
  'harness.refresh': () => HarnessInfo[]

  'artifacts.list': (projectId: string) => Artifact[]
  /** Returns a URL in the own scheme leitstand-artifact://… for the sandboxed preview. */
  'artifacts.url': (artifactId: string) => string

  /** Terminal per thread (shell in the thread's working folder). Data comes via 'leitstand:pty'. */
  'pty.open': (threadId: string) => { ptyId: string; backlog: string }
  'pty.write': (ptyId: string, data: string) => void
  'pty.resize': (ptyId: string, cols: number, rows: number) => void
  'pty.close': (ptyId: string) => void

  'devices.list': () => Device[]
  'devices.refresh': () => Device[]
  /** Own computers with the app; only paired ones get keys and sign-ins. */
  'devices.pairings': () => DevicePairing[]
  /** Code to compare on both computers. */
  'devices.pairingCode': (id: string) => string
  /** The user says the code is the same on both. Throws if it is another one by now. */
  'devices.pair': (id: string, code: string) => boolean
  /** Remote control by the iPhone app (src/main/handoff/remote.ts); on by default. */
  'remote.enabled': () => boolean
  'remote.setEnabled': (on: boolean) => boolean
  /** opts.threadIds: chats without a project that move along (with a project additionally, "Take everything along"). */
  /** With opts.ask: returns what would be replaced on the target and does nothing until it is confirmed; null = handed off. */
  /** moveSchedules: the project's scheduled tasks change to that computer too; otherwise they stay with this one and pause. */
  'handoff.start': (projectId: string, deviceId: string, opts?: { threadIds?: string[]; moveSchedules?: boolean } & ReplaceOptions) => HandoffChanges | null
  'handoff.status': (projectId: string) => HandoffStatus
  'handoff.reclaim': (projectId: string, opts?: ReplaceOptions & { moveSchedules?: boolean }) => HandoffChanges | null
  /** Bring back chats without a project that have moved to another device. */
  'handoff.reclaimThreads': (threadIds: string[], opts?: ReplaceOptions) => HandoffChanges | null
}

export type ApiChannel = keyof LeitstandApi
export type ApiArgs<K extends ApiChannel> = Parameters<LeitstandApi[K]>
export type ApiResult<K extends ApiChannel> = Awaited<ReturnType<LeitstandApi[K]>>

export const UI_EVENT_CHANNEL = 'leitstand:event'
export const PTY_DATA_CHANNEL = 'leitstand:pty'
export interface PtyDataEvent {
  ptyId: string
  data: string
  exited?: boolean
}

export interface PreloadBridge {
  /** Operating system (process.platform), synchronous for shortcuts and title bar; missing in tests (then macOS). */
  platform?: string
  invoke<K extends ApiChannel>(channel: K, ...args: ApiArgs<K>): Promise<ApiResult<K>>
  onEvent(cb: (e: UiEvent) => void): () => void
  onPty(cb: (e: PtyDataEvent) => void): () => void
  /** Live picture of a simulator, only for windows that called sim.watch */
  onSim(cb: (e: SimFrameEvent) => void): () => void
  /** Path of a dragged file (Electron webUtils); empty if it has none (e.g. from the clipboard). */
  pathForFile(file: File): string
}
