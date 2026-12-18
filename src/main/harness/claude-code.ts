// Adapter für Claude Code: `claude -p --output-format stream-json --verbose` im Arbeitsordner des Threads.
// Geprüft gegen claude 2.1.348 (`claude --help`). Der Auftrag geht über stdin, damit variadische Optionen
// (--allowedTools, --mcp-config) ihn nicht verschlucken und Aufträge mit führendem "-" funktionieren.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { McpServerSpec } from '@shared/api/hub'
import type { HarnessInfo } from '@shared/types'
import { getRepo } from '../context'
import { COORDINATOR_MCP_TOOL_NAMES, MCP_SERVER_NAME, MCP_TOOL_NAMES } from '../mcp/endpoint'
import { type ClaudePermissionArgs, claudePermissionArgs } from '../permissions/harness-args'
import { readClaudeUserSettings } from '../permissions/claude-user-settings'
import { permissionsForRun } from '../permissions/store'
import { parseClaudeRateLimitEvent } from '../quota/parse'
import { reportQuota, reportUsage } from '../quota/sink'
import { coordinatorExtraMcp, isCoordinatorRun, type HarnessAdapter, type HarnessEvent, type HarnessRun, type HarnessRunInput } from './types'
import { changedFileOf, extractVersion, findBinary, runQuiet, spawnJsonlRun, summarizeToolUse, toolOutputImages, toolOutputText, withImages } from './util'

/**
 * Werkzeuge, die ohne Rückfrage laufen dürfen. Mit Leitstand-MCP gehen Bash und Schreibzugriffe (Edit/Write/…) über die
 * Rechte-Anfrage (permission_request): der Leitstand erlaubt im Arbeitsordner ohne Karte, fragt aber bei
 * ausführungsrelevanten Dateien (.git/, Hooks, .envrc …). Ohne MCP gibt es keine Rückfrage → Schreiben vorab erlaubt.
 */
export function claudeAllowedTools(withMcp: boolean, readsViaLeitstand = false): string[] {
  // readsViaLeitstand: Lesen außerhalb des Arbeitsordners über permission_request (Schlüssel/Anmeldedaten werden gefragt)
  const base = withMcp && readsViaLeitstand ? ['TodoWrite'] : ['Read', 'Glob', 'Grep', 'TodoWrite']
  if (!withMcp) return [...base, 'Edit', 'MultiEdit', 'Write', 'NotebookEdit']
  const mcp = Object.values(MCP_TOOL_NAMES)
    .filter((n) => n !== MCP_TOOL_NAMES.permissionRequest)
    .map((n) => `mcp__${MCP_SERVER_NAME}__${n}`)
  return [...base, ...mcp]
}

/** Connectors (extraMcp) als Claude-Code-MCP-Einträge. Werte (Kopfzeilen, Umgebung) nur in der 0600-Datei. */
export function claudeExtraMcpServers(extra: McpServerSpec[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const c of extra) {
    if (c.name === MCP_SERVER_NAME) continue
    if (c.transport === 'http' && c.url) out[c.name] = { type: 'http', url: c.url, ...(c.headers && Object.keys(c.headers).length ? { headers: c.headers } : {}) }
    else if (c.transport === 'stdio' && c.command) out[c.name] = { type: 'stdio', command: c.command, args: c.args ?? [], ...(c.env && Object.keys(c.env).length ? { env: c.env } : {}) }
  }
  return out
}

/** MCP-Konfiguration für Claude Code (enthält das Bearer-Token und Connector-Werte – nie als Argument übergeben). */
export function claudeMcpConfig(input: HarnessRunInput): string {
  const servers: Record<string, unknown> = claudeExtraMcpServers(input.extraMcp)
  if (input.mcp?.url) servers[MCP_SERVER_NAME] = { type: 'http', url: input.mcp.url, headers: { Authorization: `Bearer ${input.mcp.token}` } }
  return JSON.stringify({ mcpServers: servers })
}

/** Braucht der Lauf eine MCP-Konfigurationsdatei (Leitstand oder Connectors)? */
export function claudeNeedsMcpConfig(input: HarnessRunInput): boolean {
  return !!input.mcp?.url || Object.keys(claudeExtraMcpServers(input.extraMcp)).length > 0
}

/** Eingebaute Werkzeuge des Koordinators: nur lesen und recherchieren. */
export const CLAUDE_COORDINATOR_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch']

/**
 * Koordinator: nur lesende Werkzeuge plus die Koordinator-Werkzeuge des Leitstands. Keine Rechte-Abfrage – was nicht
 * erlaubt ist, lehnt die CLI im Hintergrundbetrieb ab. Einstellungen nur aus dem Projekt (wie zuvor im Agent SDK).
 */
/**
 * Skills der Leitstand-Bibliothek für einen Lauf: temporärer Ordner mit .claude/skills/<name> als Verknüpfung auf die
 * Bibliothek. Claude lädt Skills aus Ordnern, die per --add-dir dazukommen. Gibt den Ordner zurück (zum Aufräumen).
 */
export function claudeSkillsDir(skills: HarnessRunInput['skills']): string | null {
  if (!skills?.length) return null
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-skills-'))
  const target = join(dir, '.claude', 'skills')
  mkdirSync(target, { recursive: true })
  for (const s of skills) symlinkSync(s.dir, join(target, s.name), 'dir')
  return dir
}

export function buildClaudeCoordinatorArgs(input: HarnessRunInput, mcpConfigPath?: string, warm = false, skillsDir?: string | null): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']
  // Vorgewärmt: Nachricht kommt später als stream-json-Zeile über stdin
  if (warm) args.push('--input-format', 'stream-json')
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  if (input.model) args.push('--model', input.model)
  if (input.effort) args.push('--effort', input.effort)
  if (input.systemContext.trim()) args.push('--append-system-prompt', input.systemContext)
  if (input.mcp?.url) {
    if (!mcpConfigPath) throw new Error('MCP-Konfigurationsdatei fehlt')
    args.push('--mcp-config', mcpConfigPath, '--strict-mcp-config')
  }
  args.push('--setting-sources', 'project', '--permission-mode', 'default')
  if (skillsDir) args.push('--add-dir', skillsDir)
  args.push('--tools', CLAUDE_COORDINATOR_TOOLS.join(','))
  args.push('--disallowedTools', 'Bash,Edit,Write,MultiEdit,NotebookEdit')
  const mcp = input.mcp?.url
    ? [...COORDINATOR_MCP_TOOL_NAMES.map((n) => `mcp__${MCP_SERVER_NAME}__${n}`), ...(input.extraMcp ?? []).filter((c) => c.name !== MCP_SERVER_NAME).map((c) => `mcp__${c.name}`)]
    : []
  args.push('--allowedTools', [...CLAUDE_COORDINATOR_TOOLS, ...mcp].join(','))
  return args
}

/**
 * Plugins der Leitstand-Bibliothek: ihre Fassung aus der Claude-Konfiguration für diesen Lauf abschalten (--settings,
 * schreibt nichts) und die aktiven aus Leitstands Kopie laden (--plugin-dir). So greift die Auswahl je Thread.
 */
export function claudePluginArgs(input: HarnessRunInput): string[] {
  if (input.location.kind !== 'local') return []
  const args: string[] = []
  if (input.managedPlugins?.length) args.push('--settings', JSON.stringify({ enabledPlugins: Object.fromEntries(input.managedPlugins.map((id) => [id, false])) }))
  for (const p of input.plugins ?? []) args.push('--plugin-dir', p.dir)
  return args
}

/**
 * Baut die Argumente. mcpConfigPath zeigt auf eine Datei mit Rechten 0600, damit das Token nicht in der
 * Prozessliste (ps) steht.
 */
export function buildClaudeArgs(input: HarnessRunInput, extraArgs: string[] = [], mcpConfigPath?: string, perms?: ClaudePermissionArgs, warm = false): string[] {
  const withMcp = !!input.mcp?.url
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']
  // Vorgewärmt: Auftrag kommt später als stream-json-Zeile über stdin
  if (warm) args.push('--input-format', 'stream-json')
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId)
  if (input.model) args.push('--model', input.model)
  if (input.effort) args.push('--effort', input.effort)
  if (input.systemContext.trim()) args.push('--append-system-prompt', input.systemContext)
  if (claudeNeedsMcpConfig(input)) {
    if (!mcpConfigPath) throw new Error('MCP-Konfigurationsdatei fehlt')
    args.push('--mcp-config', mcpConfigPath)
  }
  // Connector-Werkzeuge (mcp__<name>__*) sind nicht vorab erlaubt: sie gehen über die Rechte-Abfrage (Projekt-Rechte/Karte)
  if (withMcp) args.push('--permission-prompt-tool', `mcp__${MCP_SERVER_NAME}__${MCP_TOOL_NAMES.permissionRequest}`)
  // Rechte-Modus fest auf „default“, damit eine Nutzer-Einstellung (acceptEdits/bypassPermissions) die Rückfrage nicht umgeht.
  // Stufe „Frei“ ohne Sperren: bypassPermissions (keine Rückfrage, auch nicht über den Leitstand).
  if (!extraArgs.includes('--permission-mode')) {
    if (perms?.permissionMode === 'bypassPermissions') args.push('--permission-mode', 'bypassPermissions')
    else if (withMcp) args.push('--permission-mode', 'default')
  }
  // Projekt-Rechte (src/main/permissions): abgelehnte Muster, erlaubte Ordner. Variadisch, aber jeweils von einer Option gefolgt.
  if (perms?.disallowedTools.length) args.push('--disallowedTools', perms.disallowedTools.join(','))
  if (perms?.addDirs.length) args.push('--add-dir', ...perms.addDirs)
  args.push(...claudePluginArgs(input))
  args.push(...extraArgs)
  // Variadische Option zuletzt; danach kommt kein Positionsargument (Auftrag über stdin).
  // Mit Leitstand-MCP keine Bash-Pauschalen: jeder Befehl geht über permission_request (Wrapper, Pfade und Optionen werden dort geprüft)
  const permAllowed = (perms?.allowedTools ?? []).filter((t) => !(withMcp && t.startsWith('Bash(')))
  args.push('--allowedTools', [...claudeAllowedTools(withMcp, !!perms?.readsViaLeitstand), ...permAllowed].join(','))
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
        if (o.parent_tool_use_id) break // Teilagenten nicht im Thread zeigen
        const content = Array.isArray(o.message?.content) ? o.message.content : []
        // Von der CLI erzeugte Fehlermeldung („API Error: …“, Modell <synthetic>) ist keine Antwort des Modells
        // `error` allein reicht nicht: bei max_output_tokens trägt die Nachricht echten (abgeschnittenen) Modelltext
        const synthetic = o.message?.model === '<synthetic>' || o.isApiErrorMessage === true
        // Synthetische Limit-Meldung: das limit-Ereignis unten deckt sie ab, ihr Text ist keine Antwort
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
        if (o.error === 'rate_limit' || o.message?.error === 'rate_limit') out.push({ type: 'limit', message: 'Nutzungslimit erreicht' })
        break
      }
      case 'user': {
        if (o.parent_tool_use_id) break
        const content = Array.isArray(o.message?.content) ? o.message.content : []
        for (const c of content) {
          if (c?.type === 'tool_result')
            out.push(withImages({ type: 'tool_result', id: String(c.tool_use_id ?? ''), output: toolOutputText(c.content), isError: c.is_error === true }, toolOutputImages(c.content)))
        }
        break
      }
      case 'rate_limit_event': {
        // Füllstand an den Kontingent-Dienst (Seitenkanal, HarnessEvent kennt noch keinen Kontingent-Typ)
        const snap = parseClaudeRateLimitEvent(o)
        if (snap) reportQuota('claude-code', snap)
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
        const u = o.usage
        let tokens: { inputTokens: number; outputTokens: number } | undefined
        if (u && typeof u === 'object') {
          const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
          tokens = {
            inputTokens: n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens),
            outputTokens: n(u.output_tokens)
          }
          reportUsage('claude-code', tokens)
        }
        out.push({ type: 'result', text, costUsd: typeof o.total_cost_usd === 'number' ? o.total_cost_usd : undefined, durationMs: typeof o.duration_ms === 'number' ? o.duration_ms : undefined, isError, ...tokens })
        break
      }
    }
    return out
  }
}

// ---------- Projekt-Konfiguration im Worktree ----------
// Threads laufen in einem Git-Worktree, der nur Eingechecktes enthält. Nicht eingecheckte Skills/Slash-Befehle
// (.claude/skills, .claude/commands) und git-ignorierte lokale Einstellungen (Hooks/Rechte in .claude/settings.local.json,
// CLAUDE.local.md) fehlten dort (live geprüft mit claude 2.1.348). Abhilfe: --add-dir <Projektordner> (Claude lädt Skills und
// Befehle auch aus zusätzlichen Ordnern, live geprüft) und Kopie der git-ignorierten Dateien (tauchen so nicht als Änderung auf).

/** Dateien, die in den Worktree kopiert werden, wenn sie dort fehlen und git-ignoriert sind. */
export const CLAUDE_LOCAL_FILES = ['.claude/settings.local.json', 'CLAUDE.local.md']

const samePath = (a: string, b: string) => {
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return a === b
  }
}

/** Projektordner, wenn der lokale Lauf in einem anderen Ordner (Worktree) stattfindet; sonst null. */
export function claudeWorktreeProjectDir(projectPath: string | null | undefined, input: Pick<HarnessRunInput, 'location'>): string | null {
  if (!projectPath || input.location.kind !== 'local' || !existsSync(projectPath)) return null
  return samePath(projectPath, input.location.cwd) ? null : projectPath
}

/** Kopiert git-ignorierte lokale Claude-Dateien aus dem Projektordner in den Worktree (nur wenn dort fehlend). Liefert die kopierten. */
export function syncIgnoredClaudeFiles(projectDir: string, cwd: string): string[] {
  const out: string[] = []
  for (const rel of CLAUDE_LOCAL_FILES) {
    const src = join(projectDir, rel)
    const dst = join(cwd, rel)
    if (!existsSync(src) || existsSync(dst)) continue
    try {
      // nur ignorierte Dateien: sonst stünden sie als neue Datei in den Änderungen des Threads
      execFileSync('git', ['-C', cwd, 'check-ignore', '-q', '--no-index', rel], { stdio: 'ignore', timeout: 5000 })
    } catch {
      continue
    }
    if (rel === '.claude/settings.local.json') {
      // Rechte nicht mitkopieren. Achtung: Claude liest permissions.allow aus dem Projektordner trotzdem (echt geprüft) – siehe notEnforced in harness-args.ts.
      // Hooks, env usw. bleiben. Nicht lesbares JSON wird gar nicht kopiert.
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

/** Zeitlimit für MCP-Werkzeugaufrufe in ms (Entscheidungen können lange offen sein). */
export const CLAUDE_MCP_TOOL_TIMEOUT = '86400000'

export interface ClaudeAdapterOptions {
  /** Pfad zur CLI; sonst Suche im erweiterten PATH. */
  binary?: string
  /** Zusätzliche Argumente, z. B. ['--permission-mode', 'acceptEdits'] für den Kurztest ohne MCP. */
  extraArgs?: string[]
}

const PLAN_LABELS: Record<string, string> = { max: 'Claude Max', pro: 'Claude Pro', team: 'Claude Team', enterprise: 'Claude Enterprise' }

/** Auftrag als stream-json-Zeile für einen vorgewärmten Prozess (`--input-format stream-json`). */
export function claudeStreamJsonPrompt(prompt: string): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n'
}

/** Vorgewärmte Prozesse höchstens so lange halten, danach beenden (Speicher, Sitzungsstand). */
export const CLAUDE_WARM_TTL_MS = 10 * 60_000
/** Höchstens so viele vorgewärmte Prozesse gleichzeitig (älteste fliegen raus). */
export const CLAUDE_WARM_MAX = 2

interface WarmRun {
  key: string
  run: HarnessRun
  timer: ReturnType<typeof setTimeout>
}

export class ClaudeCodeAdapter implements HarnessAdapter {
  readonly id = 'claude-code' as const
  /** Je Thread höchstens ein vorgewärmter Prozess (Einfügereihenfolge = Alter). */
  private warm = new Map<string, WarmRun>()
  constructor(private opts: ClaudeAdapterOptions = {}) {}

  /** Alles, was den Prozess bestimmt, außer dem Auftrag: gleicher Schlüssel → vorgewärmter Prozess passt. */
  private warmKey(input: HarnessRunInput): string {
    const { prompt: _prompt, ...rest } = input
    return JSON.stringify({ ...rest, perms: permissionsForRun(input.projectId), bin: this.bin(), extra: this.opts.extraArgs ?? [] })
  }

  prewarm(input: HarnessRunInput): void {
    // Nur lokal: entfernte Läufe gehen über eine Boot-Präambel auf stdin (der Koordinator läuft immer lokal)
    if (input.location.kind !== 'local') return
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

  /** Beendet vorgewärmte Prozesse; das Versprechen erfüllt sich, wenn sie weg sind (Temp-Konfiguration aufgeräumt). */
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
    // Koordinator: eigener Aufruf (nur lesend); vorgewärmt wie Threads, wenn alles außer der Nachricht gleich ist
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

  private spawn(input: HarnessRunInput, warm: boolean): HarnessRun {
    const bin = this.bin() ?? 'claude'
    const parser = new ClaudeStreamParser()
    const perms = permissionsForRun(input.projectId)
    // ~/.claude/settings.json nur lesen: verbietet sie bypassPermissions, bleibt es bei der Rückfrage über den Leitstand
    let permArgs = perms ? claudePermissionArgs(perms, !readClaudeUserSettings()?.bypassDisabled) : undefined
    // Worktree: Skills/Befehle aus dem Projektordner mitladen, ignorierte lokale Einstellungen kopieren
    const projectDir = claudeWorktreeProjectDir(projectPathOf(input.projectId), input)
    if (projectDir) {
      try {
        syncIgnoredClaudeFiles(projectDir, input.location.cwd)
      } catch {
        /* Kopie ist eine Hilfe, kein Muss */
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
      // Nur die Verknüpfungen entfernen, nie ihr Ziel (rmSync folgt Verknüpfungen nicht)
      if (skillsDir) rmSync(skillsDir, { recursive: true, force: true })
    }
    return spawnJsonlRun({
      label: 'Claude Code',
      cmd: bin,
      args: buildClaudeArgs(input, this.opts.extraArgs, cfgPath, permArgs, warm),
      cwd: input.location.cwd,
      location: input.location,
      // decision_request/permission_request blockieren bis zur Antwort des Nutzers → MCP-Timeout auf 24 h
      env: { MCP_TOOL_TIMEOUT: CLAUDE_MCP_TOOL_TIMEOUT, ...input.env },
      ...(warm ? { deferStdin: true } : { stdin: input.prompt }),
      onJson: (o) => parser.parse(o),
      onClose: () => {
        cleanup()
        return []
      }
    })
  }

  /** Koordinator-Lauf: Leitstand-MCP plus eingeschaltete Connectors (nur lesend über den Proxy), keine Projekt-Rechte. */
  private startCoordinator(raw: HarnessRunInput, warm = false): HarnessRun {
    const input = { ...raw, extraMcp: coordinatorExtraMcp(raw) }
    const parser = new ClaudeStreamParser()
    const skillsDir = claudeSkillsDir(input.skills)
    let cfgDir: string | null = null
    let cfgPath: string | undefined
    if (input.mcp?.url) {
      cfgDir = mkdtempSync(join(tmpdir(), 'leitstand-mcp-'))
      cfgPath = join(cfgDir, 'mcp.json')
      // Connectors: nur die eingeschalteten, über den Proxy (der lässt im Koordinator nur lesende Werkzeuge durch)
      writeFileSync(cfgPath, claudeMcpConfig(input), { mode: 0o600 })
    }
    return spawnJsonlRun({
      label: 'Claude Code',
      cmd: this.bin() ?? 'claude',
      args: buildClaudeCoordinatorArgs(input, cfgPath, warm, skillsDir),
      cwd: input.location.cwd,
      location: input.location,
      env: { MCP_TOOL_TIMEOUT: CLAUDE_MCP_TOOL_TIMEOUT, ...input.env },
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
