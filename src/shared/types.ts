// Shared domain types for main process and UI.
// Timestamps are always ISO strings (UTC), IDs are short random strings.

import type { HarnessAccountInfo } from './api/harness-accounts'
import type { SyncProgress } from './api/sync'

export const HARNESS_IDS = ['claude-code', 'codex', 'gemini', 'opencode', 'grok'] as const

/** Built-in project for chats without a project: never in project lists, every thread works in its own scratch folder. */
export const INBOX_PROJECT_ID = 'prj_inbox'
export const INBOX_NAME = 'Ohne Projekt'
/** Color of the hidden project 'Ohne Projekt'. */
export const INBOX_COLOR = '#8B8B93'
export type HarnessId = (typeof HARNESS_IDS)[number]

export const HARNESS_LABELS: Record<HarnessId, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  grok: 'Grok Build'
}

/** Initials for the neutral tile that stands for an agent instead of its maker's logo (docs/BRANDING.md). Same as in the phone app and the extension. */
export const HARNESS_INITIALS: Record<HarnessId, string> = {
  'claude-code': 'CC',
  codex: 'Cx',
  gemini: 'Ge',
  opencode: 'OC',
  grok: 'Gr'
}

/** Task kinds the routing decides by. Freely extensible, these are the defaults. */
export const TASK_KINDS = ['code', 'research', 'review', 'writing', 'data', 'design', 'ops', 'other'] as const
export type TaskKind = (typeof TASK_KINDS)[number] | (string & {})

/** English labels; show them with t(TASK_KIND_LABELS[kind]). */
export const TASK_KIND_LABELS: Record<string, string> = {
  code: 'Code and PRs',
  research: 'Research',
  review: 'Review',
  writing: 'Writing',
  data: 'Data on the device',
  design: 'Design',
  ops: 'Ops and deploy',
  other: 'Miscellaneous'
}

/** Another computer of the user that runs the app */
export interface PeerDevice {
  id: string
  name: string
  /** Only for projects pinned here: the computer can't be reached right now, what is shown is the last known state. */
  offline?: boolean
}

/** open = never confirmed, changed = it shows other keys than the confirmed ones */
export interface DevicePairing {
  id: string
  state: 'paired' | 'open' | 'changed'
}

export interface Project {
  id: string
  name: string
  /** Absolute path to the working folder (usually a Git repo). */
  path: string
  color: string
  /** Project instructions (free-form, Markdown). */
  instructions: string
  coordinatorSessionId: string | null
  coordinatorModel: string | null
  /** Harness of the coordinator; null = global default (setting "coordinator.default"). */
  coordinatorHarness: HarnessId | null
  coordinatorEffort: string | null
  /** Set when the project has moved to another device: device name. */
  lockedByDevice: string | null
  lockedAt: string | null
  pinned: boolean
  archived: boolean
  /** Working location: 'local' today, later 'ssh:<host>' or 'cloud:<env>'. */
  location: string
  createdAt: string
  updatedAt: string
  /** Only in the UI: the project runs on this other computer and is controlled from here (shared/api/peers.ts). */
  device?: PeerDevice
}

export type ThreadStatus =
  | 'queued' // created, not yet started
  | 'running' // harness is working
  | 'needs_you' // waiting for a decision/answer
  | 'review' // done, ready for review
  | 'reminder' // reminder set
  | 'done' // resolved
  | 'failed'
  | 'stopped'

/** English labels; show them with t(THREAD_STATUS_LABELS[status]). */
export const THREAD_STATUS_LABELS: Record<ThreadStatus, string> = {
  queued: 'Waiting to start',
  running: 'In progress',
  needs_you: 'Needs you',
  review: 'Ready for review',
  reminder: 'Reminder set',
  done: 'Resolved',
  failed: 'Failed',
  stopped: 'Stopped'
}

export interface Thread {
  id: string
  projectId: string
  title: string
  status: ThreadStatus
  harness: HarnessId
  model: string | null
  effort: string | null
  taskKind: string | null
  /** Working folder of the thread (own Git worktree, or the project folder if there is no Git). */
  worktreePath: string | null
  branch: string | null
  /** Session ID of the harness (e.g. Claude Code session_id) for --resume. */
  sessionId: string | null
  /** Current step for the overview. */
  stepText: string | null
  reminderAt: string | null
  unread: boolean
  /** Only chats without a project: moved to this device (continue working there or bring back). */
  lockedByDevice: string | null
  lockedAt: string | null
  createdAt: string
  updatedAt: string
}

export type MessageRole = 'user' | 'coordinator' | 'thread' | 'system'

/**
 * kind controls the display:
 * - text: normal message (Markdown)
 * - tool_use / tool_result: tool activity of a harness
 * - thread_card: reference to a thread in the project chat (meta.threadId)
 * - routing_card: "Routing saved" (meta.ruleId) or suggestion (meta.suggestionId)
 * - decision_card: decision (meta.decisionId)
 * - artifact: artifact tile (meta.artifactId)
 * - status: short status line (e.g. "Codex chosen because …")
 * - error
 * - activity: activity card of a tool with its own look (meta.activity: 'browser' | 'app' …),
 *   rendered by components/ActivityCard.tsx
 */
export type MessageKind =
  | 'text'
  | 'tool_use'
  | 'tool_result'
  | 'thread_card'
  | 'routing_card'
  | 'decision_card'
  | 'artifact'
  | 'status'
  | 'error'
  | 'activity'
  /** Result files of a run or attached by the harness (meta: ResultFilesMeta) */
  | 'result_files'

/** Reaction below a message (messages.meta.reactions). by: the user themselves or a harness/the coordinator (name). */
export interface MessageReaction {
  emoji: string
  by: 'user' | 'agent'
  /** With by 'agent': who reacted (e.g. "Claude Code", "Coordinator"). */
  name?: string
  /** The user's 👍/👎 has already been passed on as a note to the next turn. */
  noted?: boolean
}

export interface Message {
  id: string
  projectId: string
  /** null = project chat with the coordinator. */
  threadId: string | null
  role: MessageRole
  kind: MessageKind
  content: string
  meta: Record<string, unknown>
  createdAt: string
}

export type ChecklistState = 'todo' | 'doing' | 'done'
export interface ChecklistItem {
  id: string
  threadId: string
  position: number
  text: string
  state: ChecklistState
}

export interface DecisionOption {
  id: string
  label: string
  description?: string
  recommended?: boolean
}

export type DecisionKind = 'choice' | 'permission' | 'harness_switch'
export interface Decision {
  id: string
  projectId: string
  threadId: string | null
  kind: DecisionKind
  /** The whole text. Question cards keep their parts in meta.ask (decision-card.ts), permission cards in meta.card. */
  question: string
  options: DecisionOption[]
  /** Free text of the recommendation, optional. */
  recommendation: string | null
  status: 'open' | 'answered' | 'cancelled'
  /** Chosen option ID or free text. */
  answer: string | null
  meta: Record<string, unknown>
  createdAt: string
  answeredAt: string | null
}

export type MemoryDocKind = 'memory' | 'goal' | 'instructions' | 'routing'
export interface MemoryDoc {
  id: string
  /** null = account-wide (global). */
  projectId: string | null
  slug: string
  title: string
  kind: MemoryDocKind
  content: string
  version: number
  updatedAt: string
}
export interface MemoryVersion {
  id: string
  docId: string
  version: number
  content: string
  author: string
  createdAt: string
}

export type RuleSource = 'user' | 'detected'
export interface RoutingMatch {
  /** Keywords of which at least one must occur in the task (lowercase). */
  keywords?: string[]
  repo?: string
  folder?: string
  device?: string
  language?: string
}
export interface RoutingRule {
  id: string
  /** null = applies to all projects. */
  projectId: string | null
  taskKind: string
  match: RoutingMatch
  harness: HarnessId
  model: string | null
  effort: string | null
  /** Fallback order after the first harness. */
  fallback: HarnessId[]
  source: RuleSource
  /** 0..1, only relevant for detected rules; rules from you have 1. */
  confidence: number
  enabled: boolean
  appliedCount: number
  overriddenCount: number
  lastUsedAt: string | null
  label: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface RoutingSuggestion {
  id: string
  projectId: string | null
  /** Suggested rule (without IDs/counters). */
  rule: Pick<RoutingRule, 'taskKind' | 'match' | 'harness' | 'model' | 'fallback' | 'projectId' | 'label'> & { effort?: string | null }
  evidence: string
  status: 'pending' | 'accepted' | 'rejected'
  createdAt: string
}

export interface RoutingResolution {
  harness: HarnessId
  model: string | null
  effort: string | null
  fallback: HarnessId[]
  ruleId: string | null
  taskKind: string
  /** Human-readable: "Codex chosen because of rule 'Data on the MacBook' (by you, applied 14×)". */
  reason: string
  fallbackUsed: boolean
}

export interface RoutingDecision {
  id: string
  threadId: string
  projectId: string
  taskKind: string
  harness: HarnessId
  model: string | null
  ruleId: string | null
  reason: string
  fallbackUsed: boolean
  overridden: boolean
  createdAt: string
}

export interface HarnessInfo {
  id: HarnessId
  label: string
  installed: boolean
  binaryPath: string | null
  version: string | null
  /** Signed in to the best of our knowledge (e.g. login file present). null = unknown. */
  loggedIn: boolean | null
  /** Subscription/access label, e.g. "Claude Max". */
  plan: string | null
  status: 'connected' | 'not_installed' | 'not_logged_in' | 'error'
  detail: string | null
  models: string[]
  /** Address of the login if the CLI reports it; only kept in memory. */
  email?: string | null
  /**
   * Only if the harness has more than one account: state of each, main account first. status, plan and models above then
   * describe the default account.
   */
  accounts?: HarnessAccountInfo[]
}

export interface Device {
  id: string
  name: string
  hostname: string
  tailscaleIp: string | null
  os: string | null
  isSelf: boolean
  online: boolean
  /** Is Leitstand running there (port reachable)? */
  leitstandRunning: boolean
  lastSeen: string | null
}

export interface Artifact {
  id: string
  projectId: string
  threadId: string | null
  title: string
  kind: 'html' | 'markdown' | 'image' | 'file' | 'link'
  /** Path relative to the artifact folder, or URL for kind=link. */
  path: string
  version: number
  createdAt: string
}

/** Persisted protocol event (table events). */
export interface AppEventRecord {
  id: string
  projectId: string | null
  threadId: string | null
  type: string
  payload: Record<string, unknown>
  createdAt: string
}

/**
 * Live events to the UI (via the 'leitstand:event' channel).
 * After an event the UI reloads the affected data; the payload is only a hint.
 */
export type UiEvent =
  | { type: 'project.updated'; projectId: string }
  /** Project chat changed without message.created (sync imported messages, fetched attachments) */
  | { type: 'chat.changed'; projectId: string }
  | { type: 'projects.changed' }
  /** The project folder was updated from its remote, or is (no longer) behind (src/main/projects/folder-sync.ts) */
  | { type: 'project.folder'; projectId: string }
  /** State of app updates changed (read update.state again) */
  | { type: 'update.changed' }
  | { type: 'message.created'; projectId: string; threadId: string | null; message: Message }
  /** Own message deleted (provisional lists remove it; reloading happens via thread.updated or chat.changed) */
  | { type: 'message.deleted'; projectId: string; threadId: string | null; messageId: string }
  | { type: 'message.delta'; projectId: string; threadId: string | null; messageId: string; text: string }
  | { type: 'thread.updated'; projectId: string; threadId: string }
  /** Incognito chat changed (only to the windows of this Mac, never to remote control or sync) */
  | { type: 'incognito.updated'; chat: import('./api/incognito').IncognitoChat }
  | { type: 'checklist.updated'; projectId: string; threadId: string }
  /** Scheduled tasks changed (created, ran, deleted), also from a thread or by the coordinator. */
  | { type: 'schedules.updated'; projectId: string }
  | { type: 'decision.updated'; projectId: string; threadId: string | null; decisionId: string }
  | { type: 'memory.updated'; projectId: string | null; docId: string }
  | { type: 'routing.updated'; projectId: string | null }
  | { type: 'harness.updated' }
  /** ⌘W from the app menu: close the active content tab (otherwise the window). */
  | { type: 'app.closeTab' }
  | { type: 'app.about' }
  /** "Settings…" (⌘,) from the app menu: open the settings dialog */
  | { type: 'app.settings' }
  /** Window in full screen (title bar without traffic lights shifts left) – only to the affected window */
  | { type: 'window.fullscreen'; on: boolean }
  /** Swipe gesture or mouse buttons back/forward – only to the affected window */
  | { type: 'nav.step'; dir: -1 | 1 }
  | { type: 'devices.updated' }
  /** Desk buddy connected, gone, paired or switched on or off (src/main/buddy/) */
  | { type: 'buddy.updated' }
  /** Projects or chats of another computer appeared, changed or are gone (src/main/handoff/peers.ts), only to the windows */
  | { type: 'peers.updated' }
  /** Simulator of a thread opened, closed or changed (src/main/simulator) */
  /** devices: a device was opened, released or shut down (otherwise only the state of the open one changed) */
  | { type: 'sim.updated'; projectId: string; threadId: string; devices?: boolean }
  /** File is being fetched from an SSH target (bytes so far / total) */
  | { type: 'files.progress'; path: string; received: number; total: number }
  /** Storage location, sign-in or sync state changed (src/main/sync/) */
  | { type: 'sync.updated' }
  /** Progress or state of an attachment transfer changed (throttled, src/main/sync/files.ts) */
  | { type: 'sync.transfers' }
  /** Sync of many entries: visible runs (throttled, at most four per second; empty: done) */
  | { type: 'sync.progress'; items: SyncProgress[] }
  /** Sharing, links, subscription or organization changed (src/main/sync/) */
  | { type: 'share.updated' }
  /** A link address came in via the app scheme (alraune://link/…); fetch it with share.takeIncomingLink */
  | { type: 'link.incoming' }
  | { type: 'handoff.progress'; projectId: string; phase: string; percent: number; detail?: string; role?: 'send' | 'receive' }
  /** Runa: mandate, diary, settings or "is looking right now" changed (src/main/runa/); null = not about one project */
  | { type: 'runa.updated'; projectId: string | null }
  | { type: 'coordinator.busy'; projectId: string; busy: boolean }
  /** Storage of a live page changed (runtime/datastore.ts, also through sync) */
  | { type: 'artifact.store'; artifactId: string }
  /** Message to exactly one open live page (room, intermediate state of an answer); the UI passes it on */
  | { type: 'artifact.push'; instance: string; push: import('./api/runtime').RuntimePush }
  /** Pinned items or folders of the library changed (hub/library-prefs.ts). */
  | { type: 'library.updated' }
  /** Connector arrived from another computer or reached one (handoff/connector-share.ts) */
  | { type: 'connectors.updated' }
  /** The window reported a new order, symbol or opened artifact of the sidebar (projects/sidebar.ts), for the phone app. */
  | { type: 'sidebar.updated' }
  /** Marketplaces changed or checked for changes in the background (hub/plugins.ts). */
  | { type: 'marketplaces.updated' }
  | { type: 'dictation.event'; sessionId: string; event: import('./api/dictation').DictationEvent }
