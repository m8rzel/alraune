// IPC-Kanäle und Typen: Thread in ein anderes Projekt verschieben, angeheftete Dateien, Speicheranzeige je Projekt
// mit Aufräumen verwaister Worktrees, CLI-Pfad und Terminal für den Harness-Login, Artefakt-Nachschlagen.
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { Artifact, HarnessId, HarnessInfo, Thread } from '../types'
import type { HarnessLoginHint } from './harness-login'

// ---------- Thread verschieben ----------

/**
 * Wie ein Thread umzieht:
 * - plain: kein eigener Worktree (mehr) – der nächste Lauf legt im Zielprojekt einen neuen an.
 * - same-repo: Ziel ist dasselbe Git-Repo – der Worktree wandert per `git worktree move` mit, Branch bleibt.
 * - other-repo: anderes Repo, Worktree ohne Änderungen und ohne eigene Commits – Worktree bleibt im Quell-Repo
 *   liegen (erscheint als verwaist im Speicher), der Thread startet im Ziel ohne Worktree.
 */
export type ThreadMoveMode = 'plain' | 'same-repo' | 'other-repo'

export interface ThreadMoveTarget {
  projectId: string
  name: string
  color: string
  /** null = erlaubt; sonst die Begründung (deutsch, ein Satz). */
  blocked: string | null
  mode: ThreadMoveMode | null
  /** Was beim Verschieben passiert (für den Dialog). */
  note: string | null
}

export interface ThreadMoveResult {
  thread: Thread
  mode: ThreadMoveMode
  notes: string[]
}

// ---------- Mitteilungen je Projekt ----------

export interface ProjectNotifyPrefs {
  /** Entscheidungen und Fragen („braucht dich“). */
  decisions: boolean
  finished: boolean
  failed: boolean
  reminders: boolean
  /** Koordinator meldet sich von selbst im Projekt-Chat, wenn ein Thread fertig ist, fragt oder scheitert. */
  coordinatorAuto: boolean
}

// ---------- Angeheftete Dateien ----------

export interface PinnedFile {
  /** Pfad relativ zum Projektordner, mit `/` getrennt. */
  path: string
  /** false = fehlt oder liegt (nach realpath) nicht mehr im Projektordner. */
  ok: boolean
  isDir: boolean
  size: number | null
  /** Grund, wenn ok = false. */
  problem: string | null
  createdAt: string
}

// ---------- Speicher ----------

export interface StorageEntry {
  key: 'worktrees' | 'artifacts' | 'thumbs' | 'history' | 'handoff'
  label: string
  bytes: number
  /** Kurz: woher die Zahl stammt. */
  detail: string
}

export interface WorktreeInfo {
  /** Absoluter Pfad <dataDir>/worktrees/<projectId>/<ordner>. */
  path: string
  name: string
  bytes: number
  threadId: string | null
  threadTitle: string | null
  /** Thread nutzt den Worktree noch (dann nie aufräumbar). */
  inUse: boolean
  branch: string | null
  /** Darf nach Rückfrage entfernt werden (eigener, registrierter leitstand/*-Worktree ohne ungesicherte Änderungen). */
  removable: boolean
  /** Begründung, warum (nicht) entfernbar. */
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

// ---------- Harness verbinden ----------

export interface HarnessBinaryState {
  harness: HarnessId
  /** Selbst gewählter Pfad (null = automatische Suche im PATH). */
  custom: string | null
}

// ---------- Artefakte nachschlagen ----------

export interface ArtifactLookup {
  id: string
  /** null = gibt es nicht mehr. */
  artifact: Artifact | null
  /** true = als gelöscht vermerkt (Ereignis artifact.deleted). */
  deleted: boolean
}

export interface ProjectToolsApi {
  /** Mögliche Zielprojekte mit Begründung, falls gesperrt. */
  'threads.moveTargets': (threadId: string) => ThreadMoveTarget[]
  /** Verschiebt den Thread samt Nachrichten, Entscheidungen, Ereignissen (Kosten), Artefakten. Prüft alles erneut. */
  'threads.move': (threadId: string, targetProjectId: string) => ThreadMoveResult

  'projects.notify.get': (projectId: string) => ProjectNotifyPrefs
  /** Nur die genannten Schalter ändern; gibt den neuen Stand zurück. */
  'projects.notify.set': (projectId: string, patch: Partial<ProjectNotifyPrefs>) => ProjectNotifyPrefs

  'projects.pins.list': (projectId: string) => PinnedFile[]
  /** Dateiauswahl (startet im Projektordner) und anheften. Nur Pfade innerhalb des Projektordners (realpath). */
  'projects.pins.pick': (projectId: string) => PinnedFile[]
  'projects.pins.add': (projectId: string, path: string) => PinnedFile[]
  'projects.pins.remove': (projectId: string, path: string) => PinnedFile[]

  /** Größen im Datenordner (asynchron per du), samt Worktree-Liste. */
  'projects.storage': (projectId: string) => ProjectStorage
  /** Entfernt nur die genannten, erneut geprüften verwaisten Worktrees (git worktree remove ohne --force). */
  'projects.cleanWorktrees': (projectId: string, paths: string[]) => WorktreeCleanResult

  /** Login-Befehl einer Harness (auch wenn sie schon angemeldet ist). */
  'harness.loginCommand': (id: HarnessId) => HarnessLoginHint
  /** Öffnet Terminal.app und legt den Login-Befehl in die Zwischenablage. Führt nichts aus. */
  'harness.openLoginTerminal': (id: HarnessId) => { opened: boolean; command: string }
  'harness.binaryPaths': () => HarnessBinaryState[]
  /** Dateiauswahl für die CLI; null = abgebrochen. Prüft Ausführbarkeit, erkennt danach neu. */
  'harness.pickBinary': (id: HarnessId) => HarnessInfo[] | null
  /** Eigenen Pfad entfernen (wieder automatische Suche). */
  'harness.resetBinary': (id: HarnessId) => HarnessInfo[]

  'artifacts.lookup': (ids: string[]) => ArtifactLookup[]
}
