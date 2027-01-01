// Interface between the iPhone app and Alraune on a Mac (remote control).
// Counterpart on the desktop: src/main/handoff/remote.ts. The types mirror src/shared/types.ts (only the fields
// the app needs) – when they change there, update them here as well.
//
// Transport 1 (first): directly in the tailnet to the Mac's peer server, http://<tailscale-ip|magicdns>:<port>
//   Required header: x-leitstand: 1 (no Origin). The Mac checks via `tailscale whois` whether the iPhone
//   belongs to the same Tailscale account.
//   GET  /leitstand/hello                    → Hello (already exists for switching devices)
//   POST /leitstand/remote/call              { channel, args } → { result } | { error }
//   GET  /leitstand/remote/events?after=<seq>&boot=<bootId>&wait=<s>  → EventsResponse (Long-Poll, wait ≤ 25)
//   Errors come as HTTP status ≠ 200 with { error } (German): 403 not allowed/other account,
//   400 invalid or rejected by the Mac (e.g. project runs on another device), 503 channel not ready yet.
//   A freshly connected iPhone can see 403 for up to 60 s (Tailscale whois is cached).
// Counterpart on the desktop with the channel list at runtime: src/main/handoff/remote.ts (REMOTE_CHANNELS).
// Transport 2 (fallback): sync server – not built yet, see mobile/README.md.

export const DEFAULT_PEER_PORT = 47821

/** ID of the built-in project for chats without a project (like INBOX_PROJECT_ID on the desktop). */
export const INBOX_PROJECT_ID = 'prj_inbox'
/** Stored name of the built-in project (same value as the desktop's INBOX_NAME, do not translate). */
export const INBOX_NAME = 'Ohne Projekt'
/** Display name (English source text, show through t()). */
export const INBOX_LABEL = 'No project'

export type HarnessId = 'claude-code' | 'codex' | 'gemini' | 'opencode' | 'grok'

export type ThreadStatus = 'queued' | 'running' | 'needs_you' | 'review' | 'reminder' | 'done' | 'failed' | 'stopped'

/** English source text; show through t(). */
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

export interface Hello {
  app: string
  version: number
  protocol: number
  deviceName: string
}

export interface Project {
  id: string
  name: string
  color: string
  pinned: boolean
  archived: boolean
  lockedByDevice: string | null
  updatedAt: string
  createdAt?: string
}

/** The sidebar as this Mac shows it, like src/shared/api/sidebar.ts. */
export interface SidebarArtifact {
  key: string
  title: string
  projectId: string
  type: string
  at: string
}
export interface SidebarView {
  /** Own order of the pinned projects (ids). */
  order: string[]
  /** Projects of another computer that are pinned here (ids); Macs that do not tell leave it out. */
  peerPins?: string[]
  /** Project id → chosen symbol (lib/projectSymbols.ts), or 'initials'. */
  symbols: Record<string, string>
  /** Sorting of the projects page on the desktop; only versions of the app up to December 2026 use it. */
  sort: 'updated' | 'created' | 'alpha'
  /** Marked as unread by hand. */
  unread: string[]
  /** Project id → latest unread thread that was already there while the project was open on the Mac. */
  seen: Record<string, string>
  /** Opened artifacts for "Recent items". */
  opened: SidebarArtifact[]
  /** Pinned artifacts in their order. */
  pins: SidebarArtifact[]
  /** Project id → version of its own image. */
  images: Record<string, string>
}

/** Interrupted threads that do not continue by themselves, like src/shared/api/interrupted.ts. */
export interface InterruptedNotice {
  at: string
  threads: { threadId: string; projectId: string; projectName: string; title: string }[]
}

/** Like src/shared/api/project-tools.ts on the desktop. */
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

export interface Thread {
  id: string
  projectId: string
  title: string
  status: ThreadStatus
  harness: HarnessId
  model: string | null
  effort: string | null
  branch: string | null
  stepText: string | null
  unread: boolean
  createdAt: string
  updatedAt: string
}

export type MessageRole = 'user' | 'coordinator' | 'thread' | 'system'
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
  | 'result_files'

export interface Message {
  id: string
  projectId: string
  threadId: string | null
  role: MessageRole
  kind: MessageKind
  content: string
  meta: Record<string, unknown>
  createdAt: string
}

export interface ChecklistItem {
  id: string
  threadId: string
  position: number
  text: string
  state: 'todo' | 'doing' | 'done'
}

export interface DecisionOption {
  id: string
  label: string
  description?: string
  recommended?: boolean
}

export interface Decision {
  id: string
  projectId: string
  threadId: string | null
  kind: 'choice' | 'permission' | 'harness_switch'
  /** The whole text in plain words */
  question: string
  /** ask: the text in parts (lib/decisionCard.ts); older Macs do not send it */
  meta?: { ask?: unknown } | null
  options: DecisionOption[]
  recommendation: string | null
  status: 'open' | 'answered' | 'cancelled'
  answer: string | null
  createdAt: string
}

export interface ThreadDetail {
  thread: Thread
  messages: Message[]
  checklist: ChecklistItem[]
  decisions: Decision[]
}

export interface HarnessInfo {
  id: HarnessId
  label: string
  installed: boolean
  status: 'connected' | 'not_installed' | 'not_logged_in' | 'error'
  models: string[]
  /** Several accounts per harness; missing with only one and on older Macs. */
  accounts?: HarnessAccount[]
}

export interface HarnessAccount {
  id: string
  label: string
  isDefault: boolean
  status: HarnessInfo['status']
  plan: string | null
}

/** Account a thread uses; 'project' = fixed in the project settings, the thread cannot switch. */
export interface ThreadAccount {
  accountId: string
  source: 'project' | 'thread' | 'default'
}

export interface CoordinatorChoice {
  harness: HarnessId
  model: string | null
  effort: string | null
}

export interface Device {
  id: string
  name: string
  hostname: string
  tailscaleIp: string | null
  os: string | null
  isSelf: boolean
  online: boolean
  leitstandRunning: boolean
  lastSeen: string | null
}

export interface Artifact {
  id: string
  projectId: string
  threadId: string | null
  title: string
  kind: 'html' | 'markdown' | 'image' | 'file' | 'link'
  version: number
  createdAt: string
}

/** Like PhoneShareOptions in src/main/handoff/artifact-share.ts. */
export interface ArtifactShareOptions {
  formats: { format: string; label: string; description: string }[]
  /** blocked: why there is no link; external: the artifact is itself a link; days: how long a new one lasts; live: goes out without the page's live data */
  link: { blocked: string | null; external: boolean; days: number; live: boolean }
}

export interface StartThreadInput {
  projectId: string
  title: string
  prompt: string
  harness?: HarnessId
  model?: string
  effort?: string
}

/** State of the Mac for the device view (new, only for the app). */
export interface RemoteStatus {
  deviceName: string
  appVersion: string
  platform: string
  cpuPercent: number | null
  memUsedGb: number
  memTotalGb: number
  runningThreads: number
  /** Running and waiting threads of all projects on this Mac. */
  activeThreads: Thread[]
  /** The harness of a running thread can be switched; older Macs silently leave the switch out. */
  harnessSwitch?: boolean
  /** The project account can be changed from the phone; missing on older Macs. */
  projectAccounts?: boolean
}

export interface ThreadMoveTarget {
  projectId: string
  name: string
  color: string
  /** Reason why the move is not possible; null = possible. */
  blocked: string | null
  mode: string | null
  note: string | null
}
export interface ThreadMoveResult {
  thread: Thread
  mode: string
  notes: string[]
}
export interface ArtifactVersion {
  id: string
  artifactId: string
  version: number
  note: string | null
  summary: string | null
  author: string | null
  createdAt: string
}
export interface ArtifactComment {
  id: string
  artifactId: string
  version: number
  body: string
  deliveredTo: 'thread' | 'chat' | null
  threadId: string | null
  error: string | null
  createdAt: string
  resolvedAt: string | null
  resolution: string | null
  parentId: string | null
  author: 'user' | 'harness'
  draft: boolean
}
/** Trimmed by the Mac: without commands, URLs and environment variables. */
export interface ConnectorSummary {
  id: string
  name: string
  /** Several accounts per service ("gmail · Privat"); missing without an account name and on older Macs. */
  account?: string
  service?: string
  enabled: boolean
  status: 'unknown' | 'ok' | 'error'
  statusDetail: string | null
  toolCount: number
}
export interface SkillView {
  name: string
  description: string
  source: string
  enabled: boolean
  missing: boolean
}
export interface PluginView {
  id: string
  name: string
  marketplace: string
  version: string | null
  description: string
  enabled: boolean
  missing: boolean
  warning?: string
}
export interface RoutingRule {
  id: string
  projectId: string | null
  taskKind: string
  harness: HarnessId
  model: string | null
  effort: string | null
  enabled: boolean
  appliedCount: number
  label: string | null
}
export interface HarnessQuota {
  harness: HarnessId
  status: 'ok' | 'limited' | 'unknown'
  limitedUntil: string | null
  windows: { label: string; usedPercent: number | null; resetsAt: string | null }[]
  plan: string | null
  week: { runs: number; costUsd: number | null; inputTokens: number | null; outputTokens: number | null }
}
export type PermissionLevel = 'free' | 'workspace' | 'ask'
export type SensitiveId = 'outsideWrite' | 'sudo' | 'publish' | 'credentials' | 'system' | 'remote'
/** Trimmed by the Mac: without shared folders and tool lists. */
export interface PermissionsSummary {
  level: PermissionLevel
  sensitive: Record<SensitiveId, boolean>
  updatedAt: string | null
}
export interface AttachmentImport {
  source: string
  /** Path of the copy on the Mac, if it worked. */
  path?: string
  name: string
  size?: number
  error?: string
}

// Simulator (iPhone, Android) of the computer in a thread (src/main/simulator/remote.ts). Macs with an older Alraune refuse these channels.
export type SimOrientation = 'portrait' | 'landscape-left' | 'landscape-right' | 'portrait-upside-down'
export type SimPlatform = 'ios' | 'android'
export interface SimRemoteDevice {
  udid: string
  name: string
  runtime: string
  running: boolean
  /** Why it cannot be opened from the iPhone; null = it can */
  blocked: 'in-use' | 'elsewhere' | null
  /** Not sent by an older Alraune, which only knows iPhones */
  platform: SimPlatform
}
export interface SimRemoteSession {
  udid: string
  platform: SimPlatform
  name: string
  runtime: string
  /** Device points in portrait axes, whatever the orientation */
  screen: { width: number; height: number }
  orientation: SimOrientation
  frame: { width: number; height: number; screen: { x: number; y: number; width: number; height: number }; cornerRadius: number } | null
  /** Changes whenever a device is attached */
  openedAt: string
  /** What the agent is doing on the device right now */
  agentStep: string | null
  inputBlocked: boolean
}
export interface SimRemoteState {
  available: boolean
  /** What is missing for the iPhone simulator; null also if Android can be used */
  missing: 'xcode' | 'runtime' | 'helper' | null
  session: SimRemoteSession | null
  /** Name of the device that is starting */
  opening: string | null
  error: string | null
  devices: SimRemoteDevice[]
}
type Edge = 'left' | 'top' | 'right' | 'bottom'
export type SimInput =
  | { type: 'down' | 'move' | 'up'; x: number; y: number; edge?: Edge }
  | { type: 'down2' | 'move2' | 'up2'; x1: number; y1: number; x2: number; y2: number }
  | { type: 'key'; code: 'Enter' | 'Backspace' }
  | { type: 'button'; name: 'home' | 'back' | 'app-switcher' }

export interface ThreadDeletePreview {
  running: boolean
  /** Changed files that are not in the project yet; null = could not be determined */
  unappliedFiles: number | null
}

// Runa (src/shared/api/runa.ts)
export const RUNA_ROLES = ['review', 'product', 'design', 'customer'] as const
export type RunaRole = (typeof RUNA_ROLES)[number]
export const RUNA_TONES = ['gentle', 'clear', 'strict'] as const
export type RunaTone = (typeof RUNA_TONES)[number]
/** watch: only reports. nudge: hands work back to the coordinator. lead: also asks for the next step on her own. */
export const RUNA_RIGHTS = ['watch', 'nudge', 'lead'] as const
export type RunaRights = (typeof RUNA_RIGHTS)[number]
export const RUNA_INTERVALS = [15, 30, 60] as const
export interface RunaMandate {
  projectId: string
  role: RunaRole
  persona: string
  tone: RunaTone
  goal: string
  /** It is only done when all of these are proven. */
  done: string[]
  /** For each entry of `done`: proven at her last look. Empty = not judged yet. */
  met: boolean[]
  rights: RunaRights
  maxRounds: number
  round: number
  status: 'active' | 'waiting' | 'paused' | 'reached'
  note: string
  lastLookAt: string | null
  createdAt: string
  updatedAt: string
}
export type RunaMandateInput = Pick<RunaMandate, 'projectId' | 'role' | 'persona' | 'tone' | 'goal' | 'done' | 'maxRounds'>
export type RunaLogKind = 'idle' | 'fine' | 'back' | 'ask' | 'reached' | 'next' | 'answer' | 'question' | 'limit' | 'error'
export interface RunaLogEntry {
  id: string
  /** null = conversation across all projects */
  projectId: string | null
  kind: RunaLogKind
  text: string
  createdAt: string
}
export interface RunaSettings {
  intervalMinutes: number
  fromHour: number
  toHour: number
  maxRunsPerDay: number
  rights: RunaRights
  harness: HarnessId | null
  /** For the fixed harness; both missing on older Macs. */
  model?: string | null
  effort?: string | null
}
export interface RunaOverview {
  settings: RunaSettings
  mandates: RunaMandate[]
  /** Newest first, last 7 days. */
  log: RunaLogEntry[]
  /** Projects she is looking at right now ('*' = conversation across all projects). */
  busy: string[]
  nextLookAt: string | null
  runsToday: number
}
export interface RunaBrief {
  /** null = the project has no goal yet */
  goal: string | null
  milestones: { done: number; total: number }
  decided: string | null
  mandate: RunaMandate | null
  heads: { builds: HarnessId; checks: HarnessId }
}
export interface RunaObjection {
  text: string
  evidence: string
  withdrawn?: boolean
}
/** meta.runa on a message in the project chat. */
export interface RunaMessageMeta {
  verdict: 'fine' | 'back' | 'ask' | 'reached'
  headline: string
  text: string
  objections: RunaObjection[]
  /** What the coordinator should do (empty = nothing). */
  toCoordinator: string
  handedOver: boolean
  /** Suggested goal, if the project has none yet. */
  goalProposal: string
  goalSaved?: boolean
  role: RunaRole | null
  harness: HarnessId
  /** Called by the user (true) or on her own. */
  called: boolean
}

/** Like src/shared/attachments.ts on the desktop: attachments travel as a path list at the end of the message. */
export const ATTACHMENTS_HEADER = 'Anhänge (lokale Pfade):'
/** Raw size of an upload chunk (128 KiB); as Base64 in a JSON envelope it stays below the Mac's body limit. */
export const ATTACHMENT_CHUNK_BYTES = 128 * 1024

/** All channels the app may call, with arguments and result. The Mac rejects everything else. */
export interface RemoteApi {
  'remote.status': () => RemoteStatus
  'projects.list': () => Project[]
  /** Order, symbols and versions of the own images. Older Macs do not know these two (403), then 'projects.icons' still helps. */
  'sidebar.view': () => SidebarView
  /** Own images as small PNG data URLs, only for projects that have one. */
  'sidebar.images': (projectIds: string[]) => Record<string, string>
  /** All own images in full size: only for Macs without 'sidebar.view'. */
  'projects.icons': () => Record<string, string>
  /** Folders on the Mac for a new project; null = where most projects lie. Older Macs do not know these three (403). */
  'projects.folders': (path: string | null) => FolderListing
  /** Create a folder in `parent`; returns its path. */
  'projects.makeFolder': (parent: string, name: string) => string
  /** Turn an existing folder into a project. */
  'projects.addFolder': (input: { path: string; name: string }) => Project
  /** Built-in project 'Ohne Projekt' for chats without a project (creates it on the first call). */
  'inbox.ensure': () => Project
  'chat.list': (projectId: string) => Message[]
  'chat.send': (projectId: string, text: string) => void
  'chat.stop': (projectId: string) => void
  'threads.list': (projectId: string) => Thread[]
  'threads.get': (threadId: string) => ThreadDetail
  'threads.start': (input: StartThreadInput) => Thread
  /** With a harness the thread switches to it for this message ('rule': also remembered for this kind of task). Only if harnessSwitch. */
  'threads.send': (threadId: string, text: string, opts?: { harness: HarnessId; switchMode: 'once' | 'rule' }) => void
  'threads.stop': (threadId: string) => void
  /** Continue a stopped or failed thread where it was. */
  'threads.resume': (threadId: string) => void
  /** null = nothing was interrupted. Older Macs do not know these three (403). */
  'threads.interruptedNotice': () => InterruptedNotice | null
  'threads.resumeInterrupted': (threadIds?: string[]) => { resumed: number; failed: { threadId: string; message: string }[] }
  'threads.dismissInterrupted': (threadIds?: string[]) => void
  'threads.markRead': (threadId: string) => void
  /** What deleting would stop or lose; error = why it cannot be deleted. Older Macs do not know these two (403). */
  'threads.deletePreview': (threadId: string) => ThreadDeletePreview
  /** Refuses if more would be lost than was confirmed. */
  'threads.delete': (threadId: string, confirmed: { stop: boolean; discardChanges: boolean }) => { trashedFolder: string | null }
  /** Toggle your own reaction (emoji) on a message; returns the message with meta.reactions. */
  'messages.react': (messageId: string, emoji: string) => Message
  /** Delete your own message (not while it is still being written). */
  'messages.delete': (messageId: string) => void
  /** Change the text of your own message. */
  'messages.edit': (messageId: string, text: string) => Message
  'decisions.list': (projectId: string) => Decision[]
  'decisions.answer': (decisionId: string, answer: string) => void
  'harness.list': () => HarnessInfo[]
  'artifacts.list': (projectId: string) => Artifact[]
  'devices.list': () => Device[]
  'devices.refresh': () => Device[]
  'handoff.start': (projectId: string, deviceId: string) => void
  /** Change a thread's model and effort (applies from the next message on); for another harness it is noted for the switch. */
  'threads.setModel': (threadId: string, model: string | null, effort: string | null, forHarness?: HarnessId) => Thread
  /** Account per harness that supports several. */
  'accounts.thread': (threadId: string) => Partial<Record<HarnessId, ThreadAccount>>
  /** Older Macs do not know this one (403). */
  'accounts.setThread': (threadId: string, harness: HarnessId, accountId: string) => void
  /** Accounts fixed in the project settings. */
  'accounts.project': (projectId: string) => Partial<Record<HarnessId, string>>
  /** Same project-wide choice as the desktop settings; only if projectAccounts. */
  'accounts.setProject': (projectId: string, harness: HarnessId, accountId: string | null) => void
  /** Harness, model and effort of a project's coordinator; inherited = the default from the Mac's settings. */
  'coordinator.effective': (projectId: string) => CoordinatorChoice & { inherited: boolean }
  /** The chat stays, the new harness gets its history. */
  'coordinator.set': (projectId: string, choice: CoordinatorChoice) => Project
  /** Projects a thread can move to (blocked: reason why not). */
  'threads.moveTargets': (threadId: string) => ThreadMoveTarget[]
  'threads.move': (threadId: string, targetProjectId: string) => ThreadMoveResult
  'hub.artifacts.versions': (artifactId: string) => ArtifactVersion[]
  'hub.artifacts.comments': (artifactId: string) => ArtifactComment[]
  /** Comment without a pin; goes straight to the artifact's thread or to the coordinator ("Request changes"). */
  'hub.artifacts.comment': (artifactId: string, body: string) => ArtifactComment
  /** Thumbnail as a data URL; null = none. */
  'hub.artifacts.thumbnail': (artifactId: string, version?: number) => string | null
  /** What can be shared of an artifact: files (labels in the Mac's language) and whether there is a read link. */
  'remote.artifact.options': (artifactId: string) => ArtifactShareOptions
  /** Read link to the current version; an own one that already shows it is reused. */
  'remote.artifact.link': (artifactId: string) => { url: string; expiresAt: string | null }
  /** Preview of a file in the chat (images, first frame of videos) as a data URL; null = none. */
  'files.thumbnail': (path: string, size?: number) => string | null
  'hub.connectors.list': () => ConnectorSummary[]
  'hub.connectors.setEnabled': (id: string, enabled: boolean) => ConnectorSummary
  'hub.skills.list': () => SkillView[]
  'hub.skills.setEnabled': (name: string, enabled: boolean) => SkillView
  'hub.plugins.list': () => PluginView[]
  'hub.plugins.setEnabled': (id: string, enabled: boolean) => PluginView
  'routing.rules': (projectId?: string | null) => RoutingRule[]
  'quota.list': () => HarnessQuota[]
  /** Read only: permissions are changed on the Mac. */
  'permissions.global.get': () => PermissionsSummary
  // Runa, the second opinion above all projects of a Mac. Older Macs do not know these channels (403).
  'runa.overview': () => RunaOverview
  'runa.brief': (projectId: string) => RunaBrief
  /** Call her into the project chat. Without text she says what she thinks of the current state. */
  'runa.ask': (projectId: string, text?: string) => void
  /** Conversation across all projects; question and answer appear in the diary (runa.updated). */
  'runa.tell': (text: string) => void
  /** Give Runa's message to the coordinator. */
  'runa.handOver': (messageId: string) => void
  /** Save her suggestion as the project's goal. */
  'runa.acceptGoal': (messageId: string) => void
  'runa.mandate.save': (input: RunaMandateInput) => RunaMandate
  /** Go on (rounds start again) or pause. */
  'runa.mandate.setActive': (projectId: string, active: boolean) => RunaMandate
  'runa.mandate.end': (projectId: string) => void
  'runa.stop': (projectId: string) => void
  'runa.settings.save': (patch: Partial<RunaSettings>) => RunaSettings
  /** Upload an attachment: start (file name), chunks as Base64 (raw at most ATTACHMENT_CHUNK_BYTES), finish returns the path on the Mac. */
  'attachments.dataStart': (name: string, projectId?: string | null) => { id: string } | { error: string }
  'attachments.dataAppend': (id: string, chunkBase64: string) => boolean
  'attachments.dataFinish': (id: string) => AttachmentImport
  /** Release an aborted upload on the Mac right away. */
  'attachments.dataAbort': (id: string) => void
  'remote.sim.state': (threadId: string) => SimRemoteState
  /** Device frame as data URL; null = draw a plain one */
  'remote.sim.frame': (threadId: string) => string | null
  /** Returns at once; the result arrives with sim.updated in remote.sim.state. */
  'remote.sim.open': (threadId: string, udid: string) => void
  'remote.sim.close': (threadId: string) => void
  /** One-time address of the live picture (path below the Mac's address), valid for 30 s. */
  'remote.sim.ticket': (threadId: string) => { path: string }
  /** Every few seconds while the picture is open; false = it has ended. Without it the Mac stops after 25 s. */
  'remote.sim.alive': (threadId: string) => boolean
  /** Only while the picture is open. A held finger is repeated as move, otherwise the Mac lifts it after 2 s. */
  'remote.sim.input': (threadId: string, inputs: SimInput[]) => void
  'remote.sim.text': (threadId: string, text: string) => void
  'remote.sim.rotate': (threadId: string, orientation: SimOrientation) => void
  /** Restarts the home screen of the device so that input works again */
  'remote.sim.repair': (threadId: string) => void
  /** JPEG as Base64 */
  'remote.sim.photo': (threadId: string) => { name: string; data: string }
}
export type RemoteChannel = keyof RemoteApi

/** Live hints (subset of UiEvent on the desktop). After an event, reload the affected data. */
export type RemoteEvent =
  | { type: 'projects.changed' }
  | { type: 'project.updated'; projectId: string }
  | { type: 'chat.changed'; projectId: string }
  | { type: 'message.created'; projectId: string; threadId: string | null; message: Message }
  /** text is an increment (append it to the existing text); several tokens can be combined. */
  | { type: 'message.delta'; projectId: string; threadId: string | null; messageId: string; text: string }
  | { type: 'thread.updated'; projectId: string; threadId: string }
  | { type: 'checklist.updated'; projectId: string; threadId: string }
  | { type: 'decision.updated'; projectId: string; threadId: string | null; decisionId: string }
  | { type: 'harness.updated' }
  | { type: 'devices.updated' }
  | { type: 'coordinator.busy'; projectId: string; busy: boolean }
  /** null = not about one project */
  | { type: 'runa.updated'; projectId: string | null }
  /** Order, symbols or opened artifacts of the Mac's sidebar, or its pinned artifacts */
  | { type: 'sidebar.updated' }
  | { type: 'library.updated' }
  | { type: 'handoff.progress'; projectId: string; phase: string; percent: number; detail?: string }
  /** devices: the list of devices has changed, also for other threads */
  | { type: 'sim.updated'; projectId: string; threadId: string; devices?: boolean }

export interface EventsResponse {
  /** Start ID of the remote control on the Mac; send it along as boot with the next poll. */
  bootId: string
  seq: number
  events: RemoteEvent[]
  /** true: buffer overflowed or Mac restarted – reload everything. */
  reset: boolean
}
