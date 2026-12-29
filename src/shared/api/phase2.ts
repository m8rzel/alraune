// IPC channels and types for phase 2: permissions per project, quotas, model/effort and harness switch in the thread.
// Mixed into LeitstandApi (src/shared/ipc.ts).
import type { HarnessId, Thread } from '../types'

// ---------------------------------------------------------------------------------------------
// Permissions per project

/** What happens with network access (curl, git push, WebFetch …). */
export type NetworkPolicy = 'ask' | 'allow' | 'deny'

/** Browser and simulator tools of the agents: ask with a card or go ahead. */
export type WebPolicy = 'ask' | 'allow'

export interface ProjectPermissions {
  projectId: string
  /** Additionally allowed folders (absolute). Project and thread working folders are always allowed; outside only after asking. */
  allowedDirs: string[]
  /** Command patterns without asking, e.g. "git status", "npm test", "npm run *". Prefix comparison, "*" = anything. */
  autoAllow: string[]
  /** Command patterns that always trigger a question (take precedence over "without asking"), e.g. "git push", "rm -rf". */
  alwaysAsk: string[]
  /** Command patterns that are always denied. */
  deny: string[]
  /** Tools (not shell) that may run without asking, e.g. "WebFetch". */
  allowTools: string[]
  /** Tools (not shell) that are always denied, e.g. "mcp__github" or "mcp__github__delete_repo" (connector permissions). */
  denyTools?: string[]
  network: NetworkPolicy
  /**
   * Opening and viewing websites with the browser tools; null/missing = like global. In the effective permissions the
   * value that applies ("Unrestricted" = allow). Network "deny" and a site the user denied always win.
   */
  websites?: WebPolicy | null
  /** Submitting forms and filling in sign-in forms with the browser tools; otherwise like websites. */
  webForms?: WebPolicy | null
  /**
   * Operating iPhone simulators and Android emulators; otherwise like websites. Never covers a device the user started
   * outside the app: that one is asked about every time.
   */
  simulators?: WebPolicy | null
  updatedAt: string | null
  /**
   * Permission level of this project if it differs from the global one (null = global level). Read-only: it is set
   * via 'permissions.setLevel', stored in the settings (not in the project permissions; travels along from protocol v3 on).
   */
  levelOverride?: PermissionLevel | null
  /** Effective level (project before global). Only set in the effective permissions for checks and the harness; missing = "Ask first". */
  level?: PermissionLevel
  /** Effective sensitive-action switches (only set in the effective permissions; missing = all on). */
  sensitive?: Partial<Record<SensitiveId, boolean>>
}

/**
 * Permission level:
 * - 'free': everything without asking (only what is explicitly denied stays denied).
 * - 'workspace': read everywhere, write and execute in the working folder without asking; asks only for sensitive actions.
 * - 'ask': as before – everything except the "without asking" patterns is asked.
 */
export type PermissionLevel = 'free' | 'workspace' | 'ask'

/** label/hint: English, shown with t(). */
export const PERMISSION_LEVELS: { id: PermissionLevel; label: string; hint: string }[] = [
  { id: 'free', label: 'Unrestricted', hint: 'Everything without asking. Only what is explicitly denied stays blocked.' },
  {
    id: 'workspace',
    label: 'Unrestricted in the working folder',
    hint: 'Read anywhere, write and run in the working folder without asking. Asks only for sensitive actions (list below).'
  },
  { id: 'ask', label: 'Ask first', hint: 'Every command except the “no confirmation” patterns needs your approval.' }
]

export const DEFAULT_PERMISSION_LEVEL: PermissionLevel = 'workspace'

/** Entries of the sensitive list (level "Unrestricted in the working folder"). */
export type SensitiveId = 'outsideWrite' | 'sudo' | 'publish' | 'credentials' | 'system' | 'remote'

/** label/hint: English, shown with t(). */
export const SENSITIVE_ITEMS: { id: SensitiveId; label: string; hint: string }[] = [
  { id: 'outsideWrite', label: 'Deleting or overwriting outside the working folder', hint: 'rm, mv, cp, tee, sed -i, redirects > … to paths outside the project, worktree, allowed folders and /tmp' },
  { id: 'sudo', label: 'sudo and elevated privileges', hint: 'sudo, doas, su, pkexec' },
  { id: 'publish', label: 'git push and publishing', hint: 'git push, npm/pnpm/yarn/cargo publish, docker push, gh release/pr merge …' },
  { id: 'credentials', label: 'Keys and credentials', hint: '~/.ssh, ~/.aws, ~/.gnupg, Keychain (security), ~/.netrc, .env outside the working folder …' },
  { id: 'system', label: 'System settings', hint: 'defaults write, launchctl, systemsetup, networksetup, pmset, crontab …' },
  { id: 'remote', label: 'Commands on other machines', hint: 'ssh, scp, sftp, rsync to another machine' }
]

/** Permissions that apply to all projects and chats without a project (Settings → Permissions). */
export interface GlobalPermissions {
  level: PermissionLevel
  /** Sensitive list: false = entry turned off (no longer asks). */
  sensitive: Record<SensitiveId, boolean>
  /** "Always allow everywhere": command patterns, folders and tools for all projects. */
  autoAllow: string[]
  allowedDirs: string[]
  allowTools: string[]
  /** Opening and viewing websites with the browser tools (default: ask). */
  websites: WebPolicy
  /** Submitting forms and filling in sign-in forms (default: ask); separate from websites. */
  webForms: WebPolicy
  /** Operating iPhone simulators and Android emulators (default: ask), except devices started outside the app. */
  simulators: WebPolicy
  updatedAt: string | null
}

export type PermissionVerdict = 'allow' | 'ask' | 'deny'

export interface PermissionCheck {
  verdict: PermissionVerdict
  /** Human-readable reason, e.g. "matches 'git status' (without asking)". */
  reason: string
  /** May a card offer "Always allow in this project"? (not for "always ask") */
  canRemember: boolean
  /** What "always allow" would write into the project permissions. */
  remember: { kind: 'command' | 'dir' | 'tool' | 'network'; value: string } | null
  /** Which entry of the sensitive list triggers the question (level "Unrestricted in the working folder"). */
  sensitive?: SensitiveId
}

/** How far the project permissions can be enforced per harness (honestly, for the UI). */
export interface HarnessEnforcement {
  harness: HarnessId
  /** 'full' = question per call possible, 'partial' = only sandbox/lists, 'none' = not enforceable. */
  level: 'full' | 'partial' | 'none'
  enforced: string[]
  notEnforced: string[]
}

// ---------------------------------------------------------------------------------------------
// Quotas

export interface QuotaWindow {
  /** e.g. "5 hours", "7 days", "30 days". */
  label: string
  /** 0..100, null = unknown. */
  usedPercent: number | null
  resetsAt: string | null
}

export interface HarnessUsage {
  /** Runs of the last 7 days (from own data). */
  runs: number
  /** Sum of the costs reported by the CLI (Claude Code: list-price equivalent), null = not specified. */
  costUsd: number | null
  inputTokens: number | null
  outputTokens: number | null
}

export interface HarnessQuota {
  harness: HarnessId
  /** 'limited' = at the limit until limitedUntil; 'ok' = last allowed; 'unknown' = nothing reliable readable. */
  status: 'ok' | 'limited' | 'unknown'
  limitedUntil: string | null
  lastLimit: { message: string; at: string; resetsAt: string | null } | null
  /** Real fill levels, only if the CLI reports them itself. Empty = unknown. */
  windows: QuotaWindow[]
  /** Where the fill levels come from and when they were last read. */
  source: string | null
  observedAt: string | null
  plan: string | null
  week: HarnessUsage
  /** Only with several accounts: one entry per account, main account first. The fields above then describe the default account. */
  accounts?: (HarnessQuota & { accountId: string })[]
}

export interface OllamaStatus {
  /** Binary found in PATH. */
  installed: boolean
  /** Server answers on /api/tags. */
  running: boolean
  baseUrl: string
  /** Models that can chat (without pure embedding models). */
  models: string[]
  /** Embedding-only models (not usable for OpenCode). */
  embeddingOnly: string[]
  detail: string
}

// ---------------------------------------------------------------------------------------------
// Model and effort

/** Effort levels per harness (empty = the CLI has no effort option). */
export const HARNESS_EFFORTS: Record<HarnessId, string[]> = {
  // As the CLIs offer them: claude --effort (low … max), Codex model_reasoning_effort (model list in models_cache)
  'claude-code': ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max'],
  gemini: [],
  opencode: ['low', 'medium', 'high'],
  // Grok knows more levels (none … max), Leitstand offers the three common ones (--reasoning-effort)
  grok: ['low', 'medium', 'high']
}

/** English labels; show them with t(EFFORT_LABELS[effort]). */
export const EFFORT_LABELS: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Very high', max: 'Maximum' }

export interface ThreadSessionInfo {
  harness: HarnessId
  sessionId: string
  updatedAt: string
}

export interface Phase2Api {
  'permissions.get': (projectId: string) => ProjectPermissions
  'permissions.save': (projectId: string, patch: Partial<Omit<ProjectPermissions, 'projectId' | 'updatedAt'>>) => ProjectPermissions
  'permissions.check': (projectId: string, toolName: string, input: Record<string, unknown>) => PermissionCheck
  'permissions.enforcement': (projectId: string) => HarnessEnforcement[]
  /** Set the project's permission level (null = global level). Only via the UI. */
  'permissions.setLevel': (projectId: string, level: PermissionLevel | null) => ProjectPermissions
  'permissions.global.get': () => GlobalPermissions
  /** Global level, sensitive list and "allowed everywhere" lists. Only via the UI (no MCP tool, no coordinator). */
  'permissions.global.save': (patch: Partial<Omit<GlobalPermissions, 'updatedAt'>>) => GlobalPermissions

  'quota.list': (projectId?: string) => HarnessQuota[]
  'quota.refresh': () => HarnessQuota[]
  'ollama.status': () => OllamaStatus

  /** Model/effort for the next message. forHarness ≠ thread harness = queued for the switch. */
  'threads.setModel': (threadId: string, model: string | null, effort: string | null, forHarness?: HarnessId) => Thread
  'threads.sessions': (threadId: string) => ThreadSessionInfo[]
}
