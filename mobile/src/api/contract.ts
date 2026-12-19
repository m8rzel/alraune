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

export type HarnessId = 'claude-code' | 'codex' | 'gemini' | 'opencode' | 'grok'

export type ThreadStatus = 'queued' | 'running' | 'needs_you' | 'review' | 'reminder' | 'done' | 'failed' | 'stopped'

export const THREAD_STATUS_LABELS: Record<ThreadStatus, string> = {
  queued: 'Wartet auf Start',
  running: 'In Bearbeitung',
  needs_you: 'Braucht dich',
  review: 'Review bereit',
  reminder: 'Erinnerung gesetzt',
  done: 'Gelöst',
  failed: 'Fehlgeschlagen',
  stopped: 'Gestoppt'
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

/** Alle Kanäle, die die App aufrufen darf, mit Argumenten und Ergebnis. Alles andere lehnt der Mac ab. */
export interface RemoteApi {
  'remote.status': () => RemoteStatus
  'projects.list': () => Project[]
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

export interface EventsResponse {
  /** Start-Kennung der Fernsteuerung auf dem Mac; beim nächsten Poll als boot mitschicken. */
  bootId: string
  seq: number
  events: RemoteEvent[]
  /** true: Puffer übergelaufen oder Mac neu gestartet – alles neu laden. */
  reset: boolean
}
