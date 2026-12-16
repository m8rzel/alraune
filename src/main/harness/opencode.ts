// Adapter für OpenCode: startet `opencode serve` im Arbeitsordner und spricht dessen HTTP-API.
// `opencode serve` (1.19.6) live geprüft: Endpunkte und Basic-Auth; ein echter Prompt-Lauf noch nicht. Nach der offiziellen Doku
// (opencode.ai/docs/server): POST /session, POST /session/:id/prompt_async (Fallback /message),
// POST /session/:id/abort, GET /event (Server-Sent Events: message.updated, message.part.updated,
// session.idle, session.error). MCP-Anbindung über OPENCODE_CONFIG_CONTENT (Konfiguration als JSON).
// Je Lauf ein eigener Server; die Sitzung liegt bei OpenCode auf der Platte und wird per ID fortgesetzt.
import { randomBytes } from 'node:crypto'
import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { HarnessInfo } from '@shared/types'
import { MCP_SERVER_NAME } from '../mcp/endpoint'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from './types'
import { AsyncQueue, childPathEnv, extractVersion, findBinary, runQuiet, summarizeToolUse } from './util'

export function opencodeConfig(input: HarnessRunInput): Record<string, unknown> {
  const cfg: Record<string, unknown> = { $schema: 'https://opencode.ai/config.json' }
  if (input.mcp?.url)
    cfg.mcp = { [MCP_SERVER_NAME]: { type: 'remote', url: input.mcp.url, enabled: true, headers: { Authorization: `Bearer ${input.mcp.token}` } } }
  return cfg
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
            const msg = String(info.error.data?.message ?? info.error.name ?? 'Fehler')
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
            out.push({ type: 'tool_result', id, output: String(st.status === 'error' ? (st.error ?? 'Fehler') : (st.output ?? '')), isError: st.status === 'error' })
          }
        }
        break
      }
      case 'todo.updated':
        if (p.sessionID === this.sessionId && Array.isArray(p.todos))
          out.push({ type: 'tool_use', id: `todo-${Date.now()}`, name: 'todowrite', input: { todos: p.todos }, summary: 'Aktualisiert die Checkliste' })
        break
      case 'session.error': {
        if (p.sessionID && p.sessionID !== this.sessionId) break
        const msg = String(p.error?.data?.message ?? p.error?.name ?? 'OpenCode-Fehler')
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
      detail: 'opencode nicht gefunden (z. B. `brew install sst/tap/opencode`)',
      models: ['openrouter/anthropic/claude-sonnet-4', 'ollama/qwen3-coder']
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
    info.plan = creds > 0 ? `Zugänge in OpenCode (${creds})` : key ? 'API-Key' : null
    info.status = 'connected'
    info.detail = info.loggedIn ? null : 'Keine Zugänge hinterlegt – im Terminal `opencode auth login` ausführen (lokale Modelle über Ollama gehen auch ohne)'
    return info
  }

  start(input: HarnessRunInput): HarnessRun {
    const q = new AsyncQueue<HarnessEvent>()
    const bin = this.bin() ?? 'opencode'
    let child: ChildProcess | null = null
    let base = ''
    let sessionId: string | null = input.resumeSessionId ?? null
    let finished = false
    const abort = new AbortController()

    const finish = (code: number | null) => {
      if (finished) return
      finished = true
      abort.abort()
      if (child && child.exitCode === null) child.kill('SIGTERM')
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

    const run = async () => {
      const port = await freePort()
      base = `http://127.0.0.1:${port}`
      child = spawn(bin, ['serve', '--port', String(port), '--hostname', '127.0.0.1'], {
        cwd: input.location.cwd,
        env: { ...process.env, PATH: childPathEnv(), ...input.env, OPENCODE_CONFIG_CONTENT: JSON.stringify(opencodeConfig(input)), OPENCODE_SERVER_PASSWORD: password },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let stderr = ''
      child.stderr?.on('data', (d) => (stderr = (stderr + String(d)).slice(-2000)))
      child.on('error', (err) =>
        fail((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'OpenCode ist nicht installiert (opencode nicht gefunden)' : `OpenCode: ${err.message}`)
      )
      child.on('close', (code) => {
        if (!finished) fail(`OpenCode-Server beendet (Code ${code})${stderr ? `:\n${stderr.trim()}` : ''}`)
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
      if (!up) return fail('OpenCode-Server startet nicht')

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
            for (const he of parser.parse(ev)) {
              q.push(he)
              if (he.type === 'result') return finish(0)
            }
          }
        }
      })().catch(() => {})

      const body = {
        parts: [{ type: 'text', text: input.prompt }],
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
