// Adapter für die Codex CLI: `codex exec --json` (JSONL-Events), Fortsetzen mit `codex exec resume <id>`.
// Live geprüft mit codex 0.178.0 (tests/harness-codex-live.test.ts: Lauf und Fortsetzen); gebaut nach der offiziellen Doku
// (developers.openai.com/codex, "Non-interactive mode"): Events thread.started, turn.started/completed/failed,
// item.started/updated/completed mit item.type agent_message, reasoning, command_execution, file_change,
// mcp_tool_call, web_search, todo_list, error.
import { imagePathsOf } from '@shared/attachments'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HarnessInfo } from '@shared/types'
import type { McpServerSpec } from '@shared/api/hub'
import type { ProjectPermissions } from '@shared/api/phase2'
import { MCP_SERVER_NAME } from '../mcp/endpoint'
import { codexConnectorConfig, codexPermissionArgs, connectorServerPolicy } from '../permissions/harness-args'
import { permissionsForRun } from '../permissions/store'
import { reportUsage } from '../quota/sink'
import { noteRemoteLoginFailure } from '../locations/remote-harness'
import { coordinatorExtraMcp, isCoordinatorRun, type HarnessAdapter, type HarnessEvent, type HarnessRun, type HarnessRunInput } from './types'
import { extractVersion, findBinary, promptWithContext, runQuiet, spawnJsonlRun, summarizeToolUse, toolOutputImages, toolOutputText, withImages } from './util'
import { t as tr } from '@shared/i18n'

const TOKEN_ENV = 'LEITSTAND_MCP_TOKEN'
const tomlStr = (s: string) => JSON.stringify(s) // TOML-Basic-Strings sind mit JSON-Strings kompatibel

/** Sichtbare Modelle aus dem Modell-Cache der Codex-CLI (nur Namen, nur lesend). */
export function codexListedModels(codexHome: string): string[] {
  try {
    const d = JSON.parse(readFileSync(join(codexHome, 'models_cache.json'), 'utf8')) as { models?: Array<{ slug?: string; visibility?: string }> }
    return (d.models ?? []).filter((m) => m.slug && m.visibility === 'list').map((m) => m.slug!)
  } catch {
    return []
  }
}

/**
 * Ohne ausdrückliches Modell nimmt Codex das aus ~/.codex/config.toml. Ist das für das Abo nicht freigegeben
 * (nicht in der sichtbaren Modell-Liste), nehmen wir das erste freigegebene, statt mit Fehler abzubrechen.
 * Steht dort kein Modell, bleibt es bei Codex' eigenem Standard (null).
 * Der Regex nimmt die erste `model =`-Zeile; ein Modell nur in einem [profiles.x]-Block würde fälschlich greifen.
 */
export function codexFallbackModel(codexHome: string): string | null {
  const listed = codexListedModels(codexHome)
  if (!listed.length) return null
  let configured: string | null = null
  try {
    configured = /^\s*model\s*=\s*"([^"]+)"/m.exec(readFileSync(join(codexHome, 'config.toml'), 'utf8'))?.[1] ?? null
  } catch {
    /* keine Konfiguration */
  }
  return configured && !listed.includes(configured) ? listed[0] : null
}

// Namen mit „SECRET“ filtert Codex aus der Umgebung seiner Shell-Befehle (Standard-Ausschluss *KEY*/*SECRET*/*TOKEN*
// in shell_environment_policy, geprüft im Binary 0.178.0). Zusätzlich setzt codexSecretEnvArgs sie dort auf "".
// Namen mit - oder _ bekommen ein kurzes Hash-Suffix, sonst ergäben „a-b“ und „a_b“ dieselbe Variable
const envName = (name: string, suffix: string) =>
  `LEITSTAND_MCP_SECRET_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}${/[^a-z0-9]/.test(name) ? '_' + createHash('sha256').update(name).digest('hex').slice(0, 6).toUpperCase() : ''}_${suffix}`

/** Variablen, die nie geleert werden (sonst findet die Shell von Codex keine Programme mehr o. ä.). */
const NEVER_CLEAR = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', 'TMPDIR', 'PWD', 'SSH_AUTH_SOCK', 'GPG_AGENT_INFO'])
/**
 * Darf die Variable für die Shell geleert werden? Alle Namen aus extra.env stammen aus hub_connector_secrets
 * (stdio-env, auch harmlos benannte wie DATABASE_URL) bzw. sind LEITSTAND_MCP_SECRET_* – geleert wird alles außer
 * den Variablen, ohne die die Shell nicht funktioniert.
 */
export const isClearableEnvName = (n: string) => !NEVER_CLEAR.has(n) && !/^LC_/.test(n)

/**
 * Geheimnis-Variablen für die Shell-Befehle von Codex leeren: `shell_environment_policy.set.NAME=""`.
 * Bewusst nicht `exclude=[…]`: das würde eine eigene exclude-Liste des Nutzers ersetzen und bricht Codex, wenn
 * dessen Konfiguration `filters` nutzt („cannot mix filters with legacy exclude“). `set.NAME` ergänzt nur einen Schlüssel.
 * Die MCP-Server selbst bekommen ihre Werte weiter aus der Codex-Umgebung (env_http_headers, bearer_token_env_var, env_vars).
 */
export function codexSecretEnvArgs(names: string[]): string[] {
  return [...new Set(names)].filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) && isClearableEnvName(n)).flatMap((n) => ['-c', `shell_environment_policy.set.${n}=""`])
}
const tomlKey = (k: string) => JSON.stringify(k)

/**
 * Connectors (extraMcp) als Codex-`-c mcp_servers.<name>.…`. Geheimnisse nie in die Argumente:
 * Kopfzeilen über env_http_headers (Wert in einer Umgebungsvariable), stdio-Umgebung über env_vars (Durchreichen).
 */
export function codexExtraMcp(extra: McpServerSpec[] = [], perms?: ProjectPermissions | null): { args: string[]; env: Record<string, string> } {
  const args: string[] = []
  const env: Record<string, string> = {}
  for (const c of extra) {
    if (c.name === MCP_SERVER_NAME || !/^[a-z0-9_-]+$/.test(c.name)) continue
    // Connector-Rechte (siehe codexConnectorConfig): abgelehnt → gar nicht einbinden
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
    // Ohne „approve“ blockiert Codex (approval_policy=never) jedes Werkzeug ohne readOnlyHint
    args.push('-c', `${k}.default_tools_approval_mode=${tomlStr(pol.defaultApproval)}`)
    if (pol.enabledTools) args.push('-c', `${k}.enabled_tools=[${pol.enabledTools.map(tomlStr).join(',')}]`)
    if (pol.disabledTools.length) args.push('-c', `${k}.disabled_tools=[${pol.disabledTools.map(tomlStr).join(',')}]`)
    if (pol.toolApprove.length) args.push('-c', `${k}.tools={${pol.toolApprove.map((t) => `${tomlKey(t)}={approval_mode="approve"}`).join(',')}}`)
  }
  return { args, env }
}

/** Codex meldet manche Hinweise (z. B. gekürzte Hook-Zeitlimits eigener Plugins) als error-Item, obwohl der Lauf weitergeht. */
export function isCodexNotice(msg: string): boolean {
  // „Model metadata for `x` not found. Defaulting to fallback metadata …“ ist eine Warnung; der echte Fehler folgt getrennt
  return /^\s*(warning:|clamping .*hook timeout|model metadata for .* not found\. defaulting to fallback)/i.test(msg)
}

/** Abgelaufene oder fehlende Anmeldung (z. B. ChatGPT-Token nicht erneuerbar) → deutscher Hinweis mit dem Login-Befehl. */
const CODEX_AUTH_RE = /access token could not be refreshed|please log out and sign in again|not logged in to (codex|chatgpt)/i

export function codexAuthHint(msg: string): string {
  if (!CODEX_AUTH_RE.test(msg)) return msg
  return `${msg}\n${tr('Codex is no longer signed in at the work location – run `codex login` in the terminal there (for SSH on the target machine).')}`
}

/** Namen der MCP-Server aus der Codex-Konfiguration (nur lesend; [mcp_servers.<name>] bzw. [mcp_servers."<name>"] – Inline-Tabellen und '…'-Namen erkennt das nicht). */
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
    return '' // keine Konfiguration
  }
}

/**
 * Koordinator: Connectors, die so heißen wie ein eigener Server in config.toml (z. B. aus Codex übernommen), bekommen
 * einen eigenen Schlüssel – sonst würde der abgeschaltete Eintrag des Nutzers sie mit abschalten oder Codex beide Einträge
 * (command + url) zusammenführen.
 */
export function codexCoordinatorConnectors(extra: McpServerSpec[], codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')): McpServerSpec[] {
  const own = new Set(codexConfiguredMcpServers(codexConfigToml(codexHome)))
  const taken = new Set([...own, ...extra.map((c) => c.name)])
  return extra.map((c) => {
    if (!own.has(c.name)) return c
    // Ausweichname, der weder beim Nutzer noch bei einem anderen Connector vergeben ist
    let name = `${c.name}-leitstand`
    for (let i = 2; taken.has(name); i++) name = `${c.name}-leitstand-${i}`
    taken.add(name)
    return { ...c, name }
  })
}

/**
 * Schaltet für den Koordinator alle MCP-Server des Nutzers ab: die aus config.toml per enabled=false, die aus Plugins
 * und Apps über die Feature-Schalter (per `codex mcp list` geprüft; Plugin-Server lassen sich nicht einzeln abschalten).
 */
export function codexUserMcpOffArgs(codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')): string[] {
  const toml = codexConfigToml(codexHome)
  const args = ['-c', 'features.plugins=false', '-c', 'features.apps=false']
  for (const n of codexConfiguredMcpServers(toml)) args.push('-c', `mcp_servers.${/^[A-Za-z0-9_-]+$/.test(n) ? n : tomlStr(n)}.enabled=false`)
  return args
}

export function buildCodexArgs(input: HarnessRunInput, perms?: ProjectPermissions | null): string[] {
  const args = ['exec', '--json', '--skip-git-repo-check']
  if (input.model) args.push('-m', input.model)
  // Docker: der Container ist die Grenze. Codex' eigene Sandbox (bwrap) braucht Namespaces, die ein Container ohne
  // Zusatzrechte nicht hat (belegt mit codex exec im Container) → dort ohne eigene Sandbox. Lokal und SSH: workspace-write.
  // Koordinator: nur lesen (Codex-Sandbox read-only); seine Arbeit läuft über die Leitstand-Werkzeuge.
  // Stufe „Frei“: ohne Sandbox (Codex kann ohnehin nicht nachfragen)
  const sandbox = isCoordinatorRun(input) ? 'read-only' : input.location.kind === 'docker' || perms?.level === 'free' ? 'danger-full-access' : 'workspace-write'
  args.push('-c', `sandbox_mode="${sandbox}"`, '-c', 'approval_policy="never"')
  if (input.effort) args.push('-c', `model_reasoning_effort=${tomlStr(input.effort)}`)
  // Koordinator: MCP-Server des Nutzers aus (die read-only-Sandbox gilt nicht für MCP-Aufrufe) – nur die Leitstand-Werkzeuge
  if (isCoordinatorRun(input)) args.push(...codexUserMcpOffArgs())
  // Projekt-Rechte, soweit Codex sie ohne Rückfrage abbilden kann (Schreibordner, Netzwerk)
  if (perms) args.push(...codexPermissionArgs(perms))
  if (input.mcp?.url) {
    args.push('-c', `mcp_servers.${MCP_SERVER_NAME}.url=${tomlStr(input.mcp.url)}`)
    args.push('-c', `mcp_servers.${MCP_SERVER_NAME}.bearer_token_env_var=${tomlStr(TOKEN_ENV)}`)
    // Leitstand-Werkzeuge (Checkliste, Entscheidungen, Browser) prüfen ihre Rechte selbst; ohne „approve“ blockiert Codex sie
    args.push('-c', `mcp_servers.${MCP_SERVER_NAME}.default_tools_approval_mode="approve"`)
  }
  const extra = codexExtraMcp(input.extraMcp, perms)
  args.push(...extra.args)
  args.push(...codexSecretEnvArgs([...Object.keys(extra.env), ...(input.mcp?.url ? [TOKEN_ENV] : [])]))
  if (input.resumeSessionId) args.push('resume', input.resumeSessionId)
  // Angehängte Bilder nativ übergeben (nur lokal, nur vorhandene Dateien). `--image=` statt `-i`: die Option ist variadisch.
  if (input.location.kind === 'local') for (const img of imagePathsOf(input.prompt).filter((p) => existsSync(p))) args.push(`--image=${img}`)
  args.push('-') // Auftrag von stdin
  return args
}

export class CodexJsonParser {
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
          reportUsage('codex', tokens)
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
          // MCP-Ergebnis: Text der Blöcke; Bilder getrennt (nie als Base64 im Text)
          const output = it.error?.message ?? (it.result ? toolOutputText(it.result.content ?? it.result) : '')
          out.push(withImages({ type: 'tool_result', id, output: String(output), isError: it.status === 'failed' || !!it.error }, it.result ? toolOutputImages(it.result.content ?? it.result) : []))
        }
        break
      }
      case 'web_search':
        useOnce('web_search', { query: it.query })
        // Abschluss melden (ohne Text): sonst bliebe der Schritt offen und eine wartende Nachricht käme erst am Ende an
        if (done) out.push({ type: 'tool_result', id, output: '' })
        break
      case 'todo_list':
        // Laufend aktualisierte Liste → als Checklisten-Werkzeug melden (der ThreadManager übernimmt sie)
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
   * Nachrichten während des Laufs: nach dem Werkzeugschritt unterbrechen und mit `codex exec resume` fortsetzen.
   * `codex exec` beantwortet SIGINT/SIGTERM mit `turn/interrupt` (wie Esc in der TUI): fertige Schritte bleiben in der
   * Sitzung (codex-rs/exec/src/lib.rs, Dezember 2026).
   */
  readonly midRunInput = 'after_step' as const
  constructor(private opts: { binary?: string } = {}) {}
  private bin(): string | null {
    return this.opts.binary ?? findBinary('codex')
  }

  async detect(): Promise<HarnessInfo> {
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
    // Nur lesend: Login-Datei (ChatGPT-Anmeldung oder API-Key)
    const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
    info.loggedIn = existsSync(join(codexHome, 'auth.json')) || !!process.env.OPENAI_API_KEY
    info.plan = existsSync(join(codexHome, 'auth.json')) ? 'ChatGPT' : process.env.OPENAI_API_KEY ? 'API-Key' : null
    info.status = info.loggedIn ? 'connected' : 'not_logged_in'
    info.detail = info.loggedIn ? null : tr('Not signed in – run `codex login` in the terminal')
    const cached = codexListedModels(codexHome)
    if (cached.length) info.models = cached
    return info
  }

  start(runInput: HarnessRunInput): HarnessRun {
    const parser = new CodexJsonParser()
    // Koordinator: keine Projekt-Rechte (die gelten für Threads, die schreiben). Connectors nur die im Plus-Menü
    // eingeschalteten, über den Proxy und dort nur lesend; ohne Rechte gilt „auto“ (nur readOnlyHint läuft).
    const coordinator = isCoordinatorRun(runInput)
    const input = coordinator ? { ...runInput, extraMcp: codexCoordinatorConnectors(coordinatorExtraMcp(runInput) ?? []) } : runInput
    const model = input.model ?? codexFallbackModel(process.env.CODEX_HOME || join(homedir(), '.codex'))
    const perms = coordinator ? null : permissionsForRun(input.projectId)
    return spawnJsonlRun({
      label: 'Codex',
      cmd: this.bin() ?? 'codex',
      args: buildCodexArgs({ ...input, model }, perms),
      cwd: input.location.cwd,
      location: input.location,
      env: { ...input.env, ...codexExtraMcp(input.extraMcp, perms).env, ...(input.mcp?.url ? { [TOKEN_ENV]: input.mcp.token } : {}) },
      stdin: promptWithContext(input.prompt, input.systemContext, !!input.resumeSessionId),
      onJson: (o) => {
        const evs = parser.parse(o)
        // SSH: abgelaufener Login am Ziel → im Prüfergebnis vermerken, damit das Routing Codex dort nicht mehr wählt
        if (input.location.kind === 'ssh' && input.location.host && evs.some((e) => (e.type === 'error' && CODEX_AUTH_RE.test(e.message)) || (e.type === 'result' && e.isError && CODEX_AUTH_RE.test(e.text))))
          noteRemoteLoginFailure(input.projectId, `ssh:${input.location.host}`, 'codex', tr('Last run on the target: login expired – run `codex login` in the terminal there'))
        return evs
      }
    })
  }
}
