// Adapter for the Codex CLI: `codex exec --json` (JSONL events), resume with `codex exec resume <id>`.
// Checked live with codex 0.178.0 (tests/harness-codex-live.test.ts: run and resume); built according to the official docs
// (developers.openai.com/codex, "Non-interactive mode"): events thread.started, turn.started/completed/failed,
// item.started/updated/completed with item.type agent_message, reasoning, command_execution, file_change,
// mcp_tool_call, web_search, todo_list, error.
import { imagePathsOf } from '@shared/attachments'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HarnessInfo } from '@shared/types'
import { MAIN_ACCOUNT } from '@shared/api/harness-accounts'
import type { McpServerSpec } from '@shared/api/hub'
import type { ProjectPermissions } from '@shared/api/phase2'
import { MCP_SERVER_NAME } from '../mcp/endpoint'
import { codexConnectorConfig, codexPermissionArgs, connectorServerPolicy } from '../permissions/harness-args'
import { permissionsForRun } from '../permissions/store'
import { reportUsage } from '../quota/sink'
import { noteRemoteLoginFailure } from '../locations/remote-harness'
import { accountEnv, codexCredentialArgs, mainDir, noteCodexSession, type RunAccount } from './accounts'
import { coordinatorExtraMcp, isCoordinatorRun, type HarnessAdapter, type HarnessEvent, type HarnessRun, type HarnessRunInput } from './types'
import { extractVersion, findBinary, promptWithContext, runQuiet, spawnJsonlRun, summarizeToolUse, toolOutputImages, toolOutputText, withImages } from './util'
import { t as tr } from '@shared/i18n'

const TOKEN_ENV = 'LEITSTAND_MCP_TOKEN'
const tomlStr = (s: string) => JSON.stringify(s) // TOML basic strings are compatible with JSON strings

/** Visible models from the Codex CLI's model cache (names only, read-only). */
export function codexListedModels(codexHome: string): string[] {
  try {
    const d = JSON.parse(readFileSync(join(codexHome, 'models_cache.json'), 'utf8')) as { models?: Array<{ slug?: string; visibility?: string }> }
    return (d.models ?? []).filter((m) => m.slug && m.visibility === 'list').map((m) => m.slug!)
  } catch {
    return []
  }
}

/**
 * Without an explicit model, Codex takes the one from ~/.codex/config.toml. If that isn't enabled for the subscription
 * (not in the visible model list), we take the first enabled one instead of aborting with an error.
 * If no model is set there, it stays with Codex's own default (null).
 * The regex takes the first `model =` line; a model only in a [profiles.x] block would wrongly match.
 */
export function codexFallbackModel(codexHome: string): string | null {
  const listed = codexListedModels(codexHome)
  if (!listed.length) return null
  let configured: string | null = null
  try {
    configured = /^\s*model\s*=\s*"([^"]+)"/m.exec(readFileSync(join(codexHome, 'config.toml'), 'utf8'))?.[1] ?? null
  } catch {
    /* no configuration */
  }
  return configured && !listed.includes(configured) ? listed[0] : null
}

// Codex filters names containing "SECRET" out of the environment of its shell commands (default exclusion *KEY*/*SECRET*/*TOKEN*
// in shell_environment_policy, checked in the 0.178.0 binary). Additionally codexSecretEnvArgs sets them to "" there.
// Names with - or _ get a short hash suffix, otherwise "a-b" and "a_b" would yield the same variable
const envName = (name: string, suffix: string) =>
  `LEITSTAND_MCP_SECRET_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}${/[^a-z0-9]/.test(name) ? '_' + createHash('sha256').update(name).digest('hex').slice(0, 6).toUpperCase() : ''}_${suffix}`

/** Variables that are never cleared (otherwise Codex's shell no longer finds programs or similar). */
const NEVER_CLEAR = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', 'TMPDIR', 'PWD', 'SSH_AUTH_SOCK', 'GPG_AGENT_INFO'])
/**
 * May the variable be cleared for the shell? All names from extra.env come from hub_connector_secrets
 * (stdio env, also harmlessly named ones like DATABASE_URL) or are LEITSTAND_MCP_SECRET_* – everything is cleared except
 * the variables without which the shell doesn't work.
 */
export const isClearableEnvName = (n: string) => !NEVER_CLEAR.has(n) && !/^LC_/.test(n)

/**
 * Clear secret variables for Codex's shell commands: `shell_environment_policy.set.NAME=""`.
 * Deliberately not `exclude=[…]`: that would replace a user's own exclude list and breaks Codex if
 * its configuration uses `filters` ("cannot mix filters with legacy exclude"). `set.NAME` only adds a key.
 * The MCP servers themselves keep getting their values from the Codex environment (env_http_headers, bearer_token_env_var, env_vars).
 */
export function codexSecretEnvArgs(names: string[]): string[] {
  return [...new Set(names)].filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) && isClearableEnvName(n)).flatMap((n) => ['-c', `shell_environment_policy.set.${n}=""`])
}
const tomlKey = (k: string) => JSON.stringify(k)

/**
 * Connectors (extraMcp) as Codex `-c mcp_servers.<name>.…`. Never secrets in the arguments:
 * headers via env_http_headers (value in an environment variable), stdio environment via env_vars (pass-through).
 */
export function codexExtraMcp(extra: McpServerSpec[] = [], perms?: ProjectPermissions | null): { args: string[]; env: Record<string, string> } {
  const args: string[] = []
  const env: Record<string, string> = {}
  for (const c of extra) {
    if (c.name === MCP_SERVER_NAME || !/^[a-z0-9_-]+$/.test(c.name)) continue
    // Connector permissions (see codexConnectorConfig): rejected → don't include at all
    const pol = codexConnectorConfig(connectorServerPolicy(perms, c.name))
    if (!pol) continue
    const k = `mcp_servers.${c.name}`
    const before = args.length
    if (c.transport === 'http' && c.url) {
      args.push('-c', `${k}.url=${tomlStr(c.url)}`)
      const hs = Object.entries(c.headers ?? {})
      if (hs.length) {
        const map = hs.map(([h, v], i) => {
          const n = envName(c.name, `H${i}`)
          env[n] = v
          return `${tomlKey(h)}=${tomlStr(n)}`
        })
        args.push('-c', `${k}.env_http_headers={${map.join(',')}}`)
      }
    } else if (c.transport === 'stdio' && c.command) {
      args.push('-c', `${k}.command=${tomlStr(c.command)}`)
      if (c.args?.length) args.push('-c', `${k}.args=[${c.args.map(tomlStr).join(',')}]`)
      const es = Object.entries(c.env ?? {}).filter(([n]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n))
      if (es.length) {
        for (const [n, v] of es) env[n] = v
        args.push('-c', `${k}.env_vars=[${es.map(([n]) => tomlStr(n)).join(',')}]`)
      }
    }
    if (args.length === before) continue
    // Without "approve", Codex (approval_policy=never) blocks every tool without readOnlyHint
    args.push('-c', `${k}.default_tools_approval_mode=${tomlStr(pol.defaultApproval)}`)
    if (pol.enabledTools) args.push('-c', `${k}.enabled_tools=[${pol.enabledTools.map(tomlStr).join(',')}]`)
    if (pol.disabledTools.length) args.push('-c', `${k}.disabled_tools=[${pol.disabledTools.map(tomlStr).join(',')}]`)
    if (pol.toolApprove.length) args.push('-c', `${k}.tools={${pol.toolApprove.map((t) => `${tomlKey(t)}={approval_mode="approve"}`).join(',')}}`)
  }
  return { args, env }
}

/** Codex reports some notices (e.g. shortened hook timeouts of its own plugins) as an error item although the run continues. */
export function isCodexNotice(msg: string): boolean {
  // "Model metadata for `x` not found. Defaulting to fallback metadata …" is a warning; the real error follows separately
  return /^\s*(warning:|clamping .*hook timeout|model metadata for .* not found\. defaulting to fallback)/i.test(msg)
}

/** Expired or missing sign-in (e.g. ChatGPT token not renewable) → German notice with the login command. */
const CODEX_AUTH_RE = /access token could not be refreshed|please log out and sign in again|not logged in to (codex|chatgpt)/i

export function codexAuthHint(msg: string): string {
  if (!CODEX_AUTH_RE.test(msg)) return msg
  return `${msg}\n${tr('Codex is no longer signed in at the work location – run `codex login` in the terminal there (for SSH on the target machine).')}`
}

/** Names of the MCP servers from the Codex configuration (read-only; [mcp_servers.<name>] or [mcp_servers."<name>"] – inline tables and '…' names aren't recognized). */
export function codexConfiguredMcpServers(toml: string): string[] {
  const names = new Set<string>()
  for (const m of toml.matchAll(/^\s*\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))(?:\]|\.)/gm)) names.add(m[1] ?? m[2])
  names.delete(MCP_SERVER_NAME)
  return [...names]
}

function codexConfigToml(codexHome: string): string {
  try {
    return readFileSync(join(codexHome, 'config.toml'), 'utf8')
  } catch {
    return '' // no configuration
  }
}

/**
 * Coordinator: connectors named like a user's own server in config.toml (e.g. taken over from Codex) get
 * their own key – otherwise the user's disabled entry would disable them too or Codex would merge both entries
 * (command + url).
 */
export function codexCoordinatorConnectors(extra: McpServerSpec[], codexHome = mainDir('codex')): McpServerSpec[] {
  const own = new Set(codexConfiguredMcpServers(codexConfigToml(codexHome)))
  const taken = new Set([...own, ...extra.map((c) => c.name)])
  return extra.map((c) => {
    if (!own.has(c.name)) return c
    // Fallback name that is taken neither by the user nor by another connector
    let name = `${c.name}-leitstand`
    for (let i = 2; taken.has(name); i++) name = `${c.name}-leitstand-${i}`
    taken.add(name)
    return { ...c, name }
  })
}

/**
 * Disables all of the user's MCP servers for the coordinator: those from config.toml via enabled=false, those from plugins
 * and apps via the feature switches (checked with `codex mcp list`; plugin servers can't be disabled individually).
 */
export function codexUserMcpOffArgs(codexHome = mainDir('codex')): string[] {
  const toml = codexConfigToml(codexHome)
  const args = ['-c', 'features.plugins=false', '-c', 'features.apps=false']
  for (const n of codexConfiguredMcpServers(toml)) args.push('-c', `mcp_servers.${/^[A-Za-z0-9_-]+$/.test(n) ? n : tomlStr(n)}.enabled=false`)
  return args
}

export function buildCodexArgs(input: HarnessRunInput, perms?: ProjectPermissions | null): string[] {
  const args = ['exec', '--json', '--skip-git-repo-check']
  if (input.account) args.push(...codexCredentialArgs())
  if (input.model) args.push('-m', input.model)
  // Docker: the container is the boundary. Codex's own sandbox (bwrap) needs namespaces that a container without
  // extra privileges doesn't have (confirmed with codex exec in the container) → no own sandbox there. Local and SSH: workspace-write.
  // Coordinator: read only (Codex sandbox read-only); its work runs via the Leitstand tools.
  // Level "Frei": without sandbox (Codex can't ask anyway)
  const sandbox = isCoordinatorRun(input) ? 'read-only' : input.location.kind === 'docker' || perms?.level === 'free' ? 'danger-full-access' : 'workspace-write'
  args.push('-c', `sandbox_mode="${sandbox}"`, '-c', 'approval_policy="never"')
  if (input.effort) args.push('-c', `model_reasoning_effort=${tomlStr(input.effort)}`)
  // Coordinator: the user's MCP servers off (the read-only sandbox doesn't apply to MCP calls) – only the Leitstand tools
  if (isCoordinatorRun(input)) args.push(...codexUserMcpOffArgs(input.account?.dir))
  // Project permissions, as far as Codex can map them without asking (write folders, network)
  if (perms) args.push(...codexPermissionArgs(perms))
  if (input.mcp?.url) {
    args.push('-c', `mcp_servers.${MCP_SERVER_NAME}.url=${tomlStr(input.mcp.url)}`)
    args.push('-c', `mcp_servers.${MCP_SERVER_NAME}.bearer_token_env_var=${tomlStr(TOKEN_ENV)}`)
    // Leitstand tools (checklist, decisions, browser) check their permissions themselves; without "approve" Codex blocks them
    args.push('-c', `mcp_servers.${MCP_SERVER_NAME}.default_tools_approval_mode="approve"`)
  }
  const extra = codexExtraMcp(input.extraMcp, perms)
  args.push(...extra.args)
  args.push(...codexSecretEnvArgs([...Object.keys(extra.env), ...(input.mcp?.url ? [TOKEN_ENV] : [])]))
  if (input.resumeSessionId) args.push('resume', input.resumeSessionId)
  // Pass attached images natively (local only, only existing files). `--image=` instead of `-i`: the option is variadic.
  if (input.location.kind === 'local') for (const img of imagePathsOf(input.prompt).filter((p) => existsSync(p))) args.push(`--image=${img}`)
  args.push('-') // Task from stdin
  return args
}

export class CodexJsonParser {
  constructor(private accountId?: string) {}
  private lastAgentText = ''
  private startedTools = new Set<string>()

  parse(o: Record<string, any>): HarnessEvent[] {
    const out: HarnessEvent[] = []
    switch (o.type) {
      case 'thread.started':
        if (typeof o.thread_id === 'string') out.push({ type: 'session', sessionId: o.thread_id })
        break
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        out.push(...this.item(o.item ?? {}, o.type))
        break
      case 'turn.completed': {
        let tokens: { inputTokens: number; outputTokens: number } | undefined
        if (o.usage && typeof o.usage === 'object') {
          tokens = {
            inputTokens: typeof o.usage.input_tokens === 'number' ? o.usage.input_tokens : 0,
            outputTokens: typeof o.usage.output_tokens === 'number' ? o.usage.output_tokens : 0
          }
          reportUsage('codex', tokens, this.accountId)
        }
        out.push({ type: 'result', text: this.lastAgentText, ...tokens })
        break
      }
      case 'turn.failed': {
        const msg = codexAuthHint(String(o.error?.message ?? tr('Codex run failed')))
        if (/usage limit|rate limit/i.test(msg)) out.push({ type: 'limit', message: msg })
        out.push({ type: 'result', text: msg, isError: true })
        break
      }
      case 'error': {
        const msg = codexAuthHint(String(o.message ?? o.error?.message ?? tr('Error')))
        if (/usage limit|rate limit/i.test(msg)) out.push({ type: 'limit', message: msg })
        else if (!isCodexNotice(msg)) out.push({ type: 'error', message: msg })
        break
      }
    }
    return out
  }

  private item(it: Record<string, any>, phase: string): HarnessEvent[] {
    const out: HarnessEvent[] = []
    const id = String(it.id ?? '')
    const done = phase === 'item.completed'
    const useOnce = (name: string, input: unknown, summary?: string) => {
      if (this.startedTools.has(id)) return
      this.startedTools.add(id)
      out.push({ type: 'tool_use', id, name, input, summary: summary ?? summarizeToolUse(name, input) })
    }
    switch (it.type) {
      case 'agent_message':
        if (done && typeof it.text === 'string') {
          this.lastAgentText = it.text
          out.push({ type: 'text', text: it.text })
        }
        break
      case 'command_execution':
        useOnce('shell', { command: it.command })
        if (done)
          out.push({ type: 'tool_result', id, output: String(it.aggregated_output ?? ''), isError: typeof it.exit_code === 'number' ? it.exit_code !== 0 : it.status === 'failed' })
        break
      case 'file_change': {
        const changes: Array<{ path: string; kind?: string }> = Array.isArray(it.changes) ? it.changes : []
        if (done) {
          const names = changes.map((c) => c.path.split('/').pop()).join(', ')
          useOnce('apply_patch', { changes }, names ? tr('Edits {file}', { file: names }) : tr('Edits files'))
          for (const c of changes) out.push({ type: 'file_changed', path: c.path })
          out.push({ type: 'tool_result', id, output: changes.map((c) => `${c.kind ?? 'update'} ${c.path}`).join('\n'), isError: it.status === 'failed' })
        }
        break
      }
      case 'mcp_tool_call': {
        const name = `mcp__${it.server ?? 'mcp'}__${it.tool ?? 'tool'}`
        useOnce(name, it.arguments ?? {})
        if (done) {
          // MCP result: text of the blocks; images separately (never as Base64 in the text)
          const output = it.error?.message ?? (it.result ? toolOutputText(it.result.content ?? it.result) : '')
          out.push(withImages({ type: 'tool_result', id, output: String(output), isError: it.status === 'failed' || !!it.error }, it.result ? toolOutputImages(it.result.content ?? it.result) : []))
        }
        break
      }
      case 'web_search':
        useOnce('web_search', { query: it.query })
        // Report completion (without text): otherwise the step would stay open and a waiting message would only arrive at the end
        if (done) out.push({ type: 'tool_result', id, output: '' })
        break
      case 'todo_list':
        // Continuously updated list → report as a checklist tool (the ThreadManager takes it over)
        out.push({ type: 'tool_use', id: `${id}:${phase}`, name: 'todo_list', input: { items: it.items ?? [] }, summary: tr('Updates the checklist') })
        break
      case 'error':
        if (typeof it.message === 'string' && !isCodexNotice(it.message)) out.push({ type: 'error', message: it.message })
        break
    }
    return out
  }
}

export class CodexAdapter implements HarnessAdapter {
  readonly id = 'codex' as const
  /**
   * Messages during the run: interrupt after the tool step and resume with `codex exec resume`.
   * `codex exec` answers SIGINT/SIGTERM with `turn/interrupt` (like Esc in the TUI): finished steps stay in the
   * session (codex-rs/exec/src/lib.rs, December 2026).
   */
  readonly midRunInput = 'after_step' as const
  constructor(private opts: { binary?: string } = {}) {}
  private bin(): string | null {
    return this.opts.binary ?? findBinary('codex')
  }

  async detect(account?: RunAccount): Promise<HarnessInfo> {
    const info: HarnessInfo = {
      id: 'codex',
      label: 'Codex',
      installed: false,
      binaryPath: null,
      version: null,
      loggedIn: null,
      plan: null,
      status: 'not_installed',
      detail: tr('codex not found (e.g. `npm i -g @openai/codex`)'),
      models: ['gpt-5-codex', 'gpt-5']
    }
    const bin = this.bin()
    if (!bin) return info
    info.installed = true
    info.binaryPath = bin
    const v = await runQuiet(bin, ['--version'])
    info.version = v ? extractVersion(v.stdout) : null
    // Read only: login file (ChatGPT sign-in or API key)
    const codexHome = account?.dir ?? mainDir('codex')
    if (!account && (existsSync(join(codexHome, 'auth.json')) || process.env.OPENAI_API_KEY)) {
      info.loggedIn = true
      info.plan = existsSync(join(codexHome, 'auth.json')) ? 'ChatGPT' : 'API-Key'
    } else {
      // No login file: the login may be in the keychain, only the CLI itself knows
      const s = await runQuiet(bin, [...(account ? codexCredentialArgs() : []), 'login', 'status'], undefined, accountEnv('codex', account))
      const text = s ? s.stdout + s.stderr : ''
      info.loggedIn = s?.code === 0 && /logged in/i.test(text) && !/not logged in/i.test(text)
      info.plan = !info.loggedIn ? null : /api key/i.test(text) ? 'API-Key' : 'ChatGPT'
    }
    info.status = info.loggedIn ? 'connected' : 'not_logged_in'
    info.detail = info.loggedIn ? null : tr('Not signed in – run `codex login` in the terminal')
    const cached = codexListedModels(codexHome)
    if (cached.length) info.models = cached
    return info
  }

  start(runInput: HarnessRunInput): HarnessRun {
    const parser = new CodexJsonParser(runInput.account?.id)
    // Coordinator: no project permissions (they apply to threads that write). Connectors only those enabled in the plus
    // menu, via the proxy and read-only there; without permissions "auto" applies (only readOnlyHint runs).
    const coordinator = isCoordinatorRun(runInput)
    const input = coordinator ? { ...runInput, extraMcp: codexCoordinatorConnectors(coordinatorExtraMcp(runInput) ?? [], runInput.account?.dir) } : runInput
    const model = input.model ?? codexFallbackModel(input.account?.dir ?? mainDir('codex'))
    const perms = coordinator ? null : permissionsForRun(input.projectId)
    return spawnJsonlRun({
      label: 'Codex',
      cmd: this.bin() ?? 'codex',
      args: buildCodexArgs({ ...input, model }, perms),
      cwd: input.location.cwd,
      location: input.location,
      env: { ...accountEnv('codex', input.account), ...input.env, ...codexExtraMcp(input.extraMcp, perms).env, ...(input.mcp?.url ? { [TOKEN_ENV]: input.mcp.token } : {}) },
      stdin: promptWithContext(input.prompt, input.systemContext, !!input.resumeSessionId),
      onJson: (o) => {
        if (o.type === 'thread.started' && typeof o.thread_id === 'string' && input.location.kind === 'local') noteCodexSession(o.thread_id, input.account?.id ?? MAIN_ACCOUNT)
        const evs = parser.parse(o)
        // SSH: expired login on the target → note it in the check result so routing no longer picks Codex there
        if (input.location.kind === 'ssh' && input.location.host && evs.some((e) => (e.type === 'error' && CODEX_AUTH_RE.test(e.message)) || (e.type === 'result' && e.isError && CODEX_AUTH_RE.test(e.text))))
          noteRemoteLoginFailure(input.projectId, `ssh:${input.location.host}`, 'codex', tr('Last run on the target: login expired – run `codex login` in the terminal there'))
        return evs
      }
    })
  }
}
