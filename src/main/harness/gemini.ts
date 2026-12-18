// Adapter für die Gemini CLI: `gemini --prompt=… --output-format stream-json`.
// NICHT lokal geprüft (Gemini CLI ist auf diesem Mac nicht installiert) – gebaut nach der offiziellen Doku
// (geminicli.com/docs, "Headless mode"): JSONL-Events init, message, tool_use, tool_result, error, result.
// MCP-Server: Gemini liest sie nur aus settings.json. Wir legen dafür eine eigene Einstellungsdatei an und
// verweisen per GEMINI_CLI_SYSTEM_SETTINGS_PATH darauf (ohne die Einstellungen des Nutzers zu ändern).
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HarnessInfo } from '@shared/types'
import type { McpServerSpec } from '@shared/api/hub'
import type { ProjectPermissions } from '@shared/api/phase2'
import { MCP_SERVER_NAME } from '../mcp/endpoint'
import { connectorServerPolicy, geminiConnectorConfig, geminiPermissionArgs, geminiReadonlyPolicy } from '../permissions/harness-args'
import { permissionsForRun } from '../permissions/store'
import { isCoordinatorRun, type HarnessAdapter, type HarnessEvent, type HarnessRun, type HarnessRunInput } from './types'
import { changedFileOf, extractVersion, findBinary, promptWithContext, runQuiet, spawnJsonlRun, summarizeToolUse, toolOutputImages, toolOutputText, withImages } from './util'

export function buildGeminiArgs(input: HarnessRunInput, perms?: ProjectPermissions | null, policyPath?: string): string[] {
  const prompt = promptWithContext(input.prompt, input.systemContext, !!input.resumeSessionId)
  // Koordinator: Freigabe-Modus „default“ – im Hintergrundbetrieb lehnt Gemini dann alles ab, was eine Bestätigung
  // bräuchte (Schreiben, Shell); Lesen und die vertrauten Leitstand-Werkzeuge laufen.
  // Stufe „Frei“: yolo (alles ohne Rückfrage); sonst auto_edit (Dateiänderungen automatisch, Shell nur Freigegebenes)
  const approval = isCoordinatorRun(input) ? 'default' : perms?.level === 'free' ? 'yolo' : 'auto_edit'
  const args = [`--prompt=${prompt}`, '--output-format', 'stream-json', '--approval-mode', approval, '--skip-trust']
  if (input.model) args.push('-m', input.model)
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  const servers = Object.keys(geminiSettings(input, perms).mcpServers as Record<string, unknown>)
  if (servers.length) args.push('--allowed-mcp-server-names', ...servers)
  // Projekt-Rechte: Gemini kann im Hintergrundbetrieb nicht nachfragen → nur Freigabe-Liste und zusätzliche Ordner
  if (perms) args.push(...geminiPermissionArgs(perms))
  // „Frei im Arbeitsordner“: lesende Befehle (auch in Pipes) über eine Richtliniendatei
  if (policyPath) args.push('--policy', policyPath)
  // Skills der Leitstand-Bibliothek: Ordner lesbar machen (die Übersicht steht im Systemkontext)
  const skillDirs = [...new Set((input.skills ?? []).map((s) => s.dir))]
  if (skillDirs.length && input.location.kind === 'local') args.push('--include-directories', skillDirs.join(','))
  return args
}

/** Connectors (extraMcp) als Gemini-mcpServers (landen in der 0600-Einstellungsdatei, nicht in den Argumenten). */
export function geminiExtraMcpServers(extra: McpServerSpec[] = [], perms?: ProjectPermissions | null): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of extra) {
    if (c.name === MCP_SERVER_NAME) continue
    // Connector-Rechte (siehe geminiConnectorConfig): abgelehnt → weglassen, erlaubt → trust
    const pol = geminiConnectorConfig(connectorServerPolicy(perms, c.name))
    if (!pol) continue
    if (c.transport === 'http' && c.url) out[c.name] = { httpUrl: c.url, ...(c.headers && Object.keys(c.headers).length ? { headers: c.headers } : {}), ...pol }
    else if (c.transport === 'stdio' && c.command) out[c.name] = { command: c.command, args: c.args ?? [], ...(c.env && Object.keys(c.env).length ? { env: c.env } : {}), ...pol }
  }
  return out
}

export function geminiSettings(input: HarnessRunInput, perms?: ProjectPermissions | null): Record<string, unknown> {
  const servers = geminiExtraMcpServers(input.extraMcp, perms)
  if (input.mcp?.url) servers[MCP_SERVER_NAME] = { httpUrl: input.mcp.url, headers: { Authorization: `Bearer ${input.mcp.token}` }, trust: true }
  return { mcpServers: servers }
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
        const msg = String(o.message ?? 'Fehler')
        if (/quota|rate limit|resource_exhausted/i.test(msg)) out.push({ type: 'limit', message: msg })
        else if (o.severity !== 'warning') out.push({ type: 'error', message: msg })
        break
      }
      case 'result': {
        const isError = o.status !== undefined && o.status !== 'success'
        const msg = isError ? String(o.error?.message ?? 'Gemini-Lauf fehlgeschlagen') : ''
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
      detail: 'gemini nicht gefunden (z. B. `npm i -g @google/gemini-cli`)',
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
    info.plan = oauth ? 'Google-Konto' : key ? 'API-Key' : null
    info.status = info.loggedIn ? 'connected' : 'not_logged_in'
    info.detail = info.loggedIn ? null : 'Nicht angemeldet – im Terminal `gemini` starten und anmelden'
    return info
  }

  start(runInput: HarnessRunInput): HarnessRun {
    const parser = new GeminiStreamParser()
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-gemini-'))
    const settingsPath = join(dir, 'settings.json')
    const coordinator = isCoordinatorRun(runInput)
    const input = coordinator ? { ...runInput, extraMcp: [] } : runInput
    const perms = coordinator ? null : permissionsForRun(input.projectId)
    writeFileSync(settingsPath, JSON.stringify(geminiSettings(input, perms)), { mode: 0o600 })
    const policy = input.location.kind === 'local' ? geminiReadonlyPolicy(perms) : null
    const policyPath = policy ? join(dir, 'leitstand-policy.toml') : undefined
    if (policy && policyPath) writeFileSync(policyPath, policy, { mode: 0o600 })
    return spawnJsonlRun({
      label: 'Gemini CLI',
      cmd: this.bin() ?? 'gemini',
      args: buildGeminiArgs(input, perms, policyPath),
      cwd: input.location.cwd,
      location: input.location,
      env: { ...input.env, GEMINI_CLI_SYSTEM_SETTINGS_PATH: settingsPath },
      onJson: (o) => parser.parse(o),
      onClose: () => {
        rmSync(dir, { recursive: true, force: true })
        return []
      }
    })
  }
}
