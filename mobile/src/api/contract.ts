// Schnittstelle zwischen der iPhone-App und Alraune auf einem Mac (Fernsteuerung).
// Gegenstück im Desktop: src/main/handoff/remote.ts. Die Typen spiegeln src/shared/types.ts (nur die Felder,
// die die App braucht) – bei Änderungen dort hier nachziehen.
//
// Transport 1 (zuerst): direkt im Tailnet an den Peer-Server des Macs, http://<tailscale-ip|magicdns>:<port>
//   Header Pflicht: x-leitstand: 1 (ohne Origin). Der Mac prüft per `tailscale whois`, ob das iPhone
//   zum selben Tailscale-Konto gehört.
//   GET  /leitstand/hello                    → Hello (gibt es schon für den Gerätewechsel)
//   POST /leitstand/remote/call              { channel, args } → { result } | { error }
//   GET  /leitstand/remote/events?after=<seq>&boot=<bootId>&wait=<s>  → EventsResponse (Long-Poll, wait ≤ 25)
//   Fehler kommen als HTTP-Status ≠ 200 mit { error } (deutsch): 403 nicht erlaubt/anderes Konto,
//   400 ungültig oder vom Mac abgelehnt (z. B. Projekt läuft auf anderem Gerät), 503 Kanal noch nicht bereit.
//   Ein frisch verbundenes iPhone kann bis zu 60 s lang 403 sehen (Tailscale-whois wird zwischengespeichert).
// Gegenstück im Desktop mit der Kanal-Liste zur Laufzeit: src/main/handoff/remote.ts (REMOTE_CHANNELS).
// Transport 2 (Rückfall): Sync-Server – noch nicht gebaut, siehe mobile/README.md.

export const DEFAULT_PEER_PORT = 47821

/** Kennung des eingebauten Projekts für Chats ohne Projekt (wie INBOX_PROJECT_ID im Desktop). */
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
  question: string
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

export interface StartThreadInput {
  projectId: string
  title: string
  prompt: string
  harness?: HarnessId
  model?: string
  effort?: string
}

/** Zustand des Macs für die Geräte-Ansicht (neu, nur für die App). */
export interface RemoteStatus {
  deviceName: string
  appVersion: string
  platform: string
  cpuPercent: number | null
  memUsedGb: number
  memTotalGb: number
  runningThreads: number
  /** Laufende und wartende Threads aller Projekte auf diesem Mac. */
  activeThreads: Thread[]
}

export interface ThreadMoveTarget {
  projectId: string
  name: string
  color: string
  /** Grund, warum der Umzug nicht geht; null = geht. */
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
/** Vom Mac beschnitten: ohne Befehle, URLs und Umgebungsvariablen. */
export interface ConnectorSummary {
  id: string
  name: string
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
/** Vom Mac beschnitten: ohne freigegebene Ordner und Werkzeuglisten. */
export interface PermissionsSummary {
  level: PermissionLevel
  sensitive: Record<SensitiveId, boolean>
  updatedAt: string | null
}
export interface AttachmentImport {
  source: string
  /** Pfad der Kopie am Mac, wenn es geklappt hat. */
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

/** Wie src/shared/attachments.ts im Desktop: Anhänge reisen als Pfadliste am Ende der Nachricht. */
export const ATTACHMENTS_HEADER = 'Anhänge (lokale Pfade):'
/** Rohgröße eines Upload-Stücks (128 KiB); als Base64 mit JSON-Hülle bleibt es unter der Rumpf-Grenze des Macs. */
export const ATTACHMENT_CHUNK_BYTES = 128 * 1024

/** Alle Kanäle, die die App aufrufen darf, mit Argumenten und Ergebnis. Alles andere lehnt der Mac ab. */
export interface RemoteApi {
  'remote.status': () => RemoteStatus
  'projects.list': () => Project[]
  /** Eingebautes Projekt „Ohne Projekt“ für Chats ohne Projekt (legt es beim ersten Aufruf an). */
  'inbox.ensure': () => Project
  'chat.list': (projectId: string) => Message[]
  'chat.send': (projectId: string, text: string) => void
  'chat.stop': (projectId: string) => void
  'threads.list': (projectId: string) => Thread[]
  'threads.get': (threadId: string) => ThreadDetail
  'threads.start': (input: StartThreadInput) => Thread
  'threads.send': (threadId: string, text: string) => void
  'threads.stop': (threadId: string) => void
  'threads.markRead': (threadId: string) => void
  'decisions.list': (projectId: string) => Decision[]
  'decisions.answer': (decisionId: string, answer: string) => void
  'harness.list': () => HarnessInfo[]
  'artifacts.list': (projectId: string) => Artifact[]
  'devices.list': () => Device[]
  'devices.refresh': () => Device[]
  'handoff.start': (projectId: string, deviceId: string) => void
  /** Modell und Aufwand eines Threads ändern (gilt ab der nächsten Nachricht). */
  'threads.setModel': (threadId: string, model: string | null, effort: string | null) => Thread
  /** Projekte, in die ein Thread umziehen kann (blocked: Grund, warum nicht). */
  'threads.moveTargets': (threadId: string) => ThreadMoveTarget[]
  'threads.move': (threadId: string, targetProjectId: string) => ThreadMoveResult
  'hub.artifacts.versions': (artifactId: string) => ArtifactVersion[]
  'hub.artifacts.comments': (artifactId: string) => ArtifactComment[]
  /** Kommentar ohne Pin; geht sofort an den Thread des Artefakts bzw. den Koordinator („Ändern lassen“). */
  'hub.artifacts.comment': (artifactId: string, body: string) => ArtifactComment
  /** Miniatur als data-URL; null = keine. */
  'hub.artifacts.thumbnail': (artifactId: string, version?: number) => string | null
  'hub.connectors.list': () => ConnectorSummary[]
  'hub.connectors.setEnabled': (id: string, enabled: boolean) => ConnectorSummary
  'hub.skills.list': () => SkillView[]
  'hub.skills.setEnabled': (name: string, enabled: boolean) => SkillView
  'hub.plugins.list': () => PluginView[]
  'hub.plugins.setEnabled': (id: string, enabled: boolean) => PluginView
  'routing.rules': (projectId?: string | null) => RoutingRule[]
  'quota.list': () => HarnessQuota[]
  /** Nur lesen: Berechtigungen ändert man am Mac. */
  'permissions.global.get': () => PermissionsSummary
  /** Anhang hochladen: Start (Dateiname), Stücke als Base64 (roh höchstens ATTACHMENT_CHUNK_BYTES), Abschluss liefert den Pfad am Mac. */
  'attachments.dataStart': (name: string, projectId?: string | null) => { id: string } | { error: string }
  'attachments.dataAppend': (id: string, chunkBase64: string) => boolean
  'attachments.dataFinish': (id: string) => AttachmentImport
  /** Abgebrochenen Upload am Mac sofort freigeben. */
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

/** Live-Hinweise (Teilmenge von UiEvent im Desktop). Nach einem Event die betroffenen Daten neu laden. */
export type RemoteEvent =
  | { type: 'projects.changed' }
  | { type: 'project.updated'; projectId: string }
  | { type: 'chat.changed'; projectId: string }
  | { type: 'message.created'; projectId: string; threadId: string | null; message: Message }
  /** text ist ein Zuwachs (an den bisherigen Text anhängen); mehrere Token können zusammengefasst sein. */
  | { type: 'message.delta'; projectId: string; threadId: string | null; messageId: string; text: string }
  | { type: 'thread.updated'; projectId: string; threadId: string }
  | { type: 'checklist.updated'; projectId: string; threadId: string }
  | { type: 'decision.updated'; projectId: string; threadId: string | null; decisionId: string }
  | { type: 'harness.updated' }
  | { type: 'devices.updated' }
  | { type: 'coordinator.busy'; projectId: string; busy: boolean }
  | { type: 'handoff.progress'; projectId: string; phase: string; percent: number; detail?: string }
  /** devices: the list of devices has changed, also for other threads */
  | { type: 'sim.updated'; projectId: string; threadId: string; devices?: boolean }

export interface EventsResponse {
  /** Start-Kennung der Fernsteuerung auf dem Mac; beim nächsten Poll als boot mitschicken. */
  bootId: string
  seq: number
  events: RemoteEvent[]
  /** true: Puffer übergelaufen oder Mac neu gestartet – alles neu laden. */
  reset: boolean
}
