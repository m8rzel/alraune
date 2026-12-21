// Adapter für OpenCode: startet `opencode serve` im Arbeitsordner und spricht dessen HTTP-API.
// `opencode serve` (1.19.6) live geprüft: Endpunkte und Basic-Auth; ein echter Prompt-Lauf noch nicht. Nach der offiziellen Doku
// (opencode.ai/docs/server): POST /session, POST /session/:id/prompt_async (Fallback /message),
// POST /session/:id/abort, GET /event (Server-Sent Events: message.updated, message.part.updated,
// session.idle, session.error). MCP-Anbindung über OPENCODE_CONFIG_CONTENT (Konfiguration als JSON).
// Je Lauf ein eigener Server; die Sitzung liegt bei OpenCode auf der Platte und wird per ID fortgesetzt.
import { randomBytes } from 'node:crypto'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { McpServerSpec } from '@shared/api/hub'
import type { HarnessInfo } from '@shared/types'
import { MCP_SERVER_NAME } from '../mcp/endpoint'
import { askHarnessPermission } from '../permissions/bridge'
import { opencodePermissionConfig, opencodeToolToMcp } from '../permissions/harness-args'
import { permissionsForRun } from '../permissions/store'
import { ollamaProviderConfig, ollamaStatus } from '../quota/ollama'
import { isCoordinatorRun, type HarnessAdapter, type HarnessEvent, type HarnessRun, type HarnessRunInput, type ToolImage } from './types'
import { AsyncQueue, TOOL_IMAGES_MAX, childPathEnv, extractVersion, findBinary, guardHarnessCmd, imageFromDataUrl, launchable, runQuiet, summarizeToolUse, withImages } from './util'
import { PRODUCT_NAME } from '@shared/brand'
import { t as tr } from '@shared/i18n'

export interface OpenCodeConfigExtras {
  /** Projekt-Rechte als OpenCode-„permission“-Block (Rückfragen kommen per permission.asked zum Leitstand). */
  permission?: Record<string, unknown>
  /** Ollama-Modelle (ohne „ollama/“), wenn der lokale Server läuft. */
  ollamaModels?: string[]
  ollamaBaseUrl?: string
  /** Zusätzliche OpenCode-Plugins (file://-URLs), z. B. das Umgebungs-Plugin unten. */
  plugins?: string[]
}

/**
 * OpenCode-Plugin, das das Server-Passwort nach dem Start aus `process.env` des OpenCode-Prozesses entfernt.
 * Hintergrund (live geprüft mit 1.19.6): Bash-Werkzeug, POST /session/:id/shell und PTYs starten Befehle mit
 * `{...process.env, ...shell.env-Hook}` – ohne das Plugin erbte jeder Shell-Befehl OPENCODE_SERVER_PASSWORD.
 * Die Basic-Auth liest das Passwort einmal beim Serverstart (Effect-Config-Layer) und bleibt nach dem Löschen aktiv.
 *
 * KEINE Sicherheitsgrenze, nur gegen versehentliches Vererben: Die Start-Umgebung bleibt für Prozesse desselben Nutzers
 * lesbar (`ps -E -ww -p <pid>`, KERN_PROCARGS2) – live geprüft, auch aus einem OpenCode-Shell-Befehl über $PPID.
 * Einen anderen Weg für das Passwort gibt es in 1.19.6 nicht (nur die Umgebungsvariable; kein Konfig-Feld, keine
 * Option für `serve`; BUN_OPTIONS/bunfig-Preload ignoriert das kompilierte Binary). Steht unter „nicht durchgesetzt“.
 */
export const OPENCODE_ENV_SCRUB_PLUGIN = `// ${PRODUCT_NAME}: do not pass the server password on to shell commands
export const LeitstandEnvScrub = async () => {
  delete process.env.OPENCODE_SERVER_PASSWORD
  return {}
}
`

/** Ersetzt einen Geheimniswert in der Konfiguration (Standard: unverändert, für Tests). */
export type SecretRef = (value: string) => string
const plain: SecretRef = (v) => v
const mapValues = (o: Record<string, string>, f: SecretRef) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]))

/**
 * Geheimnisse (Kopfzeilen, Umgebung der Connectors, Leitstand-Token) für einen OpenCode-Lauf: je Wert eine 0600-Datei
 * in einem 0700-Ordner; die Konfiguration enthält nur `{file:/pfad}`. OpenCode löst das beim Laden der Konfiguration auf
 * (auch für OPENCODE_CONFIG_CONTENT, geprüft im Binary 1.19.6: Inhalt wird getrimmt und JSON-maskiert eingesetzt).
 * So steht in der Umgebung, die die Shell-Befehle von OpenCode erben, kein Klartext. Nach dem Lauf: cleanup().
 */
export class OpenCodeSecretFiles {
  private dir: string | null = null
  private n = 0
  readonly ref: SecretRef = (value) => {
    if (!this.dir) this.dir = mkdtempSync(join(tmpdir(), 'leitstand-oc-'))
    const p = join(this.dir, `s${this.n++}`)
    writeFileSync(p, value, { mode: 0o600 })
    return `{file:${p}}`
  }
  /** Legt eine Hilfsdatei (0600) im selben Ordner ab und gibt den Pfad zurück; wird mit cleanup() gelöscht. */
  writeFile(name: string, content: string): string {
    if (!this.dir) this.dir = mkdtempSync(join(tmpdir(), 'leitstand-oc-'))
    const p = join(this.dir, name.replace(/[^\w.-]/g, '_'))
    writeFileSync(p, content, { mode: 0o600 })
    return p
  }
  get path(): string | null {
    return this.dir
  }
  cleanup(): void {
    if (this.dir) rmSync(this.dir, { recursive: true, force: true })
    this.dir = null
  }
}

/** Connectors (extraMcp) als OpenCode-mcp (remote/local). Geht über OPENCODE_CONFIG_CONTENT (Umgebung), Werte über secret(). */
export function opencodeExtraMcp(extra: McpServerSpec[] = [], secret: SecretRef = plain): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of extra) {
    if (c.name === MCP_SERVER_NAME) continue
    if (c.transport === 'http' && c.url)
      out[c.name] = { type: 'remote', url: c.url, enabled: true, ...(c.headers && Object.keys(c.headers).length ? { headers: mapValues(c.headers, secret) } : {}) }
    else if (c.transport === 'stdio' && c.command)
      out[c.name] = {
        type: 'local',
        command: [c.command, ...(c.args ?? [])],
        enabled: true,
        ...(c.env && Object.keys(c.env).length ? { environment: mapValues(c.env, secret) } : {})
      }
  }
  return out
}

/**
 * Koordinator: alles verboten außer Lesen, Web und den Leitstand-Werkzeugen – so laufen auch MCP-Server aus der
 * globalen OpenCode-Konfiguration des Nutzers nicht (die gelten sonst ohne Rückfrage). Spätere Schlüssel gewinnen.
 */
export const OPENCODE_COORDINATOR_PERMISSION: Record<string, unknown> = {
  '*': 'deny',
  read: 'allow',
  glob: 'allow',
  grep: 'allow',
  list: 'allow',
  webfetch: 'allow',
  websearch: 'allow',
  [`${MCP_SERVER_NAME}_*`]: 'allow',
  edit: 'deny',
  bash: 'deny',
  external_directory: 'deny'
}

export function opencodeConfig(input: HarnessRunInput, extras: OpenCodeConfigExtras = {}, secret: SecretRef = plain): Record<string, unknown> {
  const cfg: Record<string, unknown> = { $schema: 'https://opencode.ai/config.json' }
  const mcp = opencodeExtraMcp(input.extraMcp, secret)
  if (input.mcp?.url) mcp[MCP_SERVER_NAME] = { type: 'remote', url: input.mcp.url, enabled: true, headers: { Authorization: secret(`Bearer ${input.mcp.token}`) } }
  if (Object.keys(mcp).length) cfg.mcp = mcp
  if (extras.permission) cfg.permission = extras.permission
  if (extras.plugins?.length) cfg.plugin = extras.plugins
  if (extras.ollamaModels?.length) cfg.provider = ollamaProviderConfig(extras.ollamaModels, extras.ollamaBaseUrl)
  return cfg
}

/** OpenCode-Rückfrage (permission.asked) in Werkzeugname + Eingabe für die Leitstand-Rechteprüfung übersetzen. */
export function opencodePermissionToTool(
  p: { permission?: string; patterns?: string[]; metadata?: Record<string, any> },
  /** Connector-Namen: deren Werkzeuge (<server>_<werkzeug>) werden zu mcp__<server>__<werkzeug> */
  connectorServers: string[] = []
): { toolName: string; input: Record<string, unknown> } {
  const kind = String(p.permission ?? 'tool')
  const meta = p.metadata ?? {}
  const pat = Array.isArray(p.patterns) ? p.patterns.filter((x) => typeof x === 'string') : []
  switch (kind) {
    case 'bash':
      return { toolName: 'Bash', input: { command: typeof meta.command === 'string' ? meta.command : pat.join(' ') } }
    case 'edit':
    case 'read':
    case 'external_directory': {
      const path = meta.filepath ?? meta.filePath ?? meta.path ?? pat[0] ?? ''
      const input: Record<string, unknown> = { path: String(path).replace(/\/\*+$/, '') }
      // Diff mitgeben, damit die Prüfung von package.json-Skripten greift
      if (kind === 'edit' && typeof meta.diff === 'string') input.diff = meta.diff
      return { toolName: kind === 'read' ? 'Read' : kind === 'edit' ? 'Edit' : 'external_directory', input }
    }
    case 'webfetch':
      return { toolName: 'WebFetch', input: { url: meta.url ?? pat[0] ?? '' } }
    case 'websearch':
      return { toolName: 'WebSearch', input: { query: meta.query ?? pat[0] ?? '' } }
    default:
      return { toolName: opencodeToolToMcp(kind, connectorServers) ?? kind, input: { ...meta, patterns: pat } }
  }
}

/** "provider/model" → { providerID, modelID } */
export function splitModel(model: string | null | undefined): { providerID: string; modelID: string } | undefined {
  if (!model) return undefined
  const i = model.indexOf('/')
  if (i <= 0) return undefined
  return { providerID: model.slice(0, i), modelID: model.slice(i + 1) }
}

/** Übersetzt OpenCode-Server-Events (bereits als JSON) für eine Sitzung in HarnessEvents. */
export class OpenCodeEventParser {
  private userMessages = new Set<string>()
  private assistantMessages = new Set<string>()
  private toolsStarted = new Set<string>()
  private toolsDone = new Set<string>()
  private textDone = new Set<string>()
  private lastText = ''
  constructor(public sessionId: string) {}

  parse(e: Record<string, any>): HarnessEvent[] {
    const out: HarnessEvent[] = []
    const p = e.properties ?? {}
    switch (e.type) {
      case 'message.updated': {
        const info = p.info ?? {}
        if (info.sessionID !== this.sessionId) break
        if (info.role === 'user') this.userMessages.add(info.id)
        if (info.role === 'assistant') {
          this.assistantMessages.add(info.id)
          if (info.error) {
            const msg = String(info.error.data?.message ?? info.error.name ?? tr('Error'))
            out.push(/rate limit|quota|429/i.test(msg) ? { type: 'limit', message: msg } : { type: 'error', message: msg })
          }
        }
        break
      }
      case 'message.part.updated': {
        const part = p.part ?? {}
        if (part.sessionID !== this.sessionId) break
        if (this.userMessages.has(part.messageID)) break
        if (part.type === 'text') {
          if (part.synthetic) break
          if (part.time?.end) {
            if (!this.textDone.has(part.id) && typeof part.text === 'string' && part.text.length) {
              this.textDone.add(part.id)
              this.lastText = part.text
              out.push({ type: 'text', text: part.text })
            }
          } else if (typeof p.delta === 'string' && p.delta.length) {
            out.push({ type: 'text', text: p.delta, partial: true })
          }
        } else if (part.type === 'tool') {
          const id = String(part.callID ?? part.id ?? '')
          const name = String(part.tool ?? 'tool')
          const st = part.state ?? {}
          if (!this.toolsStarted.has(id) && st.status !== 'pending') {
            this.toolsStarted.add(id)
            out.push({ type: 'tool_use', id, name, input: st.input ?? {}, summary: st.title || summarizeToolUse(name, st.input) })
            if (['edit', 'write', 'patch'].includes(name) && typeof st.input?.filePath === 'string') out.push({ type: 'file_changed', path: st.input.filePath })
          }
          if ((st.status === 'completed' || st.status === 'error') && !this.toolsDone.has(id)) {
            this.toolsDone.add(id)
            // Bilder (z. B. von MCP-Werkzeugen) liefert OpenCode als Datei-Anhänge mit data:-URL
            const images = Array.isArray(st.attachments) ? st.attachments.map((a: any) => imageFromDataUrl(a?.url)).filter((x: ToolImage | null): x is ToolImage => !!x).slice(0, TOOL_IMAGES_MAX) : []
            out.push(withImages({ type: 'tool_result', id, output: String(st.status === 'error' ? (st.error ?? 'Error') : (st.output ?? '')), isError: st.status === 'error' }, images))
          }
        }
        break
      }
      case 'todo.updated':
        if (p.sessionID === this.sessionId && Array.isArray(p.todos))
          out.push({ type: 'tool_use', id: `todo-${Date.now()}`, name: 'todowrite', input: { todos: p.todos }, summary: tr('Updates the checklist') })
        break
      case 'session.error': {
        if (p.sessionID && p.sessionID !== this.sessionId) break
        const msg = String(p.error?.data?.message ?? p.error?.name ?? tr('OpenCode error'))
        out.push(/rate limit|quota|429/i.test(msg) ? { type: 'limit', message: msg } : { type: 'error', message: msg })
        break
      }
      case 'session.idle':
        if (p.sessionID === this.sessionId) out.push({ type: 'result', text: this.lastText })
        break
    }
    return out
  }
}

/** Server-Sent-Events zu JSON-Objekten (data:-Zeilen, Leerzeile beendet ein Event). Robust gegen zerteilte Stücke. */
export class SseParser {
  private buf = ''
  private data: string[] = []
  push(chunk: string): Record<string, any>[] {
    const out: Record<string, any>[] = []
    this.buf += chunk
    let i: number
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '')
      this.buf = this.buf.slice(i + 1)
      if (line === '') this.dispatch(out)
      else if (line.startsWith('data:')) this.data.push(line.slice(5).replace(/^ /, ''))
    }
    return out
  }
  private dispatch(out: Record<string, any>[]) {
    if (!this.data.length) return
    const text = this.data.join('\n')
    this.data = []
    try {
      out.push(JSON.parse(text))
    } catch {
      /* ungültig */
    }
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.unref()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      s.close(() => resolve(port))
    })
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class OpenCodeAdapter implements HarnessAdapter {
  readonly id = 'opencode' as const
  /**
   * Nachricht während eines Laufs: nach dem Werkzeugschritt per POST /session/:id/abort anhalten (offizieller Abbruch,
   * fertige Werkzeug-Teile liegen bei OpenCode schon auf der Platte) und die Sitzung mit der Nachricht fortsetzen.
   * Nicht live geprüft. prompt_async während eines laufenden Zugs wird nicht genutzt: ob OpenCode die Nachricht dann
   * einreiht oder ablehnt (Nachricht verloren), ist ungeprüft.
   */
  readonly midRunInput = 'after_step' as const
  constructor(private opts: { binary?: string } = {}) {}
  private bin(): string | null {
    return this.opts.binary ?? findBinary('opencode')
  }

  async detect(): Promise<HarnessInfo> {
    const info: HarnessInfo = {
      id: 'opencode',
      label: 'OpenCode',
      installed: false,
      binaryPath: null,
      version: null,
      loggedIn: null,
      plan: null,
      status: 'not_installed',
      detail: tr('opencode not found (e.g. `brew install sst/tap/opencode`)'),
      models: ['openrouter/anthropic/claude-sonnet-4']
    }
    // Lokale Modelle über Ollama (nur wenn der Server läuft; nichts installieren)
    try {
      const ol = await ollamaStatus()
      if (ol.running) info.models.push(...ol.models.map((m) => `ollama/${m}`))
    } catch {
      /* egal */
    }
    const bin = this.bin()
    if (!bin) return info
    info.installed = true
    info.binaryPath = bin
    const v = await runQuiet(bin, ['--version'])
    info.version = v ? extractVersion(v.stdout) : null
    const auth = join(process.env.XDG_DATA_HOME || join(homedir(), '.local/share'), 'opencode', 'auth.json')
    const key = !!(process.env.OPENROUTER_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY)
    // auth.json kann existieren und trotzdem leer sein → Einträge zählen (nur Schlüsselnamen, keine Werte)
    let creds = 0
    try {
      creds = Object.keys(JSON.parse(readFileSync(auth, 'utf8')) ?? {}).length
    } catch {
      /* keine Datei */
    }
    info.loggedIn = creds > 0 || key ? true : null // Ollama/Umgebungs-Keys brauchen keinen Login → unbekannt statt falsch
    info.plan = creds > 0 ? tr('Credentials in OpenCode ({count})', { count: creds }) : key ? tr('API key') : null
    info.status = 'connected'
    info.detail = info.loggedIn ? null : tr('No credentials stored – run `opencode auth login` in the terminal (local models via Ollama work without)')
    return info
  }

  start(runInput: HarnessRunInput): HarnessRun {
    // Koordinator: keine Connectors, nur lesen (Schreiben und Shell lehnt die Konfiguration ab)
    const coordinator = isCoordinatorRun(runInput)
    const input = coordinator ? { ...runInput, extraMcp: [] } : runInput
    const q = new AsyncQueue<HarnessEvent>()
    const bin = this.bin() ?? 'opencode'
    let child: ChildProcess | null = null
    let base = ''
    let sessionId: string | null = input.resumeSessionId ?? null
    let finished = false
    const abort = new AbortController()
    const secrets = new OpenCodeSecretFiles()
    const connectorServers = (input.extraMcp ?? []).map((c) => c.name).filter((n) => n !== MCP_SERVER_NAME)

    const finish = (code: number | null) => {
      if (finished) return
      finished = true
      abort.abort()
      if (child && child.exitCode === null) child.kill('SIGTERM')
      secrets.cleanup()
      q.push({ type: 'exit', code })
      q.close()
    }
    const fail = (message: string) => {
      q.push({ type: 'error', message })
      finish(1)
    }
    // Server je Lauf mit Zufallspasswort absichern (HTTP Basic, Nutzer "opencode"), sonst könnte jeder lokale Prozess ihn steuern
    const password = randomBytes(18).toString('base64url')
    const authHeader = 'Basic ' + Buffer.from(`opencode:${password}`).toString('base64')
    const api = async (path: string, body?: unknown): Promise<any> => {
      const res = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', authorization: authHeader },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: abort.signal
      })
      if (!res.ok) throw Object.assign(new Error(`OpenCode ${path}: HTTP ${res.status}`), { status: res.status })
      const t = await res.text()
      return t ? JSON.parse(t) : null
    }

    // Rückfrage von OpenCode → Projekt-Rechte prüfen bzw. Entscheidungskarte → Antwort an OpenCode
    const answerPermission = async (p: Record<string, any>) => {
      const id = String(p.id ?? '')
      if (!id) return
      const { toolName, input: toolInput } = opencodePermissionToTool(p, connectorServers)
      let reply: 'once' | 'reject' = 'reject'
      let message: string | undefined
      if (coordinator) {
        // Der Koordinator ändert nichts selbst; eine Rückfrage heißt: Schreiben oder Shell → ablehnen, ohne Karte
        await api(`/permission/${encodeURIComponent(id)}/reply`, { reply, message: 'The coordinator works read-only. Start a thread for changes (thread_start).' }).catch(() => undefined)
        return
      }
      try {
        const ans = await askHarnessPermission({ projectId: input.projectId, threadId: input.threadId }, toolName, toolInput, abort.signal)
        if (ans.behavior === 'allow') reply = 'once'
        else message = ans.message
      } catch (err) {
        if (finished) return
        message = `Permission check failed: ${(err as Error).message}`
      }
      try {
        await api(`/permission/${encodeURIComponent(id)}/reply`, { reply, ...(message ? { message } : {}) })
      } catch (err) {
        if (!finished) q.push({ type: 'error', message: tr('OpenCode permission request not answered: {error}', { error: (err as Error).message }) })
      }
    }

    const run = async () => {
      // `opencode serve` startet der Adapter selbst (nicht über spawnJsonlRun) → entfernte Orte gehen noch nicht
      if (input.location.kind !== 'local') return fail(tr('OpenCode only runs locally so far (work location “{location}”).', { location: `${input.location.kind}${input.location.host ? ':' + input.location.host : ''}` }))
      const port = await freePort()
      base = `http://127.0.0.1:${port}`
      const perms = coordinator ? null : permissionsForRun(input.projectId)
      const ol = await ollamaStatus().catch(() => null)
      const extras: OpenCodeConfigExtras = {
        permission: coordinator ? OPENCODE_COORDINATOR_PERMISSION : perms ? opencodePermissionConfig(perms, connectorServers) : undefined,
        ollamaModels: ol?.running ? ol.models : undefined,
        ollamaBaseUrl: ol?.baseUrl,
        // Passwort aus der Umgebung des Servers tilgen, bevor Shell-Befehle laufen (siehe OPENCODE_ENV_SCRUB_PLUGIN)
        plugins: [pathToFileURL(secrets.writeFile('leitstand-env-scrub.js', OPENCODE_ENV_SCRUB_PLUGIN)).href]
      }
      const l = launchable(guardHarnessCmd(bin), ['serve', '--port', String(port), '--hostname', '127.0.0.1'])
      child = spawn(l.cmd, l.args, {
        cwd: input.location.cwd,
        env: { ...process.env, PATH: childPathEnv(), ...input.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig(input, extras, secrets.ref)), OPENCODE_SERVER_PASSWORD: password },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsVerbatimArguments: l.windowsVerbatimArguments,
        windowsHide: true
      })
      let stderr = ''
      child.stderr?.on('data', (d) => (stderr = (stderr + String(d)).slice(-2000)))
      child.on('error', (err) =>
        fail((err as NodeJS.ErrnoException).code === 'ENOENT' ? tr('OpenCode is not installed (opencode not found)') : `OpenCode: ${err.message}`)
      )
      child.on('close', (code) => {
        if (!finished) fail(stderr ? tr('OpenCode server exited (code {code}):\n{stderr}', { code, stderr: stderr.trim() }) : tr('OpenCode server exited (code {code})', { code }))
      })
      // Warten, bis der Server antwortet
      let up = false
      for (let i = 0; i < 60 && !finished; i++) {
        try {
          await api('/config')
          up = true
          break
        } catch {
          await sleep(250)
        }
      }
      if (!up) return fail(tr('OpenCode server does not start'))

      if (!sessionId) {
        const s = await api('/session', { title: input.prompt.slice(0, 60) })
        sessionId = String(s.id)
      }
      q.push({ type: 'session', sessionId })
      const parser = new OpenCodeEventParser(sessionId)

      // Events abonnieren, bevor der Auftrag rausgeht
      const evRes = await fetch(base + '/event', { signal: abort.signal, headers: { accept: 'text/event-stream', authorization: authHeader } })
      const sse = new SseParser()
      const reader = evRes.body!.getReader()
      const decoder = new TextDecoder()
      const pump = (async () => {
        while (!finished) {
          const { value, done } = await reader.read()
          if (done) break
          for (const ev of sse.push(decoder.decode(value, { stream: true }))) {
            if (ev.type === 'permission.asked' && ev.properties?.sessionID === sessionId) {
              void answerPermission(ev.properties)
              continue
            }
            for (const he of parser.parse(ev)) {
              q.push(he)
              if (he.type === 'result') return finish(0)
            }
          }
        }
      })().catch(() => {})

      const body = {
        parts: [{ type: 'text', text: input.prompt }],
        ...(input.effort ? { variant: input.effort } : {}),
        ...(splitModel(input.model) ? { model: splitModel(input.model) } : {}),
        ...(input.systemContext.trim() ? { system: input.systemContext } : {})
      }
      try {
        await api(`/session/${sessionId}/prompt_async`, body)
      } catch (err) {
        if ((err as any).status === 404) void api(`/session/${sessionId}/message`, body).catch((e) => !finished && fail(String(e.message)))
        else throw err
      }
      await pump
    }
    run().catch((err) => {
      if (!finished) fail(`OpenCode: ${(err as Error).message}`)
    })

    return {
      events: q,
      async stop() {
        if (finished) return
        if (sessionId && base) {
          try {
            await fetch(`${base}/session/${sessionId}/abort`, { method: 'POST', headers: { authorization: authHeader } })
          } catch {
            /* egal */
          }
        }
        child?.kill('SIGINT')
        await sleep(300)
        finish(null)
      }
    }
  }
}
