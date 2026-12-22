// Adapter für Grok Build, die offizielle CLI von xAI: `grok --single=… --output-format streaming-json`.
// Argumente gegen `grok --help` 1.0.100 abgeglichen; echte Fehlerausgabe („Not signed in“ als NDJSON-error) geprüft, ein Lauf mit Antwort steht noch aus. Gebaut nach der offiziellen Doku
// (docs.grok.com/build/cli/headless-scripting und github.com/xai-org/grok-build, user-guide 02, 05, 07, 14, 22;
// Apache-2.0) und gegen eine Fake-CLI getestet (tests/harness-grok.test.ts).
// streaming-json: NDJSON mit text, thought, tool_call, tool_call_update, usage, plan, available_commands,
// end (immer zuletzt), error; unbekannte Typen werden ignoriert.
// MCP: Das Leitstand-MCP kommt als Plugin für genau diesen Prozess (`--plugin-dir`, Claude-Code-Pluginformat mit
// .mcp.json; laut CLI-Hilfe „always trusted“, MCP-Server starten ohne Rückfrage). Das Format erkennt `grok inspect`
// (geprüft mit 1.0.100). Der Ordner liegt im Temp-Verzeichnis (0700, Datei 0600) und wird nach dem Lauf gelöscht.
// Connectors bindet der Adapter weiterhin nicht an.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProjectPermissions } from '@shared/api/phase2'
import type { HarnessInfo } from '@shared/types'
import { grokPermissionArgs } from '../permissions/harness-args'
import { permissionsForRun } from '../permissions/store'
import { MCP_SERVER_NAME } from '../mcp/endpoint'
import { isCoordinatorRun, type HarnessAdapter, type HarnessEvent, type HarnessRun, type HarnessRunInput } from './types'
import { changedFileOf, extractVersion, findBinary, runQuiet, spawnJsonlRun, summarizeToolUse, toolOutputImages, toolOutputText, withImages } from './util'
import { PRODUCT_NAME } from '@shared/brand'
import { t as tr } from '@shared/i18n'

/** Plugin-Ordner mit dem Leitstand-MCP für einen Lauf; null ohne MCP oder an entfernten Orten (planRemoteRun überträgt nur Einzeldateien, keinen Ordner). */
export function writeGrokMcpPlugin(input: Pick<HarnessRunInput, 'mcp' | 'location'>, base = tmpdir()): string | null {
  if (!input.mcp?.url || input.location.kind !== 'local') return null
  const root = mkdtempSync(join(base, 'leitstand-grok-'))
  const dir = join(root, MCP_SERVER_NAME)
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: MCP_SERVER_NAME, version: '1.0.0', description: `${PRODUCT_NAME}-Werkzeuge` }))
  const mcp = { mcpServers: { [MCP_SERVER_NAME]: { type: 'http', url: input.mcp.url, headers: { Authorization: `Bearer ${input.mcp.token}` } } } }
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify(mcp), { mode: 0o600 })
  return dir
}

/** Neue Sitzung mit fester ID (`--session-id`), damit Leitstand sie auch bei Abbruch vor dem end-Event kennt. */
export function buildGrokArgs(input: HarnessRunInput, perms?: ProjectPermissions | null, newSessionId?: string | null, pluginDir?: string | null): string[] {
  // „=“-Form: ein Auftrag, der mit „-“ beginnt, wird sonst als Option gelesen
  const args = [`--single=${input.prompt}`, '--output-format', 'streaming-json', '--cwd', input.location.cwd, '--no-auto-update']
  if (input.model) args.push('-m', input.model)
  if (input.effort) args.push('--reasoning-effort', input.effort)
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  else if (newSessionId) args.push('--session-id', newSessionId)
  // Kontext als eigene Systemregeln statt im Auftrag (Grok hat dafür --rules); bei Fortsetzung erneut, kostet nichts
  if (input.systemContext.trim()) args.push(`--rules=${input.systemContext.trim()}`)
  if (pluginDir) args.push('--plugin-dir', pluginDir)
  if (input.isolatedHome) args.push('--no-memory', '--no-subagents', '--tools', GROK_ISOLATED_TOOLS.join(','))
  if (isCoordinatorRun(input)) args.push(...grokCoordinatorPermissionArgs(!!pluginDir))
  else args.push(...grokPermissionArgs(perms ?? null, !!pluginDir, (input.skills ?? []).map((s) => s.dir)))
  return args
}

/** Koordinator: nichts ohne Freigabe (dontAsk), erlaubt sind Lesen, Web und die Leitstand-Werkzeuge; Schreiben und Shell gesperrt. */
export function grokCoordinatorPermissionArgs(withLeitstandMcp: boolean): string[] {
  const allow = ['Read', 'WebFetch', 'WebSearch', ...(withLeitstandMcp ? ['MCPTool(leitstand__*)'] : [])]
  const args = ['--permission-mode', 'dontAsk']
  for (const a of allow) args.push('--allow', a)
  for (const d of ['Edit', 'Write', 'Bash']) args.push('--deny', d)
  return args
}

// Annahme: Das Format von Limit-/Rate-Limit-Fehlern ist nicht dokumentiert. Fehlertexte mit diesen Stichworten
// gelten als Limit (Routing weicht dann auf eine andere Harness aus).
const LIMIT_RE = /rate.?limit|quota|\b429\b|too many requests|usage limit/i

/** ACP-Inhalt (content[]) eines Werkzeug-Aufrufs zu Text: Textblöcke, Diffs als Pfad. */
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
  /** Ein error-Event kam (danach endet der Prozess mit Code ≠ 0). */
  sawError = false

  /** newSessionId: per --session-id vergebene ID, wird mit dem ersten Event gemeldet. */
  constructor(private newSessionId: string | null = null) {}

  private fileEvents(kind: string | undefined, name: string, input: unknown, locations: unknown): HarnessEvent[] {
    const out: HarnessEvent[] = []
    const paths: string[] = []
    // ACP-Werkzeugart „edit“/„delete“/„move“: betroffene Dateien stehen in locations[].path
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
    // ACP-Inhalt: {type:'content', content:{type:'image', data, mimeType}}
    const blocks = Array.isArray(o.content) ? o.content.map((c: any) => (c?.type === 'content' ? c.content : c)) : []
    return [withImages({ type: 'tool_result' as const, id, output, isError: o.status === 'failed' }, toolOutputImages(blocks))]
  }

  parse(o: Record<string, any>): HarnessEvent[] {
    const out: HarnessEvent[] = []
    // Erst melden, wenn die Sitzung wirklich läuft (ein error als erstes Event, z. B. „Couldn't start session“, zählt nicht)
    if (this.newSessionId && !this.sessionAnnounced && o.type !== 'error') {
      this.sessionAnnounced = true
      out.push({ type: 'session', sessionId: this.newSessionId })
    }
    switch (o.type) {
      case 'text':
        // Stücke einer Antwort, werden aneinandergehängt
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
        // Plan der CLI → Checkliste im Thread (ThreadManager erkennt write_todos)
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
      // thought, usage, available_commands, auto_compact_* und Unbekanntes: nichts anzeigen
    }
    return out
  }
}

/** true, wenn die Login-Datei existiert und mindestens einen Eintrag hat (nur die Schlüssel zählen). */
export function grokAuthHasEntry(file: string): boolean {
  if (!existsSync(file)) return false
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'))
    return !!d && typeof d === 'object' && Object.keys(d).length > 0
  } catch {
    return true // unbekanntes Format: lieber „angemeldet“ annehmen, der Lauf meldet es sonst
  }
}

/** Ordner der Grok-Konfiguration (GROK_HOME, sonst ~/.grok). */
export function grokHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.GROK_HOME || join(homedir(), '.grok')
}

/** Eingebaute Werkzeuge im Inkognito-Chat (ohne z. B. send_feedback, Bilder, Zeitpläne). Grok lässt dazu search_tool/use_tool für MCP stehen, hier ohne Server. */
export const GROK_ISOLATED_TOOLS = ['read_file', 'list_dir', 'grep', 'web_search', 'web_fetch']

/**
 * Umgebung für einen Lauf ohne Nutzer-Konfiguration (Inkognito-Chat). Nachgewiesen mit Grok 1.0.100
 * (tests/grok-isolation-real.test.ts): Ohne sie startet Grok auch im lesenden Modus MCP-Server aus ~/.grok, ~/.claude.json
 * und ~/.cursor, Hooks aus ~/.grok und ~/.claude, beides aus Plugins, und liest Skills und Regeln, auch aus ~/.agents.
 * - Eigenes HOME und GROK_HOME: nichts davon wird gefunden, Verlauf und Logs bleiben im Wegwerf-Ordner.
 * - GROK_AUTH_PATH: Anmeldung bleibt an ihrem Ort; eine Token-Erneuerung schreibt dorthin, keine Kopie.
 * - GROK_MANAGED_MCP*: Connectors des xAI-Kontos; die schaltet xAI vom Server aus ein, unabhängig vom HOME.
 * - Telemetrie aus: ein Opt-out in der eigenen config.toml wird hier ja nicht gelesen.
 */
export function grokIsolationEnv(home: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {
    HOME: home,
    GROK_HOME: join(home, '.grok'),
    GROK_AUTH_PATH: env.GROK_AUTH_PATH || join(grokHome(env), 'auth.json'),
    GROK_CONFIG: '{}', // sticht ein GROK_CONFIG_PATH aus der Umgebung
    GROK_MANAGED_MCPS_ENABLED: 'false',
    GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED: 'false',
    GROK_SHARED_DAEMON: '0',
    GROK_LOG_FILE: join(home, '.grok', 'grok.log'), // sonst schriebe ein geerbter Wert außerhalb des Wegwerf-Ordners
    GROK_EXTERNAL_OTEL: '0',
    GROK_TELEMETRY_ENABLED: 'false',
    GROK_TELEMETRY_TRACE_UPLOAD: 'false',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1'
  }
  // Zweite Sicherung, falls eine spätere Fassung das Nutzerverzeichnis nicht über HOME bestimmt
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
    // Annahme: Grok hat keinen dokumentierten Status-Befehl. Angemeldet = auth.json mit mindestens einem Eintrag oder XAI_API_KEY.
    // Nach einem abgelaufenen Login leert Grok die Datei selbst auf „{}“ – deshalb zählen nur die Einträge; die Werte werden nicht ausgewertet, gespeichert oder geloggt.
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
    const pluginDir = writeGrokMcpPlugin(input)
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
      env: { ...input.env, ...(input.isolatedHome ? grokIsolationEnv(input.isolatedHome) : {}), GROK_DISABLE_AUTOUPDATER: '1' },
      onJson: (o) => parser.parse(o),
      // error-Event ohne end: Fehlermeldung steht schon da, kein zweites „beendet mit Code 1“
      onClose: (_code, _tail, sawResult) => {
        cleanup()
        return parser.sawError && !sawResult ? [{ type: 'result', text: '', isError: true }] : []
      }
    })
  }
}
