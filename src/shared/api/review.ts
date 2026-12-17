// IPC-Kanäle und Typen für Block 4: Änderungen je Thread (Diff), Übernehmen/Verwerfen, Pull Request über gh, Kosten je Thread.
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.

export type DiffFileStatus = 'added' | 'modified' | 'deleted' | 'renamed'

export interface DiffFileSummary {
  /** Pfad relativ zur Repo-Wurzel (neuer Pfad bei Umbenennung). */
  path: string
  oldPath: string | null
  status: DiffFileStatus
  /** null bei Binärdateien. */
  additions: number | null
  deletions: number | null
  binary: boolean
}

/** Was mit den Änderungen eines Threads schon passiert ist (aus den Ereignissen). */
export interface ThreadOutcome {
  kind: 'merged' | 'discarded' | 'pr'
  at: string
  /** z. B. Ziel-Branch, PR-Adresse. */
  detail: string | null
}

export interface ThreadDiff {
  /** false = keine Diff-Ansicht möglich (kein eigener Worktree, entfernt, SSH …); reason erklärt warum. */
  available: boolean
  reason: string | null
  branch: string | null
  /** Basis-Commit (merge-base zwischen Thread-Branch und aktuellem Stand des Projektordners). */
  base: string | null
  /** Branch des Projektordners (Ziel beim Übernehmen), null = losgelöster HEAD. */
  targetBranch: string | null
  files: DiffFileSummary[]
  additions: number
  deletions: number
  /** Dateien mit uncommitteten Änderungen im Worktree (in files schon enthalten). */
  uncommitted: number
  /** Commits auf dem Thread-Branch seit der Basis. */
  commits: number
  outcome: ThreadOutcome | null
  /** Entfernter Arbeitsort (z. B. "ssh:mini"), wenn die Änderungen am Ziel liegen; sonst null/fehlt. */
  location?: string | null
}

export type DiffLineKind = 'context' | 'add' | 'del' | 'hunk' | 'meta'

export interface DiffLine {
  kind: DiffLineKind
  text: string
  oldNo: number | null
  newNo: number | null
}

export interface ThreadFileDiff {
  path: string
  binary: boolean
  lines: DiffLine[]
  /** Zeilen insgesamt (ohne Kopfzeilen); > lines.length = gekürzt. */
  totalLines: number
  truncated: boolean
}

export interface MergePreview {
  /** true = Übernehmen ist möglich (sauberer Projektordner, keine Konflikte, es gibt Änderungen). */
  ok: boolean
  /** Erklärung, warum nicht (deutsch, für die Oberfläche). */
  blocker: string | null
  projectPath: string
  targetBranch: string | null
  branch: string | null
  files: DiffFileSummary[]
  conflicts: string[]
  /** Uncommittete Dateien im Projektordner (dann kein Übernehmen). */
  dirtyFiles: string[]
  /** Uncommittete Dateien im Worktree: werden beim Übernehmen vorher im Thread-Branch committet. */
  worktreeUncommitted: number
  commits: number
}

export type MergeMode = 'merge' | 'squash'

export interface MergeResult {
  ok: boolean
  /** Neuer Commit im Projektordner. */
  commit: string | null
  conflicts: string[]
  message: string
}

export interface GhStatus {
  /** gh gefunden, angemeldet und GitHub-Remote vorhanden. */
  available: boolean
  ghInstalled: boolean
  loggedIn: boolean
  /** Remote-Name und Adresse, wenn es ein GitHub-Remote gibt. */
  remote: string | null
  remoteUrl: string | null
  /** Erklärung, wenn nicht verfügbar. */
  reason: string | null
  /** Befehl zum Kopieren, wenn gh nicht angemeldet ist. */
  loginCommand: string | null
  /** Vorschlag für den Ziel-Branch (aktueller Branch des Projektordners). */
  defaultBase: string | null
  /** Lokale Branches des Projekts (ohne leitstand/*) als Auswahl. */
  bases: string[]
  /** Vorschlag Titel/Text. */
  title: string
  body: string
  /** true = Pull Request an diesem Ort grundsätzlich nicht angeboten (z. B. SSH); reason erklärt warum. */
  unsupported?: boolean
}

export interface PrInput {
  title: string
  body: string
  base: string
}

export interface PrResult {
  url: string | null
  message: string
}

/** Kosten eines Threads: nur was die Harnesses gemeldet haben. null = unbekannt. */
export interface ThreadCost {
  runs: number
  inputTokens: number | null
  outputTokens: number | null
  /** Listenpreis-Gegenwert in USD (Claude Code meldet ihn), null = unbekannt. */
  costUsd: number | null
}

export interface ProjectCost {
  total: ThreadCost
  byThread: Record<string, ThreadCost>
}

export interface ReviewApi {
  'threads.diff': (threadId: string) => ThreadDiff
  /** Unified-Diff einer Datei; maxLines kürzt (Standard 400). */
  'threads.diffFile': (threadId: string, path: string, maxLines?: number) => ThreadFileDiff
  'threads.mergePreview': (threadId: string) => MergePreview
  'threads.merge': (threadId: string, mode: MergeMode, message?: string) => MergeResult
  /** Worktree entfernen, Branch leitstand/* des Threads löschen, Thread auf erledigt. */
  'threads.discard': (threadId: string) => void
  'threads.prStatus': (threadId: string) => GhStatus
  'threads.createPr': (threadId: string, input: PrInput) => PrResult
  'threads.costs': (threadId: string) => ThreadCost
  'projects.costs': (projectId: string) => ProjectCost
}
