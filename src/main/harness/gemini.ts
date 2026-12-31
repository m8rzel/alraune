// Adapter for the Gemini CLI: `gemini --prompt=… --output-format stream-json`.
// NOT checked locally (Gemini CLI is not installed on this Mac) – built according to the official docs
// (geminicli.com/docs, "Headless mode"): JSONL events init, message, tool_use, tool_result, error, result.
// MCP servers: Gemini only reads them from settings.json. We create our own settings file for that and
// point to it via GEMINI_CLI_SYSTEM_SETTINGS_PATH (without changing the user's settings).
// The user's own MCP servers (~/.gemini/settings.json, <project>/.gemini/settings.json, extensions) stay active:
// Gemini merges mcpServers of all levels (mergeStrategy shallow_merge, checked in bundle 0.74.1). Therefore in
// normal runs NO --allowed-mcp-server-names (that would only allow our servers and also bypass mcp.excluded);
// blocked connectors go into mcp.excluded instead. The previous system settings (the file
// GEMINI_CLI_SYSTEM_SETTINGS_PATH otherwise points to) are taken over into our file, the system defaults
// (system-defaults.json) continue to be read from the old location via GEMINI_CLI_SYSTEM_DEFAULTS_PATH.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { HarnessInfo } from '@shared/types'
import type { McpServerSpec } from '@shared/api/hub'
import type { ProjectPermissions } from '@shared/api/phase2'
import { MCP_SERVER_NAME } from '../mcp/endpoint'
import { parseJsonc } from '../hub/toml-lite'
import { splitMcpToolName } from '@shared/connector-policy'
import { connectorServerPolicy, geminiConnectorConfig, geminiPermissionArgs, geminiReadonlyPolicy } from '../permissions/harness-args'
import { geminiKillGuardPolicy, killGuardEnv } from '../permissions/kill-guard'
import { permissionsForRun } from '../permissions/store'
import { isCoordinatorRun, type HarnessAdapter, type HarnessEvent, type HarnessRun, type HarnessRunInput } from './types'
import { changedFileOf, extractVersion, findBinary, promptWithContext, runQuiet, spawnJsonlRun, summarizeToolUse, toolOutputImages, toolOutputText, withImages } from './util'
import { t as tr } from '@shared/i18n'

export function buildGeminiArgs(input: HarnessRunInput, perms?: ProjectPermissions | null, policyPath?: string): string[] {
  const prompt = promptWithContext(input.prompt, input.resumeSessionId ? (input.resumeContext ?? '') : input.systemContext, false)
  // Coordinator: approval mode "default" – in background mode Gemini then rejects everything that would need
  // confirmation (writing, shell); reading and the trusted Leitstand tools run.
  // Level "Frei": yolo (everything without asking); otherwise auto_edit (file changes automatic, shell only approved)
  const approval = isCoordinatorRun(input) ? 'default' : perms?.level === 'free' ? 'yolo' : 'auto_edit'
  const args = [`--prompt=${prompt}`, '--output-format', 'stream-json', '--approval-mode', approval, '--skip-trust']
  if (input.model) args.push('-m', input.model)
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  // Only the coordinator gets exclusively our own servers (as with Codex/OpenCode); normal runs keep the
  // user's MCP servers (see header comment)
  const servers = Object.keys(geminiLeitstandServers(input, perms))
  if (isCoordinatorRun(input) && servers.length) args.push('--allowed-mcp-server-names', ...servers)
  // Project permissions: Gemini can't ask in background mode → only allow list and additional folders
  if (perms) args.push(...geminiPermissionArgs(perms))
  // Policy file: lock against mass killing; "Frei im Arbeitsordner" also read-only commands (also in pipes)
  if (policyPath) args.push('--policy', policyPath)
  // Skills of the Leitstand library: make folders readable (the overview is in the system context)
  const skillDirs = [...new Set((input.skills ?? []).map((s) => s.dir))]
  if (skillDirs.length && input.location.kind === 'local') args.push('--include-directories', skillDirs.join(','))
  return args
}

/** Connectors (extraMcp) as Gemini mcpServers (end up in the 0600 settings file, not in the arguments). */
export function geminiExtraMcpServers(extra: McpServerSpec[] = [], perms?: ProjectPermissions | null): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of extra) {
    if (c.name === MCP_SERVER_NAME) continue
    // Connector permissions (see geminiConnectorConfig): rejected → omit, allowed → trust
    const pol = geminiConnectorConfig(connectorServerPolicy(perms, c.name))
    if (!pol) continue
    if (c.transport === 'http' && c.url) out[c.name] = { httpUrl: c.url, ...(c.headers && Object.keys(c.headers).length ? { headers: c.headers } : {}), ...pol }
    else if (c.transport === 'stdio' && c.command) out[c.name] = { command: c.command, args: c.args ?? [], ...(c.env && Object.keys(c.env).length ? { env: c.env } : {}), ...pol }
  }
  return out
}

/** The servers Leitstand passes along itself (connectors + Leitstand MCP). */
function geminiLeitstandServers(input: HarnessRunInput, perms?: ProjectPermissions | null): Record<string, unknown> {
  const servers = geminiExtraMcpServers(input.extraMcp, perms)
  if (input.mcp?.url) servers[MCP_SERVER_NAME] = { httpUrl: input.mcp.url, headers: { Authorization: `Bearer ${input.mcp.token}` }, trust: true }
  return servers
}

/** Fully blocked servers (mcp__<server> rejected, no tool individually allowed) → mcp.excluded; also hits the user's servers of the same name. */
export function geminiExcludedServers(perms?: ProjectPermissions | null): string[] {
  const out: string[] = []
  for (const t of perms?.denyTools ?? []) {
    const m = splitMcpToolName(t)
    if (!m || m.tool || m.server === MCP_SERVER_NAME) continue
    if ((perms?.allowTools ?? []).some((a) => a.startsWith(`mcp__${m.server}__`))) continue
    out.push(m.server)
  }
  return [...new Set(out)]
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Content of our system settings file. base = previous system settings (preserved; our servers
 * take precedence for the same name, mcp.excluded is extended).
 */
export function geminiSettings(input: HarnessRunInput, perms?: ProjectPermissions | null, base: Record<string, unknown> | null = null): Record<string, unknown> {
  const servers = geminiLeitstandServers(input, perms)
  const out: Record<string, unknown> = { ...(base ?? {}), mcpServers: { ...(isObj(base?.mcpServers) ? base.mcpServers : {}), ...servers } }
  const prevMcp = isObj(base?.mcp) ? base.mcp : null
  const prevExcluded = Array.isArray(prevMcp?.excluded) ? (prevMcp.excluded as unknown[]).filter((x): x is string => typeof x === 'string') : []
  const excluded = [...new Set([...prevExcluded, ...(isCoordinatorRun(input) ? [] : geminiExcludedServers(perms))])]
  if (prevMcp || excluded.length) out.mcp = { ...(prevMcp ?? {}), ...(excluded.length ? { excluded } : {}) }
  return out
}

/** File Gemini reads as system settings without our redirect (like getSystemSettingsPath in the CLI). */
export function geminiSystemSettingsPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.GEMINI_CLI_SYSTEM_SETTINGS_PATH) return env.GEMINI_CLI_SYSTEM_SETTINGS_PATH
  if (platform === 'darwin') return '/Library/Application Support/GeminiCli/settings.json'
  if (platform === 'win32') return 'C:\\ProgramData\\gemini-cli\\settings.json'
  return '/etc/gemini-cli/settings.json'
}

/** System defaults: Gemini otherwise looks for them next to the system settings file – i.e. in our temp folder. */
export function geminiSystemDefaultsPath(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH || join(dirname(geminiSystemSettingsPath(env, platform)), 'system-defaults.json')
}

/** Read previous system settings; missing/broken → null (never throw, never log content). */
export function readGeminiSystemSettings(path: string): Record<string, unknown> | null {
  try {
    if (!existsSync(path)) return null
    const j = parseJsonc(readFileSync(path, 'utf8'))
    return isObj(j) ? j : null
  } catch {
    return null
  }
}

export class GeminiStreamParser {
  parse(o: Record<string, any>): HarnessEvent[] {
    const out: HarnessEvent[] = []
    switch (o.type) {
      case 'init':
        if (typeof o.session_id === 'string') out.push({ type: 'session', sessionId: o.session_id })
        break
      case 'message':
        if (o.role === 'assistant' && typeof o.content === 'string' && o.content.length)
          out.push({ type: 'text', text: o.content, partial: o.delta === true })
        break
      case 'tool_use': {
        const name = String(o.tool_name ?? 'tool')
        const input = o.parameters ?? {}
        out.push({ type: 'tool_use', id: String(o.tool_id ?? ''), name, input, summary: summarizeToolUse(name, input) })
        const f = changedFileOf(name, input)
        if (f) out.push({ type: 'file_changed', path: f })
        break
      }
      case 'tool_result':
        out.push(
          withImages(
            {
              type: 'tool_result',
              id: String(o.tool_id ?? ''),
              output: o.status === 'error' ? String(o.error?.message ?? toolOutputText(o.output)) : toolOutputText(o.output),
              isError: o.status === 'error'
            },
            o.status === 'error' ? [] : toolOutputImages(o.output)
          )
        )
        break
      case 'error': {
        const msg = String(o.message ?? tr('Error'))
        if (/quota|rate limit|resource_exhausted/i.test(msg)) out.push({ type: 'limit', message: msg })
        else if (o.severity !== 'warning') out.push({ type: 'error', message: msg })
        break
      }
      case 'result': {
        const isError = o.status !== undefined && o.status !== 'success'
        const msg = isError ? String(o.error?.message ?? tr('Gemini run failed')) : ''
        if (isError && /quota|rate limit|resource_exhausted/i.test(msg)) out.push({ type: 'limit', message: msg })
        out.push({ type: 'result', text: msg, isError, durationMs: typeof o.stats?.duration_ms === 'number' ? o.stats.duration_ms : undefined })
        break
      }
    }
    return out
  }
}

export class GeminiAdapter implements HarnessAdapter {
  readonly id = 'gemini' as const
  constructor(private opts: { binary?: string } = {}) {}
  private bin(): string | null {
    return this.opts.binary ?? findBinary('gemini')
  }

  async detect(): Promise<HarnessInfo> {
    const info: HarnessInfo = {
      id: 'gemini',
      label: 'Gemini CLI',
      installed: false,
      binaryPath: null,
      version: null,
      loggedIn: null,
      plan: null,
      status: 'not_installed',
      detail: tr('gemini not found (e.g. `npm i -g @google/gemini-cli`)'),
      models: ['gemini-2.5-pro', 'gemini-2.5-flash']
    }
    const bin = this.bin()
    if (!bin) return info
    info.installed = true
    info.binaryPath = bin
    const v = await runQuiet(bin, ['--version'])
    info.version = v ? extractVersion(v.stdout) : null
    const oauth = existsSync(join(homedir(), '.gemini', 'oauth_creds.json'))
    const key = !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY)
    info.loggedIn = oauth || key
    info.plan = oauth ? tr('Google account') : key ? tr('API key') : null
    info.status = info.loggedIn ? 'connected' : 'not_logged_in'
    info.detail = info.loggedIn ? null : tr('Not signed in – start `gemini` in the terminal and sign in')
    return info
  }

  start(runInput: HarnessRunInput): HarnessRun {
    const parser = new GeminiStreamParser()
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-gemini-'))
    const settingsPath = join(dir, 'settings.json')
    const coordinator = isCoordinatorRun(runInput)
    const input = coordinator ? { ...runInput, extraMcp: [] } : runInput
    const perms = coordinator ? null : permissionsForRun(input.projectId)
    // Local only: take over this machine's previous system settings (at remote locations their own apply)
    const local = input.location.kind === 'local'
    const base = local ? readGeminiSystemSettings(geminiSystemSettingsPath()) : null
    writeFileSync(settingsPath, JSON.stringify(geminiSettings(input, perms, base)), { mode: 0o600 })
    const policyPath = join(dir, 'leitstand-policy.toml')
    writeFileSync(policyPath, [local ? geminiReadonlyPolicy(perms) : null, geminiKillGuardPolicy()].filter(Boolean).join('\n'), { mode: 0o600 })
    return spawnJsonlRun({
      label: 'Gemini CLI',
      cmd: this.bin() ?? 'gemini',
      args: buildGeminiArgs(input, perms, policyPath),
      cwd: input.location.cwd,
      location: input.location,
      env: { ...killGuardEnv(input), ...input.env, GEMINI_CLI_SYSTEM_SETTINGS_PATH: settingsPath, ...(local ? { GEMINI_CLI_SYSTEM_DEFAULTS_PATH: geminiSystemDefaultsPath() } : {}) },
      onJson: (o) => parser.parse(o),
      onClose: () => {
        rmSync(dir, { recursive: true, force: true })
        return []
      }
    })
  }
}
