// IPC channels and types for block 4: changes per thread (diff), apply/discard, pull request via gh, cost per thread.
// Mixed into LeitstandApi (src/shared/ipc.ts).

export type DiffFileStatus = 'added' | 'modified' | 'deleted' | 'renamed'

export interface DiffFileSummary {
  /** Path relative to the repo root (new path on rename). */
  path: string
  oldPath: string | null
  status: DiffFileStatus
  /** null for binary files. */
  additions: number | null
  deletions: number | null
  binary: boolean
}

/** What has already happened to a thread's changes (from the events). */
export interface ThreadOutcome {
  kind: 'merged' | 'discarded' | 'pr'
  at: string
  /** e.g. target branch, PR address. */
  detail: string | null
}

export interface ThreadDiff {
  /** false = no diff view possible (no own worktree, remote, SSH …); reason explains why. */
  available: boolean
  reason: string | null
  branch: string | null
  /** Base commit (merge-base between thread branch and current state of the project folder). */
  base: string | null
  /** Branch of the project folder (target when applying), null = detached HEAD. */
  targetBranch: string | null
  files: DiffFileSummary[]
  additions: number
  deletions: number
  /** Files with uncommitted changes in the worktree (already included in files). */
  uncommitted: number
  /** Commits on the thread branch since the base. */
  commits: number
  outcome: ThreadOutcome | null
  /** Remote working location (e.g. "ssh:mini") if the changes are at the target; otherwise null/missing. */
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
  /** Total lines (without header lines); > lines.length = truncated. */
  totalLines: number
  truncated: boolean
}

export interface MergePreview {
  /** true = applying is possible (no conflicts, no open changes in the same files of the project folder, there are changes). */
  ok: boolean
  /** Explanation why not (German, for the UI). */
  blocker: string | null
  projectPath: string
  targetBranch: string | null
  branch: string | null
  files: DiffFileSummary[]
  conflicts: string[]
  /** Uncommitted files in the project folder that applying would overwrite (then no applying). Other open files do not matter. */
  dirtyFiles: string[]
  /** Uncommitted files in the worktree: committed to the thread branch first when applying. */
  worktreeUncommitted: number
  commits: number
}

export type MergeMode = 'merge' | 'squash'

export interface MergeResult {
  ok: boolean
  /** New commit in the project folder. */
  commit: string | null
  conflicts: string[]
  /** Uncommitted files in the project folder that are in the way. */
  dirtyFiles?: string[]
  message: string
}

export interface GhStatus {
  /** gh found, signed in and a GitHub remote present. */
  available: boolean
  ghInstalled: boolean
  loggedIn: boolean
  /** Remote name and address, if there is a GitHub remote. */
  remote: string | null
  remoteUrl: string | null
  /** Explanation if not available. */
  reason: string | null
  /** Command to copy if gh is not signed in. */
  loginCommand: string | null
  /** Suggestion for the target branch (current branch of the project folder). */
  defaultBase: string | null
  /** Local branches of the project (without leitstand/*) as choices. */
  bases: string[]
  /** Suggested title/text. */
  title: string
  body: string
  /** true = pull request generally not offered at this location (e.g. SSH); reason explains why. */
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

/** Cost of a thread: only what the harnesses reported. null = unknown. */
export interface ThreadCost {
  runs: number
  inputTokens: number | null
  outputTokens: number | null
  /** List-price equivalent in USD (Claude Code reports it), null = unknown. */
  costUsd: number | null
}

export interface ProjectCost {
  total: ThreadCost
  byThread: Record<string, ThreadCost>
}

export interface ReviewApi {
  'threads.diff': (threadId: string) => ThreadDiff
  /** Unified diff of a file; maxLines truncates (default 400). */
  'threads.diffFile': (threadId: string, path: string, maxLines?: number) => ThreadFileDiff
  'threads.mergePreview': (threadId: string) => MergePreview
  'threads.merge': (threadId: string, mode: MergeMode, message?: string) => MergeResult
  /** Remove the worktree, delete the thread's leitstand/* branch, set the thread to done. */
  'threads.discard': (threadId: string) => void
  'threads.prStatus': (threadId: string) => GhStatus
  'threads.createPr': (threadId: string, input: PrInput) => PrResult
  'threads.costs': (threadId: string) => ThreadCost
  'projects.costs': (projectId: string) => ProjectCost
}
