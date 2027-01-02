// Adapter for Claude Code: `claude -p --output-format stream-json --verbose` in the thread's work folder.
// Checked against claude 2.1.348 (`claude --help`). The task goes via stdin so that variadic options
// (--allowedTools, --mcp-config) don't swallow it and tasks with a leading "-" work.
// Thread runs use the input stream (`--input-format stream-json --replay-user-messages`): stdin stays open until the
// result, messages during the run go in as another line (run.inject). According to the Agent SDK docs
// ("Send messages to a running agent") Claude reads them after the running tool calls or starts a new turn.
// Not checked live (only fake harness and tests); see docs/ARCHITECTURE.md "Nachrichten während eines Laufs".
// Older CLIs without these options (e.g. via SSH/Docker): one-time restart without input stream, location remembered for the session.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { McpServerSpec } from '@shared/api/hub'
import type { HarnessInfo } from '@shared/types'
import { getRepo } from '../context'
import { COORDINATOR_MCP_TOOL_NAMES, HARNESS_CRON_TOOLS, MCP_SERVER_NAME, MCP_TOOL_NAMES } from '../mcp/endpoint'
import { type ClaudePermissionArgs, claudePermissionArgs } from '../permissions/harness-args'
import { CLAUDE_KILL_DENY, claudeKillGuardHooks, killGuardEnv } from '../permissions/kill-guard'
import { readClaudeUserSettings } from '../permissions/claude-user-settings'
import { permissionsForRun } from '../permissions/store'
import { parseClaudeRateLimitEvent } from '../quota/parse'
import { reportQuota, reportUsage } from '../quota/sink'
import { accountEnv, type RunAccount } from './accounts'
import { coordinatorExtraMcp, isCoordinatorRun, type HarnessAdapter, type HarnessEvent, type HarnessRun, type HarnessRunInput, type SampleInput } from './types'
import { AsyncQueue, changedFileOf, extractVersion, findBinary, type JsonlRun, runQuiet, spawnJsonlRun, summarizeToolUse, toolOutputImages, toolOutputText, withImages } from './util'
import { t as tr } from '@shared/i18n'

/**
 * Tools that may run without asking. With the Leitstand MCP, Bash and write access (Edit/Write/…) go through the
 * permission request (permission_request): Leitstand allows in the work folder without a card, but asks for
 * execution-relevant files (.git/, hooks, .envrc …). Without MCP there is no asking → writing allowed up front.
 */
export function claudeAllowedTools(withMcp: boolean, readsViaLeitstand = false): string[] {
  // readsViaLeitstand: reading outside the work folder via permission_request (keys/credentials are asked about)
  const base = withMcp && readsViaLeitstand ? ['TodoWrite'] : ['Read', 'Glob', 'Grep', 'TodoWrite']
  if (!withMcp) return [...base, 'Edit', 'MultiEdit', 'Write', 'NotebookEdit']
  const mcp = Object.values(MCP_TOOL_NAMES)
    .filter((n) => n !== MCP_TOOL_NAMES.permissionRequest)
    .map((n) => `mcp__${MCP_SERVER_NAME}__${n}`)
  return [...base, ...mcp]
}

/** Connectors (extraMcp) as Claude Code MCP entries. Values (headers, environment) only in the 0600 file. */
export function claudeExtraMcpServers(extra: McpServerSpec[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of extra) {
    if (c.name === MCP_SERVER_NAME) continue
    if (c.transport === 'http' && c.url) out[c.name] = { type: 'http', url: c.url, ...(c.headers && Object.keys(c.headers).length ? { headers: c.headers } : {}) }
    else if (c.transport === 'stdio' && c.command) out[c.name] = { type: 'stdio', command: c.command, args: c.args ?? [], ...(c.env && Object.keys(c.env).length ? { env: c.env } : {}) }
  }
  return out
}

/**
 * MCP servers the user added in Claude Code itself. They are in .claude.json, which also holds the login state and is
 * therefore separate per account – so threads under an additional account get the main account's servers with the run.
 */
export function claudeMainMcpServers(input: Pick<HarnessRunInput, 'account' | 'role' | 'location'>, home = homedir()): Record<string, unknown> {
  if (!input.account || isCoordinatorRun(input)) return {}
  type Entry = { mcpServers?: Record<string, unknown>; disabledMcpServers?: unknown }
  try {
    const file = JSON.parse(readFileSync(join(process.env.CLAUDE_CONFIG_DIR || home, '.claude.json'), 'utf8')) as Entry & { projects?: Record<string, Entry> }
    const project = file.projects?.[input.location.cwd]
    const off = Array.isArray(project?.disabledMcpServers) ? project.disabledMcpServers : []
    return Object.fromEntries(Object.entries({ ...file.mcpServers, ...project?.mcpServers }).filter(([name]) => !off.includes(name)))
  } catch {
    return {}
  }
}

/** MCP configuration for Claude Code (contains the bearer token and connector values – never passed as an argument). */
export function claudeMcpConfig(input: HarnessRunInput): string {
  const servers: Record<string, unknown> = { ...claudeMainMcpServers(input), ...claudeExtraMcpServers(input.extraMcp) }
  if (input.mcp?.url) servers[MCP_SERVER_NAME] = { type: 'http', url: input.mcp.url, headers: { Authorization: `Bearer ${input.mcp.token}` } }
  return JSON.stringify({ mcpServers: servers })
}

/** Does the run need an MCP configuration file (Leitstand or connectors)? */
export function claudeNeedsMcpConfig(input: HarnessRunInput): boolean {
  return !!input.mcp?.url || Object.keys(claudeMainMcpServers(input)).length > 0 || Object.keys(claudeExtraMcpServers(input.extraMcp)).length > 0
}

/** Built-in tools of the coordinator: only reading and research. */
export const CLAUDE_COORDINATOR_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch']

/**
 * Coordinator: only read-only tools plus Leitstand's coordinator tools. No permission prompt – what isn't
 * allowed, the CLI rejects in background mode. Settings only from the project (as previously in the Agent SDK).
 */
/**
 * Skills of the Leitstand library for a run: temporary folder with .claude/skills/<name> as a link to the
 * library. Claude loads skills from folders added via --add-dir. Returns the folder (for cleanup).
 */
export function claudeSkillsDir(skills: HarnessRunInput['skills']): string | null {
  if (!skills?.length) return null
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-skills-'))
  const target = join(dir, '.claude', 'skills')
  mkdirSync(target, { recursive: true })
  for (const s of skills) symlinkSync(s.dir, join(target, s.name), 'dir')
  return dir
}

/**
 * Short answer for a live page: no built-in tools (--tools ""), no MCP servers (--strict-mcp-config without
 * configuration), no user settings/hooks (project only – the folder is empty), own system prompt instead of
 * Claude Code's, nothing on disk (--no-session-persistence). The task comes via stdin.
 */
export function buildClaudeSampleArgs(input: SampleInput): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']
  // --setting-sources project in the empty folder: neither user settings (hooks, plugins) nor ~/.claude/CLAUDE.md
  args.push('--tools', '', '--strict-mcp-config', '--setting-sources', 'project', '--disable-slash-commands', '--no-session-persistence', '--max-turns', '1')
  args.push('--system-prompt', input.system)
  if (input.model) args.push('--model', input.model)
  return args
}

export function buildClaudeCoordinatorArgs(input: HarnessRunInput, mcpConfigPath?: string, warm = false, skillsDir?: string | null): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']
  // Prewarmed: the message comes later as a stream-json line via stdin
  if (warm) args.push('--input-format', 'stream-json')
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  if (input.model) args.push('--model', input.model)
  if (input.effort) args.push('--effort', input.effort)
  if (input.systemContext.trim()) args.push('--append-system-prompt', input.systemContext)
  if (input.mcp?.url) {
    if (!mcpConfigPath) throw new Error(tr('MCP configuration file is missing'))
    args.push('--mcp-config', mcpConfigPath, '--strict-mcp-config')
  } else args.push('--strict-mcp-config') // without its own tool endpoint (coordinator's own reply): no MCP servers from the user configuration either
  args.push('--setting-sources', 'project', '--permission-mode', 'default')
  // No "Claude in Chrome": browsers in Alraune go through its own browser tools (setting "Browser für Tests")
  args.push('--no-chrome')
  if (skillsDir) args.push('--add-dir', skillsDir)
  args.push('--tools', CLAUDE_COORDINATOR_TOOLS.join(','))
  args.push('--disallowedTools', ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', ...HARNESS_CRON_TOOLS].join(','))
  const mcp = input.mcp?.url
    ? [...COORDINATOR_MCP_TOOL_NAMES.map((n) => `mcp__${MCP_SERVER_NAME}__${n}`), ...(input.extraMcp ?? []).filter((c) => c.name !== MCP_SERVER_NAME).map((c) => `mcp__${c.name}`)]
    : []
  args.push('--allowedTools', [...CLAUDE_COORDINATOR_TOOLS, ...mcp].join(','))
  return args
}

/** One --settings for everything (the CLI only takes one): lock against mass killing, disabled plugins. Writes nothing. */
function claudeSettings(input: HarnessRunInput): string {
  const off = input.location.kind === 'local' ? (input.managedPlugins ?? []) : []
  return JSON.stringify({ hooks: claudeKillGuardHooks(), ...(off.length ? { enabledPlugins: Object.fromEntries(off.map((id) => [id, false])) } : {}) })
}

/**
 * Plugins of the Leitstand library: disable their version from the Claude configuration for this run (claudeSettings)
 * and load the active ones from Leitstand's copy (--plugin-dir). This way the selection per thread applies.
 */
export function claudePluginArgs(input: HarnessRunInput): string[] {
  if (input.location.kind !== 'local') return []
  return (input.plugins ?? []).flatMap((p) => ['--plugin-dir', p.dir])
}

/**
 * Builds the arguments. mcpConfigPath points to a file with permissions 0600 so the token doesn't appear in the
 * process list (ps).
 */
export function buildClaudeArgs(input: HarnessRunInput, extraArgs: string[] = [], mcpConfigPath?: string, perms?: ClaudePermissionArgs, streamInput = false): string[] {
  const withMcp = !!input.mcp?.url
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']
  // Input stream (threads, also prewarmed): task and messages during the run as stream-json lines via stdin;
  // the CLI acknowledges every message it read (delivery visible)
  if (streamInput) args.push('--input-format', 'stream-json', '--replay-user-messages')
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  if (input.model) args.push('--model', input.model)
  if (input.effort) args.push('--effort', input.effort)
  if (input.systemContext.trim()) args.push('--append-system-prompt', input.systemContext)
  // No "Claude in Chrome" from the user configuration: threads use Alraune's browser tools, which depending on the setting
  // control the built-in browser, the test Chrome or "Mein Chrome". Changes nothing in ~/.claude.
  args.push('--no-chrome')
  if (claudeNeedsMcpConfig(input)) {
    if (!mcpConfigPath) throw new Error(tr('MCP configuration file is missing'))
    args.push('--mcp-config', mcpConfigPath)
  }
  // Connector tools (mcp__<name>__*) are not allowed up front: they go through the permission prompt (project permissions/card)
  if (withMcp) args.push('--permission-prompt-tool', `mcp__${MCP_SERVER_NAME}__${MCP_TOOL_NAMES.permissionRequest}`)
  // Permission mode fixed to "default" so a user setting (acceptEdits/bypassPermissions) doesn't bypass the prompt.
  // Level "Frei" without blocks: bypassPermissions (no prompt, not even via Leitstand).
  if (!extraArgs.includes('--permission-mode')) {
    if (perms?.permissionMode === 'bypassPermissions') args.push('--permission-mode', 'bypassPermissions')
    else if (withMcp) args.push('--permission-mode', 'default')
  }
  // Project permissions (src/main/permissions): rejected patterns, allowed folders. Variadic, but each followed by an option.
  // With the Leitstand MCP no CronCreate/CronList/CronDelete: their schedules end with the process and are invisible
  // in Alraune. Recurring work goes via schedule_create into the scheduler (Library › Scheduled tasks).
  const disallowed = [...CLAUDE_KILL_DENY, ...(perms?.disallowedTools ?? []), ...(withMcp ? HARNESS_CRON_TOOLS : [])]
  args.push('--disallowedTools', [...new Set(disallowed)].join(','))
  if (perms?.addDirs.length) args.push('--add-dir', ...perms.addDirs)
  args.push('--settings', claudeSettings(input), ...claudePluginArgs(input))
  args.push(...extraArgs)
  // Variadic option last; no positional argument follows (task via stdin).
  // With the Leitstand MCP no blanket Bash rules: every command goes through permission_request (wrappers, paths and options are checked there)
  const permAllowed = (perms?.allowedTools ?? []).filter((t) => !(withMcp && t.startsWith('Bash(')))
  args.push('--allowedTools', [...claudeAllowedTools(withMcp, !!perms?.readsViaLeitstand), ...permAllowed].join(','))
  return args
}

/**
 * Translates Claude Code stream-json lines into HarnessEvents.
 * Stateful: partial text (stream_event) is reported as partial, the finished assistant message as final text.
 */
export class ClaudeStreamParser {
  /** accountId: additional account whose fill levels and usage this run reports */
  constructor(private accountId?: string) {}
  /** Last total_cost_usd of this process: in the input stream it is a running sum over the turns (Agent SDK docs). */
  private costSoFar: number | undefined
  parse(o: Record<string, any>): HarnessEvent[] {
    const out: HarnessEvent[] = []
    switch (o.type) {
      case 'system':
        if (o.subtype === 'init' && typeof o.session_id === 'string') out.push({ type: 'session', sessionId: o.session_id })
        else if (o.subtype === 'api_retry' && typeof o.attempt === 'number')
          out.push({
            type: 'retry',
            attempt: o.attempt,
            maxRetries: typeof o.max_retries === 'number' ? o.max_retries : undefined,
            delayMs: typeof o.retry_delay_ms === 'number' ? o.retry_delay_ms : undefined,
            error: typeof o.error === 'string' ? o.error : undefined
          })
        break
      case 'stream_event': {
        if (o.parent_tool_use_id) break
        const ev = o.event ?? {}
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string')
          out.push({ type: 'text', text: ev.delta.text, partial: true })
        break
      }
      case 'assistant': {
        if (o.parent_tool_use_id) break // Don't show subagents in the thread
        const content = Array.isArray(o.message?.content) ? o.message.content : []
        // Error message generated by the CLI ("API Error: …", model <synthetic>) is not an answer from the model
        // `error` alone isn't enough: with max_output_tokens the message carries real (truncated) model text
        const synthetic = o.message?.model === '<synthetic>' || o.isApiErrorMessage === true
        // Synthetic limit message: the limit event below covers it, its text is not an answer
        const dropText = synthetic && (o.error === 'rate_limit' || o.message?.error === 'rate_limit')
        const apiError = o.error !== 'max_output_tokens' && o.error !== 'rate_limit' && (typeof o.error === 'string' || (o.message?.model === '<synthetic>' && o.isApiErrorMessage === true))
        for (const c of content) {
          if (c?.type === 'text' && typeof c.text === 'string' && c.text.length) {
            if (!dropText) out.push(apiError ? { type: 'error', message: c.text } : { type: 'text', text: c.text })
          }
          else if (c?.type === 'tool_use') {
            const name = String(c.name ?? 'tool')
            out.push({ type: 'tool_use', id: String(c.id ?? ''), name, input: c.input ?? {}, summary: summarizeToolUse(name, c.input) })
            const f = changedFileOf(name, c.input)
            if (f) out.push({ type: 'file_changed', path: f })
          }
        }
        if (o.error === 'rate_limit' || o.message?.error === 'rate_limit') out.push({ type: 'limit', message: tr('Usage limit reached') })
        break
      }
      case 'user': {
        const content = Array.isArray(o.message?.content) ? o.message.content : []
        for (const c of content) {
          if (c?.type !== 'tool_result') continue
          if (o.parent_tool_use_id) out.push({ type: 'subagent_step_done', id: String(c.tool_use_id ?? '') })
          else
            out.push(withImages({ type: 'tool_result', id: String(c.tool_use_id ?? ''), output: toolOutputText(c.content), isError: c.is_error === true }, toolOutputImages(c.content)))
        }
        break
      }
      case 'rate_limit_event': {
        // Fill level to the quota service (side channel, HarnessEvent doesn't know a quota type yet)
        const snap = parseClaudeRateLimitEvent(o)
        if (snap) reportQuota('claude-code', snap, this.accountId)
        const info = o.rate_limit_info ?? {}
        if (info.status === 'rejected') {
          const resetsAt = typeof info.resetsAt === 'number' ? new Date(info.resetsAt * 1000).toISOString() : undefined
          out.push({ type: 'limit', message: tr('Claude Code usage limit reached'), resetsAt })
        }
        break
      }
      case 'result': {
        const isError = o.is_error === true || (typeof o.subtype === 'string' && o.subtype !== 'success')
        const text = typeof o.result === 'string' ? o.result : Array.isArray(o.errors) ? o.errors.join('\n') : ''
        if (isError && /usage limit|rate limit|limit reached|hit your limit/i.test(text)) out.push({ type: 'limit', message: text })
        const u = o.usage
        let tokens: { inputTokens: number; outputTokens: number } | undefined
        if (u && typeof u === 'object') {
          const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
          tokens = {
            inputTokens: n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens),
            outputTokens: n(u.output_tokens)
          }
          reportUsage('claude-code', tokens, this.accountId)
        }
        // Second turn in the same process: only report the increase, otherwise the first turn would count twice
        let costUsd: number | undefined
        if (typeof o.total_cost_usd === 'number') {
          costUsd = this.costSoFar !== undefined && o.total_cost_usd >= this.costSoFar ? o.total_cost_usd - this.costSoFar : o.total_cost_usd
          this.costSoFar = o.total_cost_usd
        }
        out.push({ type: 'result', text, costUsd, durationMs: typeof o.duration_ms === 'number' ? o.duration_ms : undefined, isError, ...tokens })
        break
      }
    }
    return out
  }
}

// ---------- Project configuration in the worktree ----------
// Threads run in a git worktree that contains only committed files. Uncommitted skills/slash commands
// (.claude/skills, .claude/commands) and git-ignored local settings (hooks/permissions in .claude/settings.local.json,
// CLAUDE.local.md) were missing there (checked live with claude 2.1.348). Remedy: --add-dir <project folder> (Claude loads skills and
// commands from additional folders too, checked live) and a copy of the git-ignored files (so they don't show up as changes).

/** Files copied into the worktree if they are missing there and git-ignored. */
export const CLAUDE_LOCAL_FILES = ['.claude/settings.local.json', 'CLAUDE.local.md']

const samePath = (a: string, b: string) => {
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return a === b
  }
}

/** Project folder if the local run takes place in another folder (worktree); otherwise null. */
export function claudeWorktreeProjectDir(projectPath: string | null | undefined, input: Pick<HarnessRunInput, 'location'>): string | null {
  if (!projectPath || input.location.kind !== 'local' || !existsSync(projectPath)) return null
  return samePath(projectPath, input.location.cwd) ? null : projectPath
}

/** Copies git-ignored local Claude files from the project folder into the worktree (only if missing there). Returns the copied ones. */
export function syncIgnoredClaudeFiles(projectDir: string, cwd: string): string[] {
  const out: string[] = []
  for (const rel of CLAUDE_LOCAL_FILES) {
    const src = join(projectDir, rel)
    const dst = join(cwd, rel)
    if (!existsSync(src) || existsSync(dst)) continue
    try {
      // only ignored files: otherwise they would appear as new files in the thread's changes
      execFileSync('git', ['-C', cwd, 'check-ignore', '-q', '--no-index', rel], { stdio: 'ignore', timeout: 5000 })
    } catch {
      continue
    }
    if (rel === '.claude/settings.local.json') {
      // Don't copy permissions. Caution: Claude reads permissions.allow from the project folder anyway (actually checked) – see notEnforced in harness-args.ts.
      // Hooks, env etc. stay. Unreadable JSON isn't copied at all.
      let settings: Record<string, unknown>
      try {
        const parsed = JSON.parse(readFileSync(src, 'utf8')) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
        settings = { ...(parsed as Record<string, unknown>) }
      } catch {
        continue
      }
      delete settings.permissions
      mkdirSync(dirname(dst), { recursive: true })
      writeFileSync(dst, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 })
    } else {
      mkdirSync(dirname(dst), { recursive: true })
      copyFileSync(src, dst)
    }
    out.push(rel)
  }
  return out
}

function projectPathOf(projectId: string): string | null {
  try {
    return getRepo().getProject(projectId)?.path ?? null
  } catch {
    return null
  }
}

/** Timeout for MCP tool calls in ms (decisions can be open for a long time). */
export const CLAUDE_MCP_TOOL_TIMEOUT = '86400000'

export interface ClaudeAdapterOptions {
  /** Path to the CLI; otherwise search in the extended PATH. */
  binary?: string
  /** Additional arguments, e.g. ['--permission-mode', 'acceptEdits'] for the quick test without MCP. */
  extraArgs?: string[]
}

const PLAN_LABELS: Record<string, string> = { max: 'Claude Max', pro: 'Claude Pro', team: 'Claude Team', enterprise: 'Claude Enterprise' }

/** Task as a stream-json line (`--input-format stream-json`); uuid comes back via acknowledgement or user_message_uuids. */
export function claudeStreamJsonPrompt(prompt: string, uuid?: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: prompt }, ...(uuid ? { parent_tool_use_id: null, uuid } : {}) }) + '\n'
}

/**
 * Tracks which lines of the input stream the CLI has read. Acknowledgement: replayed user message
 * (`--replay-user-messages`, isReplay) or user_message_uuids in the result (Agent SDK docs). The first line is the task
 * itself; for each injected one the tracker reports 'input_ack' exactly once.
 */
export class ClaudeInputTracker {
  private written: string[] = []
  private injected = new Set<string>()
  private acked = new Set<string>()
  /** Has the CLI acknowledged anything at all yet? Otherwise "read" applies at the end if it ended cleanly. */
  sawAck = false

  /** Writes a line (initial = the task of the run). */
  line(prompt: string, initial: boolean): string {
    const uuid = randomUUID()
    this.written.push(uuid)
    if (!initial) this.injected.add(uuid)
    return claudeStreamJsonPrompt(prompt, uuid)
  }

  /** Add a uuid to a finished task line (prewarmed process). */
  initialLine(line: string): string {
    try {
      const o = JSON.parse(line) as Record<string, unknown>
      const uuid = randomUUID()
      this.written.push(uuid)
      return JSON.stringify({ ...o, parent_tool_use_id: null, uuid }) + '\n'
    } catch {
      return line
    }
  }

  private ack(uuid: unknown, out: HarnessEvent[]): void {
    if (typeof uuid !== 'string' || !this.written.includes(uuid) || this.acked.has(uuid)) return
    this.acked.add(uuid)
    this.sawAck = true
    if (this.injected.has(uuid)) out.push({ type: 'input_ack' })
  }

  /** Acknowledgements from an output line. */
  onJson(o: Record<string, any>): HarnessEvent[] {
    const out: HarnessEvent[] = []
    if (o.type === 'user' && o.isReplay === true && !o.parent_tool_use_id) this.ack(o.uuid, out)
    else if (o.type === 'result' && Array.isArray(o.user_message_uuids)) for (const u of o.user_message_uuids) this.ack(u, out)
    return out
  }

  /** Injected but not (yet) acknowledged. */
  unacked(): number {
    return [...this.injected].filter((u) => !this.acked.has(u)).length
  }

  /**
   * Process end: if this CLI knows no acknowledgement (never saw one) and ended cleanly with a result, it has read
   * everything written (stdin was only closed after writing). Otherwise unacknowledged ones stay open – the
   * thread manager then delivers them with a new run.
   */
  onClose(code: number | null, sawResult: boolean): HarnessEvent[] {
    if (this.sawAck || code !== 0 || !sawResult) return []
    const n = this.unacked()
    for (const u of this.injected) this.acked.add(u)
    return Array.from({ length: n }, () => ({ type: 'input_ack' as const }))
  }
}

/**
 * Does the CLI reject the input stream options? Commander message of older versions, e.g.
 * "error: unknown option '--replay-user-messages'". Only these two options – other errors are no reason for fallback.
 */
export function isUnknownStreamOptionError(stderr: string): boolean {
  return /(unknown|unrecognized) option[^\n]*--(replay-user-messages|input-format)/i.test(stderr)
}

/** Keep prewarmed processes at most this long, then end them (memory, session state). */
export const CLAUDE_WARM_TTL_MS = 10 * 60_000
/** At most this many prewarmed processes at once (oldest are evicted). */
export const CLAUDE_WARM_MAX = 2

interface WarmRun {
  key: string
  run: HarnessRun
  timer: ReturnType<typeof setTimeout>
}

export class ClaudeCodeAdapter implements HarnessAdapter {
  readonly id = 'claude-code' as const
  readonly midRunInput = 'stream' as const
  /** At most one prewarmed process per thread (insertion order = age). */
  private warm = new Map<string, WarmRun>()
  /** Locations whose CLI doesn't know the input stream (cliKey) – applies until the app restarts. */
  private legacyCli = new Set<string>()
  constructor(private opts: ClaudeAdapterOptions = {}) {}

  /** Everything that determines the process except the task: same key → prewarmed process fits. */
  private warmKey(input: HarnessRunInput): string {
    const { prompt: _prompt, ...rest } = input
    return JSON.stringify({ ...rest, perms: permissionsForRun(input.projectId), bin: this.bin(), extra: this.opts.extraArgs ?? [] })
  }

  prewarm(input: HarnessRunInput): void {
    // Local only: remote runs go via a boot preamble on stdin (the coordinator always runs locally)
    if (input.location.kind !== 'local') return
    // Older CLI without input stream: don't prewarm thread runs (the task goes in as text at startup there)
    if (!isCoordinatorRun(input) && this.isLegacyCli(input.location)) return
    const key = this.warmKey(input)
    const cur = this.warm.get(input.threadId)
    if (cur && cur.key === key && cur.run.alive?.()) return
    void this.discardWarm(input.threadId)
    while (this.warm.size >= CLAUDE_WARM_MAX) void this.discardWarm(this.warm.keys().next().value!)
    const run = isCoordinatorRun(input) ? this.startCoordinator(input, true) : this.spawn(input, true)
    if (!run.send) {
      void run.stop()
      return
    }
    const timer = setTimeout(() => void this.discardWarm(input.threadId), CLAUDE_WARM_TTL_MS)
    timer.unref?.()
    this.warm.set(input.threadId, { key, run, timer })
  }

  /** Ends prewarmed processes; the promise resolves when they are gone (temp configuration cleaned up). */
  async discardWarm(threadId?: string): Promise<void> {
    const stops: Promise<void>[] = []
    for (const id of threadId ? [threadId] : [...this.warm.keys()]) {
      const w = this.warm.get(id)
      if (!w) continue
      this.warm.delete(id)
      clearTimeout(w.timer)
      stops.push(w.run.stop().catch(() => {}))
    }
    await Promise.all(stops)
  }

  isWarm(threadId: string): boolean {
    return !!this.warm.get(threadId)?.run.alive?.()
  }

  warmCount(): number {
    return this.warm.size
  }

  private bin(): string | null {
    return this.opts.binary ?? findBinary('claude')
  }

  async detect(account?: RunAccount): Promise<HarnessInfo> {
    const info: HarnessInfo = {
      id: 'claude-code',
      label: 'Claude Code',
      installed: false,
      binaryPath: null,
      version: null,
      loggedIn: null,
      plan: null,
      status: 'not_installed',
      detail: tr('claude not found'),
      models: ['fable', 'opus', 'sonnet', 'haiku']
    }
    const bin = this.bin()
    if (!bin) return info
    info.installed = true
    info.binaryPath = bin
    const v = await runQuiet(bin, ['--version'])
    info.version = v ? extractVersion(v.stdout) : null
    // Read only: `claude auth status --json`
    const s = await runQuiet(bin, ['auth', 'status', '--json'], undefined, accountEnv('claude-code', account))
    try {
      const j = s ? JSON.parse(s.stdout) : null
      if (j && typeof j.loggedIn === 'boolean') {
        info.loggedIn = j.loggedIn
        info.email = typeof j.email === 'string' ? j.email : null
        const sub = typeof j.subscriptionType === 'string' ? j.subscriptionType : null
        info.plan = sub ? (PLAN_LABELS[sub] ?? `Claude ${sub}`) : j.authMethod === 'api_key' ? 'API-Key' : null
      }
    } catch {
      /* unknown */
    }
    info.status = info.loggedIn === false ? 'not_logged_in' : 'connected'
    info.detail = info.loggedIn === false ? tr('Not signed in – start `claude` in the terminal and sign in') : null
    return info
  }

  start(input: HarnessRunInput): HarnessRun {
    // Coordinator: own invocation (read-only); prewarmed like threads if everything except the message is the same
    const w = this.warm.get(input.threadId)
    if (w) {
      this.warm.delete(input.threadId)
      clearTimeout(w.timer)
      if (w.key === this.warmKey(input) && w.run.alive?.() && w.run.send) {
        w.run.send(claudeStreamJsonPrompt(input.prompt))
        return w.run
      }
      void w.run.stop().catch(() => {})
    }
    if (isCoordinatorRun(input)) return this.startCoordinator(input)
    return this.spawn(input, false)
  }

  /** Location without work folder plus CLI path: the same CLI in another folder knows the same options. */
  private cliKey(location: HarnessRunInput['location']): string {
    const { cwd: _cwd, ...rest } = location
    return JSON.stringify({ ...rest, bin: this.bin() })
  }

  /** Does the CLI at this location not know the input stream (older version, e.g. via SSH/Docker)? Remembered for this session. */
  isLegacyCli(location: HarnessRunInput['location']): boolean {
    return this.legacyCli.has(this.cliKey(location))
  }

  /**
   * Thread run. With input stream (`--input-format stream-json --replay-user-messages`); if the CLI fails on it early
   * ("unknown option" on stderr, no output yet), restart once without input stream – as before the input stream:
   * task as text, no delivery during the run (run.inject missing → "Kommt nach dem Ende des Laufs an"). The location is
   * remembered for the session, further runs there start without it right away.
   */
  private spawn(input: HarnessRunInput, warm: boolean): HarnessRun {
    if (this.isLegacyCli(input.location)) return this.spawnOnce(input, warm, false).run
    const first = this.spawnOnce(input, warm, true)
    if (warm) return first.run // prewarmed: if it fails, spawnOnce remembers the location; the real start then goes without
    const q = new AsyncQueue<HarnessEvent>()
    let cur: HarnessRun = first.run
    let stopped = false
    let fellBack = false
    void (async () => {
      try {
        for await (const e of first.run.events) {
          if (first.unknownOption()) continue // Swallow the error message and exit of the failed attempt
          q.push(e)
        }
        if (first.unknownOption() && !stopped) {
          fellBack = true
          console.warn('[claude-code] CLI does not know the input stream (older version?) – run without delivery during the run.')
          const second = this.spawnOnce(input, false, false)
          cur = second.run
          for await (const e of second.run.events) q.push(e)
        } else if (first.unknownOption()) q.push({ type: 'exit', code: null })
      } finally {
        q.close()
      }
    })()
    return {
      events: q,
      get pid() {
        return cur.pid
      },
      stop: async () => {
        stopped = true
        await cur.stop()
      },
      inject: (text: string) => (!fellBack && !first.unknownOption() && first.run.inject ? first.run.inject(text) : false)
    }
  }

  private spawnOnce(input: HarnessRunInput, warm: boolean, streamInput: boolean): { run: HarnessRun; unknownOption: () => boolean } {
    const bin = this.bin() ?? 'claude'
    const parser = new ClaudeStreamParser(input.account?.id)
    const tracker = new ClaudeInputTracker()
    let run: JsonlRun | null = null
    let sawJson = false
    let unknownOption = false
    const perms = permissionsForRun(input.projectId)
    // Only read ~/.claude/settings.json: if it forbids bypassPermissions, it stays with the prompt via Leitstand
    let permArgs = perms ? claudePermissionArgs(perms, !readClaudeUserSettings()?.bypassDisabled) : undefined
    // Worktree: also load skills/commands from the project folder, copy ignored local settings
    const projectDir = claudeWorktreeProjectDir(projectPathOf(input.projectId), input)
    if (projectDir) {
      try {
        syncIgnoredClaudeFiles(projectDir, input.location.cwd)
      } catch {
        /* the copy is a help, not a must */
      }
      permArgs = { ...permArgs, allowedTools: permArgs?.allowedTools ?? [], disallowedTools: permArgs?.disallowedTools ?? [], addDirs: [...new Set([...(permArgs?.addDirs ?? []), projectDir])] }
    }
    const skillsDir = input.location.kind === 'local' ? claudeSkillsDir(input.skills) : null
    if (skillsDir) permArgs = { ...permArgs, allowedTools: permArgs?.allowedTools ?? [], disallowedTools: permArgs?.disallowedTools ?? [], addDirs: [...new Set([...(permArgs?.addDirs ?? []), skillsDir])] }
    let cfgDir: string | null = null
    let cfgPath: string | undefined
    if (claudeNeedsMcpConfig(input)) {
      cfgDir = mkdtempSync(join(tmpdir(), 'leitstand-mcp-'))
      cfgPath = join(cfgDir, 'mcp.json')
      writeFileSync(cfgPath, claudeMcpConfig(input), { mode: 0o600 })
    }
    const cleanup = () => {
      if (cfgDir) rmSync(cfgDir, { recursive: true, force: true })
      cfgDir = null
      // Only remove the links, never their target (rmSync doesn't follow links)
      if (skillsDir) rmSync(skillsDir, { recursive: true, force: true })
    }
    if (!streamInput) {
      // Fallback for older CLIs: as before the input stream – task as text, stdin closed afterwards, no inject
      const legacy = spawnJsonlRun({
        label: 'Claude Code',
        cmd: bin,
        args: buildClaudeArgs(input, this.opts.extraArgs, cfgPath, permArgs, false),
        cwd: input.location.cwd,
        location: input.location,
        env: { MCP_TOOL_TIMEOUT: CLAUDE_MCP_TOOL_TIMEOUT, ...killGuardEnv(input), ...accountEnv('claude-code', input.account), ...input.env },
        stdin: input.prompt,
        onJson: (o) => parser.parse(o),
        onClose: () => {
          cleanup()
          return []
        }
      })
      return { run: { events: legacy.events, pid: legacy.pid, stop: () => legacy.stop() }, unknownOption: () => false }
    }
    run = spawnJsonlRun({
      label: 'Claude Code',
      cmd: bin,
      args: buildClaudeArgs(input, this.opts.extraArgs, cfgPath, permArgs, true),
      cwd: input.location.cwd,
      location: input.location,
      // decision_request/permission_request block until the user answers → MCP timeout set to 24 h
      env: { MCP_TOOL_TIMEOUT: CLAUDE_MCP_TOOL_TIMEOUT, ...killGuardEnv(input), ...accountEnv('claude-code', input.account), ...input.env },
      // Input stream stays open until the result arrives (messages during the run)
      keepStdinOpen: true,
      ...(warm ? { deferStdin: true } : { stdin: tracker.line(input.prompt, true) }),
      onJson: (o) => {
        sawJson = true
        const evs = [...tracker.onJson(o), ...parser.parse(o)]
        // Turn over: close the input stream. The CLI still processes lines already written (new turn), then it exits.
        // Messages arriving later are delivered by the thread manager with a new run.
        if (o.type === 'result') run?.endInput()
        return evs
      },
      onClose: (code, tail, sawResult) => {
        cleanup()
        // Older CLI: rejects the input stream options before outputting anything → remember the location, caller restarts
        if (!sawJson && code !== 0 && code !== null && isUnknownStreamOptionError(tail)) {
          unknownOption = true
          this.legacyCli.add(this.cliKey(input.location))
          return []
        }
        return tracker.onClose(code, sawResult)
      }
    })
    const r = run
    return {
      run: {
        events: r.events,
        pid: r.pid,
        stop: () => r.stop(),
        ...(r.send ? { send: (line: string) => r.send!(tracker.initialLine(line)), alive: r.alive } : {}),
        inject: (text: string) => (r.inputOpen() ? r.writeInput(tracker.line(text, false)) : false)
      },
      unknownOption: () => unknownOption
    }
  }

  /** Short answer without tools; runs in an empty temp folder that is deleted afterwards */
  sample(input: SampleInput): HarnessRun {
    const parser = new ClaudeStreamParser(input.account?.id)
    const dir = mkdtempSync(join(tmpdir(), 'alraune-ask-'))
    return spawnJsonlRun({
      label: 'Claude Code',
      cmd: this.bin() ?? 'claude',
      args: buildClaudeSampleArgs(input),
      cwd: dir,
      location: { kind: 'local', cwd: dir },
      env: accountEnv('claude-code', input.account),
      stdin: input.prompt,
      onJson: (o) => parser.parse(o),
      onClose: () => {
        rmSync(dir, { recursive: true, force: true })
        return []
      }
    })
  }

  /** Coordinator run: Leitstand MCP plus enabled connectors (read-only via the proxy), no project permissions. */
  private startCoordinator(raw: HarnessRunInput, warm = false): HarnessRun {
    const input = { ...raw, extraMcp: coordinatorExtraMcp(raw) }
    const parser = new ClaudeStreamParser(input.account?.id)
    const skillsDir = claudeSkillsDir(input.skills)
    let cfgDir: string | null = null
    let cfgPath: string | undefined
    if (input.mcp?.url) {
      cfgDir = mkdtempSync(join(tmpdir(), 'leitstand-mcp-'))
      cfgPath = join(cfgDir, 'mcp.json')
      // Connectors: only the enabled ones, via the proxy (which only lets read-only tools through in the coordinator)
      writeFileSync(cfgPath, claudeMcpConfig(input), { mode: 0o600 })
    }
    return spawnJsonlRun({
      label: 'Claude Code',
      cmd: this.bin() ?? 'claude',
      args: buildClaudeCoordinatorArgs(input, cfgPath, warm, skillsDir),
      cwd: input.location.cwd,
      location: input.location,
      env: { MCP_TOOL_TIMEOUT: CLAUDE_MCP_TOOL_TIMEOUT, ...killGuardEnv(input), ...accountEnv('claude-code', input.account), ...input.env },
      ...(warm ? { deferStdin: true } : { stdin: input.prompt }),
      onJson: (o) => parser.parse(o),
      onClose: () => {
        if (cfgDir) rmSync(cfgDir, { recursive: true, force: true })
        cfgDir = null
        if (skillsDir) rmSync(skillsDir, { recursive: true, force: true })
        return []
      }
    })
  }
}
