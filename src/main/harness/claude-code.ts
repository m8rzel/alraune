// Adapter für Claude Code: `claude -p --output-format stream-json --verbose` im Arbeitsordner des Threads.
// Geprüft gegen claude 2.1.348 (`claude --help`). Der Auftrag geht über stdin, damit variadische Optionen
// (--allowedTools, --mcp-config) ihn nicht verschlucken und Aufträge mit führendem "-" funktionieren.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HarnessInfo } from '@shared/types'
import { MCP_SERVER_NAME, MCP_TOOL_NAMES } from '../mcp/endpoint'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from './types'
import { changedFileOf, extractVersion, findBinary, runQuiet, spawnJsonlRun, summarizeToolUse, toolOutputText } from './util'

/** Werkzeuge, die ohne Rückfrage laufen dürfen. Bash & Co. gehen über die Rechte-Anfrage (permission_request). */
export function claudeAllowedTools(withMcp: boolean): string[] {
  const base = ['Read', 'Glob', 'Grep', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'TodoWrite']
  if (!withMcp) return base
  const mcp = Object.values(MCP_TOOL_NAMES)
    .filter((n) => n !== MCP_TOOL_NAMES.permissionRequest)
    .map((n) => `mcp__${MCP_SERVER_NAME}__${n}`)
  return [...base, ...mcp]
}

/** MCP-Konfiguration für Claude Code (enthält das Bearer-Token – nie als Argument übergeben). */
export function claudeMcpConfig(input: HarnessRunInput): string {
  return JSON.stringify({
    mcpServers: {
      [MCP_SERVER_NAME]: { type: 'http', url: input.mcp.url, headers: { Authorization: `Bearer ${input.mcp.token}` } }
    }
  })
}

/**
 * Baut die Argumente. mcpConfigPath zeigt auf eine Datei mit Rechten 0600, damit das Token nicht in der
 * Prozessliste (ps) steht.
 */
export function buildClaudeArgs(input: HarnessRunInput, extraArgs: string[] = [], mcpConfigPath?: string): string[] {
  const withMcp = !!input.mcp?.url
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  if (input.model) args.push('--model', input.model)
  if (input.effort) args.push('--effort', input.effort)
  if (input.systemContext.trim()) args.push('--append-system-prompt', input.systemContext)
  if (withMcp) {
    if (!mcpConfigPath) throw new Error('MCP-Konfigurationsdatei fehlt')
    args.push('--mcp-config', mcpConfigPath)
    args.push('--permission-prompt-tool', `mcp__${MCP_SERVER_NAME}__${MCP_TOOL_NAMES.permissionRequest}`)
  }
  args.push(...extraArgs)
  // Variadische Option zuletzt; danach kommt kein Positionsargument (Auftrag über stdin).
  args.push('--allowedTools', claudeAllowedTools(withMcp).join(','))
  return args
}

/**
 * Übersetzt stream-json-Zeilen von Claude Code in HarnessEvents.
 * Zustandsbehaftet: Teil-Text (stream_event) wird als partial gemeldet, die fertige Assistenten-Nachricht als finaler Text.
 */
export class ClaudeStreamParser {
  parse(o: Record<string, any>): HarnessEvent[] {
    const out: HarnessEvent[] = []
    switch (o.type) {
      case 'system':
        if (o.subtype === 'init' && typeof o.session_id === 'string') out.push({ type: 'session', sessionId: o.session_id })
        break
      case 'stream_event': {
        if (o.parent_tool_use_id) break
        const ev = o.event ?? {}
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string')
          out.push({ type: 'text', text: ev.delta.text, partial: true })
        break
      }
      case 'assistant': {
        if (o.parent_tool_use_id) break // Teilagenten nicht im Thread zeigen
        const content = Array.isArray(o.message?.content) ? o.message.content : []
        for (const c of content) {
          if (c?.type === 'text' && typeof c.text === 'string' && c.text.length) out.push({ type: 'text', text: c.text })
          else if (c?.type === 'tool_use') {
            const name = String(c.name ?? 'tool')
            out.push({ type: 'tool_use', id: String(c.id ?? ''), name, input: c.input ?? {}, summary: summarizeToolUse(name, c.input) })
            const f = changedFileOf(name, c.input)
            if (f) out.push({ type: 'file_changed', path: f })
          }
        }
        if (o.error === 'rate_limit' || o.message?.error === 'rate_limit') out.push({ type: 'limit', message: 'Nutzungslimit erreicht' })
        break
      }
      case 'user': {
        if (o.parent_tool_use_id) break
        const content = Array.isArray(o.message?.content) ? o.message.content : []
        for (const c of content) {
          if (c?.type === 'tool_result')
            out.push({ type: 'tool_result', id: String(c.tool_use_id ?? ''), output: toolOutputText(c.content), isError: c.is_error === true })
        }
        break
      }
      case 'rate_limit_event': {
        const info = o.rate_limit_info ?? {}
        if (info.status === 'rejected') {
          const resetsAt = typeof info.resetsAt === 'number' ? new Date(info.resetsAt * 1000).toISOString() : undefined
          out.push({ type: 'limit', message: 'Nutzungslimit von Claude Code erreicht', resetsAt })
        }
        break
      }
      case 'result': {
        const isError = o.is_error === true || (typeof o.subtype === 'string' && o.subtype !== 'success')
        const text = typeof o.result === 'string' ? o.result : Array.isArray(o.errors) ? o.errors.join('\n') : ''
        if (isError && /usage limit|rate limit|limit reached|hit your limit/i.test(text)) out.push({ type: 'limit', message: text })
        out.push({ type: 'result', text, costUsd: typeof o.total_cost_usd === 'number' ? o.total_cost_usd : undefined, durationMs: typeof o.duration_ms === 'number' ? o.duration_ms : undefined, isError })
        break
      }
    }
    return out
  }
}

/** Zeitlimit für MCP-Werkzeugaufrufe in ms (Entscheidungen können lange offen sein). */
export const CLAUDE_MCP_TOOL_TIMEOUT = '86400000'

export interface ClaudeAdapterOptions {
  /** Pfad zur CLI; sonst Suche im erweiterten PATH. */
  binary?: string
  /** Zusätzliche Argumente, z. B. ['--permission-mode', 'acceptEdits'] für den Kurztest ohne MCP. */
  extraArgs?: string[]
}

const PLAN_LABELS: Record<string, string> = { max: 'Claude Max', pro: 'Claude Pro', team: 'Claude Team', enterprise: 'Claude Enterprise' }

export class ClaudeCodeAdapter implements HarnessAdapter {
  readonly id = 'claude-code' as const
  constructor(private opts: ClaudeAdapterOptions = {}) {}

  private bin(): string | null {
    return this.opts.binary ?? findBinary('claude')
  }

  async detect(): Promise<HarnessInfo> {
    const info: HarnessInfo = {
      id: 'claude-code',
      label: 'Claude Code',
      installed: false,
      binaryPath: null,
      version: null,
      loggedIn: null,
      plan: null,
      status: 'not_installed',
      detail: 'claude nicht gefunden',
      models: ['fable', 'opus', 'sonnet', 'haiku']
    }
    const bin = this.bin()
    if (!bin) return info
    info.installed = true
    info.binaryPath = bin
    const v = await runQuiet(bin, ['--version'])
    info.version = v ? extractVersion(v.stdout) : null
    // Nur lesend: `claude auth status --json`
    const s = await runQuiet(bin, ['auth', 'status', '--json'])
    try {
      const j = s ? JSON.parse(s.stdout) : null
      if (j && typeof j.loggedIn === 'boolean') {
        info.loggedIn = j.loggedIn
        const sub = typeof j.subscriptionType === 'string' ? j.subscriptionType : null
        info.plan = sub ? (PLAN_LABELS[sub] ?? `Claude ${sub}`) : j.authMethod === 'api_key' ? 'API-Key' : null
      }
    } catch {
      /* unbekannt */
    }
    info.status = info.loggedIn === false ? 'not_logged_in' : 'connected'
    info.detail = info.loggedIn === false ? 'Nicht angemeldet – im Terminal `claude` starten und anmelden' : null
    return info
  }

  start(input: HarnessRunInput): HarnessRun {
    const bin = this.bin() ?? 'claude'
    const parser = new ClaudeStreamParser()
    let cfgDir: string | null = null
    let cfgPath: string | undefined
    if (input.mcp?.url) {
      cfgDir = mkdtempSync(join(tmpdir(), 'leitstand-mcp-'))
      cfgPath = join(cfgDir, 'mcp.json')
      writeFileSync(cfgPath, claudeMcpConfig(input), { mode: 0o600 })
    }
    const cleanup = () => {
      if (cfgDir) rmSync(cfgDir, { recursive: true, force: true })
      cfgDir = null
    }
    return spawnJsonlRun({
      label: 'Claude Code',
      cmd: bin,
      args: buildClaudeArgs(input, this.opts.extraArgs, cfgPath),
      cwd: input.location.cwd,
      // decision_request/permission_request blockieren bis zur Antwort des Nutzers → MCP-Timeout auf 24 h
      env: { MCP_TOOL_TIMEOUT: CLAUDE_MCP_TOOL_TIMEOUT, ...input.env },
      stdin: input.prompt,
      onJson: (o) => parser.parse(o),
      onClose: () => {
        cleanup()
        return []
      }
    })
  }
}
