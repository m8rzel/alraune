// Gemeinsame Domänentypen für Hauptprozess und Oberfläche.
// Zeitstempel sind immer ISO-Strings (UTC), IDs sind kurze Zufalls-Strings.

import type { SyncProgress } from './api/sync'

export const HARNESS_IDS = ['claude-code', 'codex', 'gemini', 'opencode', 'grok'] as const

/** Eingebautes Projekt für Chats ohne Projekt: nie in Projektlisten, jeder Thread arbeitet in einem eigenen Scratch-Ordner. */
export const INBOX_PROJECT_ID = 'prj_inbox'
export const INBOX_NAME = 'Ohne Projekt'
/** Farbe des versteckten Projekts „Ohne Projekt“. */
export const INBOX_COLOR = '#8B8B93'
export type HarnessId = (typeof HARNESS_IDS)[number]

export const HARNESS_LABELS: Record<HarnessId, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  grok: 'Grok Build'
}

/** Aufgabenarten, nach denen das Routing entscheidet. Frei erweiterbar, das sind die Standards. */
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

export interface Project {
  id: string
  name: string
  /** Absoluter Pfad zum Arbeitsordner (meist ein Git-Repo). */
  path: string
  color: string
  /** Projekt-Anweisungen (frei, Markdown). */
  instructions: string
  coordinatorSessionId: string | null
  coordinatorModel: string | null
  /** Harness des Koordinators; null = globaler Standard (Einstellung „coordinator.default“). */
  coordinatorHarness: HarnessId | null
  coordinatorEffort: string | null
  /** Gesetzt, wenn das Projekt auf ein anderes Gerät umgezogen ist: Gerätename. */
  lockedByDevice: string | null
  lockedAt: string | null
  pinned: boolean
  archived: boolean
  /** Arbeitsort: 'local' heute, später 'ssh:<host>' oder 'cloud:<env>'. */
  location: string
  createdAt: string
  updatedAt: string
}

export type ThreadStatus =
  | 'queued' // angelegt, noch nicht gestartet
  | 'running' // Harness arbeitet
  | 'needs_you' // wartet auf Entscheidung/Antwort
  | 'review' // fertig, Review bereit
  | 'reminder' // Erinnerung gesetzt
  | 'done' // gelöst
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
  /** Arbeitsordner des Threads (eigener Git-Worktree, oder Projektordner, wenn kein Git). */
  worktreePath: string | null
  branch: string | null
  /** Sitzungs-ID der Harness (z. B. Claude-Code-session_id) für --resume. */
  sessionId: string | null
  /** Aktueller Schritt für die Übersicht. */
  stepText: string | null
  reminderAt: string | null
  unread: boolean
  /** Nur Chats ohne Projekt: auf dieses Gerät umgezogen (dort weiterarbeiten oder zurückholen). */
  lockedByDevice: string | null
  lockedAt: string | null
  createdAt: string
  updatedAt: string
}

export type MessageRole = 'user' | 'coordinator' | 'thread' | 'system'

/**
 * kind steuert die Darstellung:
 * - text: normale Nachricht (Markdown)
 * - tool_use / tool_result: Werkzeug-Aktivität einer Harness
 * - thread_card: Verweis auf einen Thread im Projekt-Chat (meta.threadId)
 * - routing_card: "Routing gemerkt" (meta.ruleId) oder Vorschlag (meta.suggestionId)
 * - decision_card: Entscheidung (meta.decisionId)
 * - artifact: Artefakt-Kachel (meta.artifactId)
 * - status: kurze Statuszeile (z. B. "Codex gewählt, weil …")
 * - error
 * - activity: Aktivitätskarte eines Werkzeugs mit eigenem Aussehen (meta.activity: 'browser' | 'app' …),
 *   dargestellt von components/ActivityCard.tsx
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
  /** Ergebnis-Dateien eines Laufs oder von der Harness angehängt (meta: ResultFilesMeta) */
  | 'result_files'

/** Reaktion unter einer Nachricht (messages.meta.reactions). by: der Nutzer selbst oder eine Harness/der Koordinator (name). */
export interface MessageReaction {
  emoji: string
  by: 'user' | 'agent'
  /** Bei by 'agent': wer reagiert hat (z. B. „Claude Code“, „Koordinator“). */
  name?: string
  /** 👍/👎 des Nutzers wurde schon als Hinweis an den nächsten Zug weitergegeben. */
  noted?: boolean
}

export interface Message {
  id: string
  projectId: string
  /** null = Projekt-Chat mit dem Koordinator. */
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
  question: string
  options: DecisionOption[]
  /** Freitext der Empfehlung, optional. */
  recommendation: string | null
  status: 'open' | 'answered' | 'cancelled'
  /** Gewählte Option-ID oder Freitext. */
  answer: string | null
  meta: Record<string, unknown>
  createdAt: string
  answeredAt: string | null
}

export type MemoryDocKind = 'memory' | 'goal' | 'instructions' | 'routing'
export interface MemoryDoc {
  id: string
  /** null = konto-weit (global). */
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
  /** Stichwörter, von denen mindestens eines im Auftrag vorkommen muss (klein geschrieben). */
  keywords?: string[]
  repo?: string
  folder?: string
  device?: string
  language?: string
}
export interface RoutingRule {
  id: string
  /** null = gilt für alle Projekte. */
  projectId: string | null
  taskKind: string
  match: RoutingMatch
  harness: HarnessId
  model: string | null
  effort: string | null
  /** Ausweich-Reihenfolge nach der ersten Harness. */
  fallback: HarnessId[]
  source: RuleSource
  /** 0..1, nur für erkannte Regeln relevant; Regeln von dir haben 1. */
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
  /** Vorgeschlagene Regel (ohne IDs/Zähler). */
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
  /** Menschenlesbar: "Codex gewählt, weil Regel 'Daten auf dem MacBook' (von dir, 14× angewendet)". */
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
  /** Angemeldet nach bestem Wissen (z. B. Login-Datei vorhanden). null = unbekannt. */
  loggedIn: boolean | null
  /** Abo-/Zugangs-Bezeichnung, z. B. "Claude Max". */
  plan: string | null
  status: 'connected' | 'not_installed' | 'not_logged_in' | 'error'
  detail: string | null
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
  /** Läuft Leitstand dort (Port erreichbar)? */
  leitstandRunning: boolean
  lastSeen: string | null
}

export interface Artifact {
  id: string
  projectId: string
  threadId: string | null
  title: string
  kind: 'html' | 'markdown' | 'image' | 'file' | 'link'
  /** Pfad relativ zum Artefakt-Ordner oder URL bei kind=link. */
  path: string
  version: number
  createdAt: string
}

/** Persistiertes Protokoll-Event (Tabelle events). */
export interface AppEventRecord {
  id: string
  projectId: string | null
  threadId: string | null
  type: string
  payload: Record<string, unknown>
  createdAt: string
}

/**
 * Live-Events an die Oberfläche (über den Kanal 'leitstand:event').
 * Die Oberfläche lädt nach einem Event die betroffenen Daten neu, die Payload ist nur ein Hinweis.
 */
export type UiEvent =
  | { type: 'project.updated'; projectId: string }
  /** Projekt-Chat ohne message.created geändert (Abgleich hat Nachrichten eingespielt, Anhänge geholt) */
  | { type: 'chat.changed'; projectId: string }
  | { type: 'projects.changed' }
  /** Stand der App-Updates geändert (update.state neu lesen) */
  | { type: 'update.changed' }
  | { type: 'message.created'; projectId: string; threadId: string | null; message: Message }
  /** Eigene Nachricht gelöscht (vorläufige Listen entfernen sie; neu geladen wird über thread.updated bzw. chat.changed) */
  | { type: 'message.deleted'; projectId: string; threadId: string | null; messageId: string }
  | { type: 'message.delta'; projectId: string; threadId: string | null; messageId: string; text: string }
  | { type: 'thread.updated'; projectId: string; threadId: string }
  /** Inkognito-Chat geändert (nur an die Fenster dieses Macs, nie an Fernsteuerung oder Abgleich) */
  | { type: 'incognito.updated'; chat: import('./api/incognito').IncognitoChat }
  | { type: 'checklist.updated'; projectId: string; threadId: string }
  /** Geplante Aufgaben geändert (angelegt, gelaufen, gelöscht), auch aus einem Thread oder vom Koordinator. */
  | { type: 'schedules.updated'; projectId: string }
  | { type: 'decision.updated'; projectId: string; threadId: string | null; decisionId: string }
  | { type: 'memory.updated'; projectId: string | null; docId: string }
  | { type: 'routing.updated'; projectId: string | null }
  | { type: 'harness.updated' }
  /** ⌘W aus dem App-Menü: aktiven Inhalts-Tab schließen (sonst das Fenster). */
  | { type: 'app.closeTab' }
  | { type: 'app.about' }
  /** „Einstellungen…“ (⌘,) aus dem App-Menü: Einstellungsdialog öffnen */
  | { type: 'app.settings' }
  /** Fenster im Vollbild (Titelleiste ohne Ampel rückt nach links) – nur an das betroffene Fenster */
  | { type: 'window.fullscreen'; on: boolean }
  /** Wischgeste bzw. Maustasten Zurück/Vor – nur an das betroffene Fenster */
  | { type: 'nav.step'; dir: -1 | 1 }
  | { type: 'devices.updated' }
  /** Simulator of a thread opened, closed or changed (src/main/simulator) */
  /** devices: a device was opened, released or shut down (otherwise only the state of the open one changed) */
  | { type: 'sim.updated'; projectId: string; threadId: string; devices?: boolean }
  /** Datei wird von einem SSH-Ziel geholt (Bytes bisher / gesamt) */
  | { type: 'files.progress'; path: string; received: number; total: number }
  /** Speicherort, Anmeldung oder Sync-Stand geändert (src/main/sync/) */
  | { type: 'sync.updated' }
  /** Fortschritt oder Zustand einer Anhang-Übertragung geändert (gedrosselt, src/main/sync/files.ts) */
  | { type: 'sync.transfers' }
  /** Abgleich vieler Einträge: sichtbare Läufe (gedrosselt, höchstens vier je Sekunde; leer: fertig) */
  | { type: 'sync.progress'; items: SyncProgress[] }
  /** Teilen, Links, Abo oder Organisation geändert (src/main/sync/) */
  | { type: 'share.updated' }
  /** Über das App-Schema (alraune://link/…) kam eine Link-Adresse; abholen mit share.takeIncomingLink */
  | { type: 'link.incoming' }
  | { type: 'handoff.progress'; projectId: string; phase: string; percent: number; detail?: string; role?: 'send' | 'receive' }
  | { type: 'coordinator.busy'; projectId: string; busy: boolean }
  /** Speicher einer Live-Seite geändert (runtime/datastore.ts, auch durch den Abgleich) */
  | { type: 'artifact.store'; artifactId: string }
  /** Nachricht an genau eine offene Live-Seite (Raum, Zwischenstand einer Antwort); die Oberfläche reicht sie weiter */
  | { type: 'artifact.push'; instance: string; push: import('./api/runtime').RuntimePush }
  /** Angepinntes oder Ordner der Bibliothek geändert (hub/library-prefs.ts). */
  | { type: 'library.updated' }
  /** Marktplätze geändert oder im Hintergrund auf Änderungen geprüft (hub/plugins.ts). */
  | { type: 'marketplaces.updated' }
  | { type: 'dictation.event'; sessionId: string; event: import('./api/dictation').DictationEvent }
