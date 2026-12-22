// IPC-Vertrag zwischen Oberfläche und Hauptprozess.
// Jede Methode ist ein ipcMain.handle-Kanal mit genau diesem Namen.
// Die Oberfläche ruft: window.leitstand.invoke('threads.list', projectId)
import type {
  Artifact,
  ChecklistItem,
  Decision,
  Device,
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
import type { SimFrameEvent, SimulatorApi } from './api/simulator'
import type { CoordinatorChoice } from './api/coordinator'
import type { DictationApi } from './api/dictation'
import type { GithubApi } from './api/github'
import type { HubApi } from './api/hub'
import type { IncognitoApi } from './api/incognito'
import type { InterruptedApi } from './api/interrupted'
import type { FilesApi } from './api/files'
import type { HarnessLoginApi } from './api/harness-login'
import type { HarnessMcpApi } from './api/harness-mcp'
import type { LocationsApi } from './api/locations'
import type { Phase2Api } from './api/phase2'
import type { ProjectToolsApi } from './api/project-tools'
import type { ReviewApi } from './api/review'
import type { RuntimeApi } from './api/runtime'
import type { SearchApi } from './api/search'
import type { SyncApi } from './api/sync'
import type { ShareApi } from './api/share'
import type { UiApi } from './api/ui'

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
  /** Explizite Vorgabe; sonst entscheidet der Router. */
  harness?: HarnessId
  model?: string
  /** Aufwand (z. B. low, high); nur wenn die gewählte Harness ihn kennt, sonst gilt der Wert aus dem Routing. */
  effort?: string
  taskKind?: string
  /** Aus dem Eingabefeld der Startseite: dort im Plus-Menü abgewählte Connectors gelten für den neuen Thread. */
  fromDraft?: boolean
}

export interface SendToThreadOptions {
  /** Harness für diese Nachricht wechseln. */
  harness?: HarnessId
  /** Bei Harness-Wechsel: 'once' = nur diesmal, 'rule' = als Regel merken. */
  switchMode?: 'once' | 'rule'
}

export interface HandoffStatus {
  projectId: string
  phase: 'idle' | 'pausing' | 'packing' | 'transferring' | 'importing' | 'resuming' | 'done' | 'failed'
  percent: number
  targetDevice: string | null
  detail: string | null
}

/** Stand der App-Updates (src/main/updater.ts) */
export interface UpdateState {
  /** unsupported: ungepackt/Test; none: aktuell; ready: geladen, wartet auf Neustart */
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

export interface LeitstandApi extends Phase2Api, BrowserApi, SimulatorApi, LocationsApi, HubApi, HarnessLoginApi, HarnessMcpApi, UiApi, SearchApi, ReviewApi, ProjectToolsApi, InterruptedApi, DictationApi, GithubApi, FilesApi, SyncApi, ShareApi, RuntimeApi, IncognitoApi {
  'app.info': () => AppInfo
  'update.state': () => UpdateState
  'update.check': () => UpdateState
  'update.install': () => void

  'projects.list': () => Project[]
  'projects.get': (projectId: string) => Project | null
  /** Eingebautes Projekt für Chats ohne Projekt (wird beim ersten Aufruf angelegt). */
  'inbox.ensure': () => Project
  'projects.create': (input: { name: string; path: string; color?: string }) => Project
  'projects.update': (projectId: string, patch: Partial<Pick<Project, 'name' | 'color' | 'instructions' | 'pinned' | 'archived' | 'coordinatorModel'>>) => Project
  'projects.pickFolder': () => string | null

  /** Projekt-Chat (Nachrichten ohne threadId). */
  'chat.list': (projectId: string) => Message[]
  'chat.send': (projectId: string, text: string) => void
  'chat.stop': (projectId: string) => void
  /** Koordinator-Prozess für den nächsten Zug vorab starten (nur, wenn die Harness es kann). */
  'chat.prewarm': (projectId: string) => void
  /** Eigene Reaktion auf eine Nachricht an- oder ausschalten (Projekt-Chat, Thread, Chat ohne Projekt). */
  'messages.react': (messageId: string, emoji: string) => Message
  /** Eigene Nachricht löschen (nur role user, nicht auf einem anderen Gerät). */
  'messages.delete': (messageId: string) => void
  /** Sichtbaren Text einer eigenen Nachricht ändern (Aufträge und Anhänge bleiben); geht beim nächsten Zug als Hinweis mit. */
  'messages.edit': (messageId: string, text: string) => Message

  /** Koordinator: Harness, Modell, Aufwand. Jede installierte und angemeldete Harness ist wählbar. */
  'coordinator.effective': (projectId: string) => CoordinatorChoice & { inherited: boolean }
  /** harness null = dem globalen Standard folgen. Ein Wechsel behält den Chat und übergibt mit Kurzfassung. */
  'coordinator.set': (projectId: string, choice: { harness: HarnessId | null; model?: string | null; effort?: string | null }) => Project
  'coordinator.default': () => CoordinatorChoice
  'coordinator.setDefault': (choice: CoordinatorChoice) => CoordinatorChoice

  'threads.list': (projectId: string) => Thread[]
  'threads.get': (threadId: string) => ThreadDetail
  'threads.start': (input: StartThreadInput) => Thread
  'threads.send': (threadId: string, text: string, opts?: SendToThreadOptions) => void
  'threads.stop': (threadId: string) => void
  /** Harness-Prozess für die nächste Nachricht vorwärmen (Thread geöffnet, Eingabefeld fokussiert). Still, ohne Fehler. */
  'threads.prewarm': (threadId: string) => void
  /** Neuer Chat ohne Projekt mit fester Harness: CLI schon starten, während getippt wird. Still, ohne Fehler. */
  'threads.prewarmNew': (input: { projectId: string; harness: HarnessId; model?: string | null }) => void
  'threads.resume': (threadId: string) => void
  'threads.setStatus': (threadId: string, status: ThreadStatus) => void
  'threads.setReminder': (threadId: string, at: string | null) => void
  'threads.markRead': (threadId: string) => void
  /** Thread/Chat endgültig löschen (nicht bei laufenden, gesperrten oder Threads mit eigenem Worktree). trashedFolder: Chat-Ordner im Papierkorb. */
  'threads.delete': (threadId: string) => { trashedFolder: string | null }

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

  'harness.list': () => HarnessInfo[]
  'harness.refresh': () => HarnessInfo[]

  'artifacts.list': (projectId: string) => Artifact[]
  /** Liefert eine URL im eigenen Schema leitstand-artifact://… für die abgeschottete Vorschau. */
  'artifacts.url': (artifactId: string) => string

  /** Terminal je Thread (Shell im Arbeitsordner des Threads). Daten kommen über 'leitstand:pty'. */
  'pty.open': (threadId: string) => { ptyId: string; backlog: string }
  'pty.write': (ptyId: string, data: string) => void
  'pty.resize': (ptyId: string, cols: number, rows: number) => void
  'pty.close': (ptyId: string) => void

  'devices.list': () => Device[]
  'devices.refresh': () => Device[]
  /** Fernsteuerung durch die iPhone-App (src/main/handoff/remote.ts); Standard an. */
  'remote.enabled': () => boolean
  'remote.setEnabled': (on: boolean) => boolean
  /** opts.threadIds: Chats ohne Projekt, die umziehen (bei einem Projekt zusätzlich, „Alles mitnehmen“). */
  'handoff.start': (projectId: string, deviceId: string, opts?: { threadIds?: string[] }) => void
  'handoff.status': (projectId: string) => HandoffStatus
  'handoff.reclaim': (projectId: string) => void
  /** Chats ohne Projekt zurückholen, die auf ein anderes Gerät umgezogen sind. */
  'handoff.reclaimThreads': (threadIds: string[]) => void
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
  /** Betriebssystem (process.platform), synchron für Kürzel und Titelleiste; fehlt in Tests (dann macOS). */
  platform?: string
  invoke<K extends ApiChannel>(channel: K, ...args: ApiArgs<K>): Promise<ApiResult<K>>
  onEvent(cb: (e: UiEvent) => void): () => void
  onPty(cb: (e: PtyDataEvent) => void): () => void
  /** Live picture of a simulator, only for windows that called sim.watch */
  onSim(cb: (e: SimFrameEvent) => void): () => void
  /** Pfad einer gezogenen Datei (Electron webUtils); leer, wenn sie keinen hat (z. B. aus der Zwischenablage). */
  pathForFile(file: File): string
}
