// Adapter for Grok Build, the official CLI from xAI: `grok --single=… --output-format streaming-json`.
// Arguments matched against `grok --help` 1.0.100; real error output ("Not signed in" as NDJSON error) checked, a run with an answer is still pending. Built according to the official docs
// (docs.grok.com/build/cli/headless-scripting and github.com/xai-org/grok-build, user-guide 02, 05, 07, 14, 22;
// Apache-2.0) and tested against a fake CLI (tests/harness-grok.test.ts).
// streaming-json: NDJSON with text, thought, tool_call, tool_call_update, usage, plan, available_commands,
// end (always last), error; unknown types are ignored.
// MCP: the Leitstand MCP comes as a plugin for exactly this process (`--plugin-dir`, Claude Code plugin format with
// .mcp.json; per CLI help "always trusted", MCP servers start without asking). `grok inspect` recognizes the format
// (checked with 1.0.100). The folder is in the temp directory (0700, file 0600) and is deleted after the run.
// The adapter still doesn't attach connectors.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProjectPermissions } from '@shared/api/phase2'
import type { HarnessInfo } from '@shared/types'
import { grokPermissionArgs } from '../permissions/harness-args'
import { GROK_KILL_DENY, grokKillGuardHooks, killGuardEnv } from '../permissions/kill-guard'
import { permissionsForRun } from '../permissions/store'
import { MCP_SERVER_NAME } from '../mcp/endpoint'
import { isCoordinatorRun, type HarnessAdapter, type HarnessEvent, type HarnessRun, type HarnessRunInput } from './types'
import { changedFileOf, extractVersion, findBinary, runQuiet, spawnJsonlRun, summarizeToolUse, toolOutputImages, toolOutputText, withImages } from './util'
import { PRODUCT_NAME } from '@shared/brand'
import { t as tr } from '@shared/i18n'

/**
 * Plugin folder for a run: lock against mass killing (hook) and, if available, the Leitstand MCP. null at remote locations
 * (planRemoteRun only transfers single files, no folder) and in the incognito chat (no shell there).
 */
export function writeGrokPlugin(input: Pick<HarnessRunInput, 'mcp' | 'location' | 'isolatedHome'>, base = tmpdir()): string | null {
  if (input.location.kind !== 'local' || (input.isolatedHome && !input.mcp?.url)) return null
  const root = mkdtempSync(join(base, 'leitstand-grok-'))
  const dir = join(root, MCP_SERVER_NAME)
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: MCP_SERVER_NAME, version: '1.0.0', description: `${PRODUCT_NAME}-Werkzeuge` }))
  mkdirSync(join(dir, 'hooks'))
  writeFileSync(join(dir, 'hooks', 'hooks.json'), JSON.stringify(grokKillGuardHooks()))
  if (!input.mcp?.url) return dir
  const mcp = { mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url: input.mcp.url, headers: { Authorization: `Bearer ${input.mcp.token}` } } } }
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify(mcp), { mode: 0o600 })
  return dir
}

/** New session with a fixed ID (`--session-id`) so Leitstand knows it even if aborted before the end event. */
export function buildGrokArgs(input: HarnessRunInput, perms?: ProjectPermissions | null, newSessionId?: string | null, pluginDir?: string | null): string[] {
  // "=" form: a task starting with "-" would otherwise be read as an option
  const args = [`--single=${input.prompt}`, '--output-format', 'streaming-json', '--cwd', input.location.cwd, '--no-auto-update']
  if (input.model) args.push('-m', input.model)
  if (input.effort) args.push('--reasoning-effort', input.effort)
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  else if (newSessionId) args.push('--session-id', newSessionId)
  // Context as own system rules instead of in the task (Grok has --rules for that); again on resume, costs nothing
  if (input.systemContext.trim()) args.push(`--rules=${input.systemContext.trim()}`)
  if (pluginDir) args.push('--plugin-dir', pluginDir)
  if (input.isolatedHome) args.push('--no-memory', '--no-subagents', '--tools', GROK_ISOLATED_TOOLS.join(','))
  const withMcp = !!pluginDir && !!input.mcp?.url
  if (isCoordinatorRun(input)) args.push(...grokCoordinatorPermissionArgs(withMcp))
  else args.push(...GROK_KILL_DENY, ...grokPermissionArgs(perms ?? null, withMcp, (input.skills ?? []).map((s) => s.dir)))
  return args
}

/** Coordinator: nothing without approval (dontAsk); reading, web and the Leitstand tools are allowed; writing and shell blocked. */
export function grokCoordinatorPermissionArgs(withLeitstandMcp: boolean): string[] {
  const allow = ['Read', 'WebFetch', 'WebSearch', ...(withLeitstandMcp ? ['MCPTool(leitstand__*)'] : [])]
  const args = ['--permission-mode', 'dontAsk']
  for (const a of allow) args.push('--allow', a)
  for (const d of ['Edit', 'Write', 'Bash']) args.push('--deny', d)
  return args
}

// Assumption: the format of limit/rate-limit errors is not documented. Error texts with these keywords
// count as a limit (routing then falls back to another harness).
const LIMIT_RE = /rate.?limit|quota|\b429\b|too many requests|usage limit/i

/** ACP content (content[]) of a tool call to text: text blocks, diffs as path. */
function grokContentText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map((c: any) => {
      if (!c || typeof c !== 'object') return ''
      if (c.type === 'content') return toolOutputText(c.content ? [c.content] : [])
      if (c.type === 'diff') return typeof c.path === 'string' ? `Diff: ${c.path}` : ''
      if (c.type === 'terminal') return ''
      return toolOutputText([c])
    })
    .filter(Boolean)
    .join('\n')
}

export class GrokStreamParser {
  private sessionAnnounced = false
  private toolKinds = new Map<string, string>()
  private finished = new Set<string>()
  private changed = new Set<string>()
  private planCount = 0
  /** An error event arrived (afterwards the process exits with code ≠ 0). */
  sawError = false

  /** newSessionId: ID assigned via --session-id, reported with the first event. */
  constructor(private newSessionId: string | null = null) {}

  private fileEvents(kind: string | undefined, name: string, input: unknown, locations: unknown): HarnessEvent[] {
    const out: HarnessEvent[] = []
    const paths: string[] = []
    // ACP tool kind "edit"/"delete"/"move": affected files are in locations[].path
    if ((kind === 'edit' || kind === 'delete' || kind === 'move') && Array.isArray(locations))
      for (const l of locations) if (l && typeof l.path === 'string') paths.push(l.path)
    const f = changedFileOf(name, input)
    if (f) paths.push(f)
    for (const p of paths) {
      if (this.changed.has(p)) continue
      this.changed.add(p)
      out.push({ type: 'file_changed', path: p })
    }
    return out
  }

  private toolResult(id: string, o: Record<string, any>): HarnessEvent[] {
    if (this.finished.has(id)) return []
    this.finished.add(id)
    const fromContent = grokContentText(o.content)
    const output = fromContent || (o.rawOutput !== undefined ? toolOutputText(o.rawOutput) : '')
    // ACP content: {type:'content', content:{type:'image', data, mimeType}}
    const blocks = Array.isArray(o.content) ? o.content.map((c: any) => (c?.type === 'content' ? c.content : c)) : []
    return [withImages({ type: 'tool_result' as const, id, output, isError: o.status === 'failed' }, toolOutputImages(blocks))]
  }

  parse(o: Record<string, any>): HarnessEvent[] {
    const out: HarnessEvent[] = []
    // Only report once the session is really running (an error as the first event, e.g. "Couldn't start session", doesn't count)
    if (this.newSessionId && !this.sessionAnnounced && o.type !== 'error') {
      this.sessionAnnounced = true
      out.push({ type: 'session', sessionId: this.newSessionId })
    }
    switch (o.type) {
      case 'text':
        // Pieces of an answer, concatenated
        if (typeof o.data === 'string' && o.data.length) out.push({ type: 'text', text: o.data, partial: true })
        break
      case 'tool_call': {
        const id = String(o.toolCallId ?? '')
        const name = String(o.toolName ?? o.title ?? o.kind ?? 'tool')
        const input = o.rawInput ?? {}
        if (typeof o.kind === 'string') this.toolKinds.set(id, o.kind)
        let summary = summarizeToolUse(name, input)
        if (summary === name && typeof o.title === 'string' && o.title.trim()) summary = o.title.trim()
        out.push({ type: 'tool_use', id, name, input, summary })
        out.push(...this.fileEvents(o.kind, name, input, o.locations))
        if (o.status === 'completed' || o.status === 'failed') out.push(...this.toolResult(id, o))
        break
      }
      case 'tool_call_update': {
        const id = String(o.toolCallId ?? '')
        out.push(...this.fileEvents(this.toolKinds.get(id), '', null, o.locations))
        if (o.status === 'completed' || o.status === 'failed') out.push(...this.toolResult(id, o))
        break
      }
      case 'plan': {
        // The CLI's plan → checklist in the thread (ThreadManager recognizes write_todos)
        if (!Array.isArray(o.entries)) break
        const todos = o.entries
          .filter((e: any) => e && typeof e.content === 'string')
          .map((e: any) => ({ content: e.content, status: e.status }))
        out.push({ type: 'tool_use', id: `grok-plan-${++this.planCount}`, name: 'write_todos', input: { todos }, summary: tr('Updates the checklist') })
        break
      }
      case 'error': {
        this.sawError = true
        const raw = String(o.message ?? tr('Grok error'))
        const msg = /not signed in/i.test(raw) ? tr('Grok is no longer signed in – run `grok login` in the terminal, then send again.') : raw
        out.push(LIMIT_RE.test(msg) ? { type: 'limit', message: msg } : { type: 'error', message: msg })
        break
      }
      case 'max_turns_reached':
        out.push({ type: 'error', message: tr('Grok: maximum number of turns reached') })
        break
      case 'end': {
        if (typeof o.sessionId === 'string' && o.sessionId && o.sessionId !== this.newSessionId) out.push({ type: 'session', sessionId: o.sessionId })
        const refusal = o.stopReason === 'refusal'
        const isError = this.sawError || refusal
        const u = o.usage && typeof o.usage === 'object' ? o.usage : {}
        out.push({
          type: 'result',
          text: refusal ? tr('Grok declined the request.') : '',
          isError,
          costUsd: typeof o.total_cost_usd === 'number' ? o.total_cost_usd : undefined,
          inputTokens: typeof u.input_tokens === 'number' ? u.input_tokens : undefined,
          outputTokens: typeof u.output_tokens === 'number' ? u.output_tokens : undefined
        })
        break
      }
      // thought, usage, available_commands, auto_compact_* and unknown: show nothing
    }
    return out
  }
}

/** true if the login file exists and has at least one entry (only the keys count). */
export function grokAuthHasEntry(file: string): boolean {
  if (!existsSync(file)) return false
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'))
    return !!d && typeof d === 'object' && Object.keys(d).length > 0
  } catch {
    return true // unknown format: rather assume "signed in", otherwise the run reports it
  }
}

/** Folder of the Grok configuration (GROK_HOME, otherwise ~/.grok). */
export function grokHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.GROK_HOME || join(homedir(), '.grok')
}

/** Built-in tools in the incognito chat (without e.g. send_feedback, images, schedules). Grok keeps search_tool/use_tool for MCP, here without a server. */
export const GROK_ISOLATED_TOOLS = ['read_file', 'list_dir', 'grep', 'web_search', 'web_fetch']

/**
 * Environment for a run without user configuration (incognito chat). Verified with Grok 1.0.100
 * (tests/grok-isolation-real.test.ts): without it, Grok starts MCP servers from ~/.grok, ~/.claude.json
 * and ~/.cursor even in read-only mode, hooks from ~/.grok and ~/.claude, both from plugins, and reads skills and rules, also from ~/.agents.
 * - Own HOME and GROK_HOME: none of it is found, history and logs stay in the throwaway folder.
 * - GROK_AUTH_PATH: sign-in stays in its place; a token refresh writes there, no copy.
 * - GROK_MANAGED_MCP*: connectors of the xAI account; xAI enables those from the server side, independent of HOME.
 * - Telemetry off: an opt-out in the user's own config.toml isn't read here after all.
 */
export function grokIsolationEnv(home: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {
    HOME: home,
    GROK_HOME: join(home, '.grok'),
    GROK_AUTH_PATH: env.GROK_AUTH_PATH || join(grokHome(env), 'auth.json'),
    GROK_CONFIG: '{}', // trumps a GROK_CONFIG_PATH from the environment
    GROK_MANAGED_MCPS_ENABLED: 'false',
    GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED: 'false',
    GROK_SHARED_DAEMON: '0',
    GROK_LOG_FILE: join(home, '.grok', 'grok.log'), // otherwise an inherited value would write outside the throwaway folder
    GROK_EXTERNAL_OTEL: '0',
    GROK_TELEMETRY_ENABLED: 'false',
    GROK_TELEMETRY_TRACE_UPLOAD: 'false',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1'
  }
  // Second safeguard in case a later version doesn't determine the user directory via HOME
  for (const vendor of ['CLAUDE', 'CURSOR']) for (const cell of ['SKILLS', 'RULES', 'AGENTS', 'MCPS', 'HOOKS']) out[`GROK_${vendor}_${cell}_ENABLED`] = 'false'
  return out
}

export class GrokAdapter implements HarnessAdapter {
  readonly id = 'grok' as const
  constructor(private opts: { binary?: string } = {}) {}
  private bin(): string | null {
    return this.opts.binary ?? findBinary('grok')
  }

  async detect(): Promise<HarnessInfo> {
    const info: HarnessInfo = {
      id: 'grok',
      label: 'Grok Build',
      installed: false,
      binaryPath: null,
      version: null,
      loggedIn: null,
      plan: null,
      status: 'not_installed',
      detail: tr('grok not found (installation: `curl -fsSL https://x.ai/cli/install.sh | bash`)'),
      models: ['grok-4.6']
    }
    const bin = this.bin()
    if (!bin) return info
    info.installed = true
    info.binaryPath = bin
    const v = await runQuiet(bin, ['--version'])
    info.version = v ? extractVersion(v.stdout) : null
    // Assumption: Grok has no documented status command. Signed in = auth.json with at least one entry or XAI_API_KEY.
    // After an expired login Grok empties the file itself to "{}" – therefore only the entries count; the values are not evaluated, stored or logged.
    const oauth = grokAuthHasEntry(join(grokHome(), 'auth.json'))
    const key = !!process.env.XAI_API_KEY
    info.loggedIn = oauth || key
    info.plan = oauth ? 'xAI-Konto' : key ? 'API-Key' : null
    info.status = info.loggedIn ? 'connected' : 'not_logged_in'
    info.detail = info.loggedIn
      ? tr('Sign-in only detected from the login file (Grok has no status command) – an expired login only shows up during a run')
      : tr('Not signed in – run `grok login` in the terminal')
    return info
  }

  start(input: HarnessRunInput): HarnessRun {
    const newSessionId = input.resumeSessionId ? null : randomUUID()
    const parser = new GrokStreamParser(newSessionId)
    const perms = isCoordinatorRun(input) ? null : permissionsForRun(input.projectId)
    const pluginDir = writeGrokPlugin(input)
    if (input.isolatedHome) mkdirSync(join(input.isolatedHome, '.grok'), { recursive: true, mode: 0o700 })
    const cleanup = () => {
      if (pluginDir) rmSync(join(pluginDir, '..'), { recursive: true, force: true })
    }
    return spawnJsonlRun({
      label: 'Grok Build',
      cmd: this.bin() ?? 'grok',
      args: buildGrokArgs(input, perms, newSessionId, pluginDir),
      cwd: input.location.cwd,
      location: input.location,
      env: { ...killGuardEnv(input), ...input.env, ...(input.isolatedHome ? grokIsolationEnv(input.isolatedHome) : {}), GROK_DISABLE_AUTOUPDATER: '1' },
      onJson: (o) => parser.parse(o),
      // error event without end: the error message is already there, no second "beendet mit Code 1"
      onClose: (_code, _tail, sawResult) => {
        cleanup()
        return parser.sawError && !sawResult ? [{ type: 'result', text: '', isError: true }] : []
      }
    })
  }
}
