// Import vorhandener MCP-Server aus den Konfigurationen der CLIs – NUR LESEND:
//   Claude Code: ~/.claude.json (mcpServers global, projects[<pfad>].mcpServers), <projekt>/.mcp.json
//   Codex:       $CODEX_HOME/config.toml bzw. ~/.codex/config.toml ([mcp_servers.*])
//   Gemini CLI:  ~/.gemini/settings.json und <projekt>/.gemini/settings.json (mcpServers)
//   OpenCode:    ~/.config/opencode/opencode.json[c] bzw. config.json und <projekt>/opencode.json[c] (mcp)
//   Grok Build:  $GROK_HOME/config.toml bzw. ~/.grok/config.toml und <projekt>/.grok/config.toml ([mcp_servers.*])
// Werte von Kopfzeilen/Umgebung gehen nur in den verschlüsselten Speicher (saveConnector), nie in DB-Klartext, Logs oder
// an die Oberfläche (Vorschau maskiert). Verweise auf Umgebungsvariablen (${VAR}, $VAR, {env:VAR}, env_http_headers …)
// werden beim Übernehmen aus der Umgebung der App aufgelöst. Argumente/URLs, die wie Geheimnisse aussehen, werden nicht
// übernommen (sie stünden sonst im Klartext in der DB).
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ConnectorImportCandidate, ConnectorImportResult, ConnectorView } from '@shared/api/hub'
import type { HarnessUserMcp } from '@shared/api/harness-mcp'
import { getRepo } from '../context'
import { listConnectors, saveConnector } from './connectors'
import { ConfigSyntaxError, parseJson, parseJsonc, parseTomlLite } from './toml-lite'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'
import { HARNESS_LABELS, type HarnessId } from '@shared/types'

type Source = ConnectorImportCandidate['source']
type Val = { raw: string; value: string | null; refs: string[] }

interface RawServer {
  source: Source
  origin: string
  originalName: string
  transport: ConnectorImportCandidate['transport']
  url: string | null
  command: string | null
  args: string[]
  headers: Record<string, Val>
  env: Record<string, Val>
  warnings: string[]
  disabled?: boolean
}

export interface ImportContext {
  home: string
  /** Projektordner (Leitstand-Projekte) für projektbezogene Dateien. */
  projectPaths: string[]
  env: Record<string, string | undefined>
  codexHome?: string
  grokHome?: string
}

export function defaultImportContext(): ImportContext {
  let projectPaths: string[] = []
  try {
    projectPaths = getRepo()
      .listProjects()
      .map((p) => p.path)
      .filter(Boolean)
  } catch {
    /* ohne Kontext keine Projekte */
  }
  return { home: homedir(), projectPaths, env: process.env, codexHome: process.env.CODEX_HOME, grokHome: process.env.GROK_HOME }
}

// ---------- Werte, Verweise, Geheimnisse ----------

/** Verweis-Schreibweisen je Quelle: Claude ${VAR}/${VAR:-x}, Gemini zusätzlich $VAR, OpenCode {env:VAR}, Codex keine. */
const REF_SYNTAX: Record<Source, { braces: boolean; dollar: boolean; opencode: boolean }> = {
  'claude-code': { braces: true, dollar: false, opencode: false },
  gemini: { braces: true, dollar: true, opencode: false },
  opencode: { braces: false, dollar: false, opencode: true },
  codex: { braces: false, dollar: false, opencode: false },
  // Grok expandiert ${VAR} und ${VAR:-x} in url, command, args, env und headers (user-guide 07)
  grok: { braces: true, dollar: false, opencode: false }
}

/** Verweise auflösen (Schreibweise je Quelle). value null = ein Verweis ist nicht auflösbar. */
export function resolveRefs(raw: string, env: ImportContext['env'], source: Source = 'claude-code'): Val {
  const syn = REF_SYNTAX[source]
  const refs: string[] = []
  let missing = false
  const sub = (name: string, def?: string) => {
    refs.push(name)
    const v = env[name]
    if (v !== undefined && v !== '') return v
    if (def !== undefined) return def
    missing = true
    return ''
  }
  let value = raw
  if (syn.braces) value = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, n: string, d?: string) => sub(n, d))
  if (syn.opencode) value = value.replace(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, n: string) => sub(n))
  if (syn.dollar) value = value.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, n: string) => sub(n))
  return { raw, value: missing ? null : value, refs }
}

const envRef = (name: string, env: ImportContext['env']): Val => ({ raw: `$${name}`, value: env[name] || null, refs: [name] })

const SECRET_NAME = /(api[-_]?key|apikey|token|secret|password|passwd|pwd|auth|bearer|credential|private[-_]?key|access[-_]?key|session)/i
const TOKEN_LIKE = /^(sk|pk|rk)[-_][A-Za-z0-9_-]{16,}$|^gh[pousr]_[A-Za-z0-9]{20,}$|^xox[abpors]-[A-Za-z0-9-]{10,}$|^glpat-[A-Za-z0-9_-]{16,}$|^ya29\.[A-Za-z0-9._-]{20,}$|^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/
const HIGH_ENTROPY = /^[A-Za-z0-9+/_=-]{32,}$/

/** Sieht ein Argument (bzw. das Argument nach einer Option) wie ein Geheimnis aus? */
export function secretArgIndexes(args: string[]): number[] {
  const out: number[] = []
  args.forEach((a, i) => {
    const eq = /^-{1,2}([A-Za-z0-9_-]+)=(.+)$/.exec(a)
    if (eq && SECRET_NAME.test(eq[1])) return out.push(i)
    const kv = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(a)
    if (kv && SECRET_NAME.test(kv[1])) return out.push(i)
    const prev = args[i - 1]
    if (prev && /^-{1,2}[A-Za-z0-9_-]+$/.test(prev) && SECRET_NAME.test(prev) && !a.startsWith('-')) return out.push(i)
    if (TOKEN_LIKE.test(a) || (HIGH_ENTROPY.test(a) && /[0-9]/.test(a) && /[A-Za-z]/.test(a) && !a.includes('/'))) out.push(i)
  })
  return out
}

/** URL mit geheim aussehenden Query-Parametern (?token=…, ?api_key=…) oder Zugangsdaten? */
export function urlSecretReason(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.username || u.password) return t('Credentials in the URL')
    for (const k of u.searchParams.keys()) if (SECRET_NAME.test(k) || k.toLowerCase() === 'key') return t('Parameter “{name}” in the URL', { name: k })
  } catch {
    return t('Invalid URL')
  }
  return null
}

export function maskValue(v: Val): string {
  if (v.refs.length) {
    const vars = v.refs.map((r) => '$' + r).join(', ')
    return v.value === null ? t('from {vars} (not set)', { vars }) : t('from {vars}', { vars })
  }
  return v.value ? `•••••• (${tn(v.value.length, '{count} character', '{count} characters')})` : t('empty')
}

const maskUrl = (url: string) => {
  try {
    const u = new URL(url)
    u.username = ''
    u.password = ''
    for (const k of [...u.searchParams.keys()]) u.searchParams.set(k, '••••')
    return u.toString()
  } catch {
    return '••••'
  }
}

// ---------- Quellen lesen ----------

const vals = (o: unknown, env: ImportContext['env'], source: Source): Record<string, Val> => {
  const out: Record<string, Val> = {}
  if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o)) if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = resolveRefs(String(v), env, source)
  return out
}
const strs = (a: unknown): string[] => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' || typeof x === 'number').map(String) : [])
const tilde = (p: string, home: string) => (p.startsWith(home) ? '~' + p.slice(home.length) : p)

/** Lese-/Syntaxfehler einer Datei: Meldung nur mit Pfad (~), Zeile und Spalte – nie mit Dateiinhalt. */
class ConfigFileError extends Error {}

function parseFile<T>(path: string, home: string, parse: (txt: string) => T): T {
  let txt: string
  try {
    txt = readFileSync(path, 'utf8')
  } catch {
    throw new ConfigFileError(t('{path}: not readable', { path: tilde(path, home) }))
  }
  try {
    return parse(txt)
  } catch (err) {
    if (err instanceof ConfigSyntaxError) throw new ConfigFileError(t('{path}: syntax error in line {line}, column {column}', { path: tilde(path, home), line: err.line, column: err.column }))
    throw new ConfigFileError(t('{path}: syntax error', { path: tilde(path, home) }))
  }
}

function readJson(path: string, home: string, jsonc = false): unknown | null {
  if (!existsSync(path)) return null
  return parseFile(path, home, jsonc ? parseJsonc : parseJson)
}

/** Claude Code / Gemini: mcpServers-Objekt. */
function fromMcpServers(source: Source, origin: string, servers: unknown, ctx: ImportContext): RawServer[] {
  const out: RawServer[] = []
  if (!servers || typeof servers !== 'object') return out
  for (const [name, def] of Object.entries(servers as Record<string, any>)) {
    if (!def || typeof def !== 'object') continue
    const warnings: string[] = []
    let transport: RawServer['transport'] = 'unknown'
    let url: string | null = null
    if (source === 'gemini') {
      if (def.httpUrl) (transport = 'http'), (url = String(def.httpUrl))
      else if (def.url) (transport = 'sse'), (url = String(def.url))
      else if (def.command) transport = 'stdio'
      if (def.cwd) warnings.push(t('Custom working folder (cwd) is not imported'))
    } else {
      const type = String(def.type ?? (def.command ? 'stdio' : def.url ? 'http' : ''))
      if (type === 'stdio' && def.command) transport = 'stdio'
      else if (type === 'http' || type === 'streamable-http') (transport = 'http'), (url = String(def.url ?? ''))
      else if (type === 'sse') (transport = 'sse'), (url = String(def.url ?? ''))
      if (def.headersHelper) warnings.push(t('headersHelper (headers from a script) is not imported'))
      if (def.oauth) warnings.push(t('OAuth settings of the source are not imported. If needed, choose “Sign-in: OAuth”'))
    }
    out.push({
      source,
      origin,
      originalName: name,
      transport,
      url,
      command: def.command ? String(def.command) : null,
      args: strs(def.args),
      headers: vals(def.headers, ctx.env, source),
      env: vals(def.env, ctx.env, source),
      warnings,
      disabled: def.disabled === true
    })
  }
  return out
}

function readClaude(ctx: ImportContext): RawServer[] {
  const out: RawServer[] = []
  const cfgPath = join(ctx.home, '.claude.json')
  const j = readJson(cfgPath, ctx.home) as Record<string, any> | null
  if (j) {
    out.push(...fromMcpServers('claude-code', '~/.claude.json (global)', j.mcpServers, ctx))
    for (const [p, v] of Object.entries((j.projects ?? {}) as Record<string, any>)) out.push(...fromMcpServers('claude-code', `~/.claude.json (${t('Project {path}', { path: tilde(p, ctx.home) })})`, v?.mcpServers, ctx))
  }
  for (const p of ctx.projectPaths) {
    const f = join(p, '.mcp.json')
    const m = readJson(f, ctx.home) as Record<string, any> | null
    if (m) out.push(...fromMcpServers('claude-code', tilde(f, ctx.home), m.mcpServers, ctx))
  }
  return out
}

function readCodex(ctx: ImportContext): RawServer[] {
  const f = join(ctx.codexHome || join(ctx.home, '.codex'), 'config.toml')
  if (!existsSync(f)) return []
  const toml = parseFile(f, ctx.home, parseTomlLite) as Record<string, any>
  const origin = tilde(f, ctx.home)
  const out: RawServer[] = []
  for (const [name, def] of Object.entries((toml.mcp_servers ?? {}) as Record<string, any>)) {
    if (!def || typeof def !== 'object') continue
    const warnings: string[] = []
    const env = vals(def.env, ctx.env, 'codex')
    // env_vars: aus der Umgebung durchgereichte Variablen
    for (const n of strs(def.env_vars)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n) && !env[n]) env[n] = envRef(n, ctx.env)
    const headers = vals(def.http_headers, ctx.env, 'codex')
    for (const [h, n] of Object.entries((def.env_http_headers ?? {}) as Record<string, string>)) headers[h] = envRef(String(n), ctx.env)
    if (def.bearer_token_env_var) {
      const v = envRef(String(def.bearer_token_env_var), ctx.env)
      headers.Authorization = { ...v, raw: `Bearer $${def.bearer_token_env_var}`, value: v.value === null ? null : `Bearer ${v.value}` }
    }
    if (def.cwd) warnings.push(t('Custom working folder (cwd) is not imported'))
    if (def.enabled_tools || def.disabled_tools || def.tools) warnings.push(t('Tool selection/approvals of the source are not imported (permissions per project in {product})', { product: PRODUCT_NAME }))
    out.push({
      source: 'codex',
      origin,
      originalName: name,
      transport: def.url ? 'http' : def.command ? 'stdio' : 'unknown',
      url: def.url ? String(def.url) : null,
      command: def.command ? String(def.command) : null,
      args: strs(def.args),
      headers,
      env,
      warnings,
      disabled: def.enabled === false
    })
  }
  return out
}

function readGrok(ctx: ImportContext): RawServer[] {
  const out: RawServer[] = []
  const files = [join(ctx.grokHome || join(ctx.home, '.grok'), 'config.toml'), ...ctx.projectPaths.map((p) => join(p, '.grok', 'config.toml'))]
  for (const f of files) {
    if (!existsSync(f)) continue
    const toml = parseFile(f, ctx.home, parseTomlLite) as Record<string, any>
    const origin = tilde(f, ctx.home)
    for (const [name, def] of Object.entries((toml.mcp_servers ?? {}) as Record<string, any>)) {
      if (!def || typeof def !== 'object') continue
      const warnings: string[] = []
      const headers = vals(def.headers, ctx.env, 'grok')
      if (def.bearer_token_env_var) {
        const v = envRef(String(def.bearer_token_env_var), ctx.env)
        headers.Authorization = { ...v, raw: `Bearer $${def.bearer_token_env_var}`, value: v.value === null ? null : `Bearer ${v.value}` }
      }
      if (def.bearer_token_file) warnings.push(t('bearer_token_file (token from a file) is not imported'))
      if (def.cwd) warnings.push(t('Custom working folder (cwd) is not imported'))
      if (def.tool_timeouts || def.tools) warnings.push(t('Tool settings of the source are not imported (permissions per project in {product})', { product: PRODUCT_NAME }))
      out.push({
        source: 'grok',
        origin,
        originalName: name,
        transport: def.url ? (String(def.transport ?? def.type ?? '') === 'sse' ? 'sse' : 'http') : def.command ? 'stdio' : 'unknown',
        url: def.url ? String(def.url) : null,
        command: def.command ? String(def.command) : null,
        args: strs(def.args),
        headers,
        env: vals(def.env, ctx.env, 'grok'),
        warnings,
        disabled: def.enabled === false
      })
    }
  }
  return out
}

function readGemini(ctx: ImportContext): RawServer[] {
  const out: RawServer[] = []
  const files = [join(ctx.home, '.gemini', 'settings.json'), ...ctx.projectPaths.map((p) => join(p, '.gemini', 'settings.json'))]
  for (const f of files) {
    const j = readJson(f, ctx.home, true) as Record<string, any> | null
    if (j) out.push(...fromMcpServers('gemini', tilde(f, ctx.home), j.mcpServers, ctx))
  }
  return out
}

function readOpenCode(ctx: ImportContext): RawServer[] {
  const out: RawServer[] = []
  // OpenCode liest die globale Konfiguration aus $XDG_CONFIG_HOME/opencode (sonst ~/.config/opencode) und zusätzlich $OPENCODE_CONFIG
  const dir = join(ctx.env.XDG_CONFIG_HOME || join(ctx.home, '.config'), 'opencode')
  const files = [
    ...['opencode.json', 'opencode.jsonc', 'config.json'].map((n) => join(dir, n)),
    ...(ctx.env.OPENCODE_CONFIG ? [ctx.env.OPENCODE_CONFIG] : []),
    ...ctx.projectPaths.flatMap((p) => ['opencode.json', 'opencode.jsonc'].map((n) => join(p, n)))
  ]
  for (const f of files) {
    const j = readJson(f, ctx.home, true) as Record<string, any> | null
    if (!j?.mcp || typeof j.mcp !== 'object') continue
    for (const [name, def] of Object.entries(j.mcp as Record<string, any>)) {
      if (!def || typeof def !== 'object') continue
      const cmd = strs(def.command)
      const warnings: string[] = []
      if (def.oauth) warnings.push(t('OAuth settings of the source are not imported. If needed, choose “Sign-in: OAuth”'))
      out.push({
        source: 'opencode',
        origin: tilde(f, ctx.home),
        originalName: name,
        transport: def.type === 'remote' ? 'http' : def.type === 'local' && cmd.length ? 'stdio' : 'unknown',
        url: def.type === 'remote' ? String(def.url ?? '') : null,
        command: cmd[0] ?? null,
        args: cmd.slice(1),
        headers: vals(def.headers, ctx.env, 'opencode'),
        env: vals(def.environment, ctx.env, 'opencode'),
        warnings,
        disabled: def.enabled === false
      })
    }
  }
  return out
}

// ---------- Kandidaten ----------

export function normalizeName(n: string): string {
  let s = n
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/_{2,}/g, '_')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 36)
  if (!s) s = 'server'
  if (s === 'leitstand') s = 'leitstand-import'
  return s
}

function fingerprint(x: { transport: string; url: string | null; command: string | null; args: string[] }): string {
  if (x.url) {
    try {
      const u = new URL(x.url)
      return `url:${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`
    } catch {
      return `url:${x.url}`
    }
  }
  return `cmd:${x.command ?? ''}\u0000${x.args.join('\u0000')}`
}

const candidateId = (r: RawServer) => `${r.source}|${r.origin}|${r.originalName}`

interface Prepared {
  candidate: ConnectorImportCandidate
  raw: RawServer
}

function readAll(ctx: ImportContext): { raws: RawServer[]; errors: string[] } {
  const raws: RawServer[] = []
  const errors: string[] = []
  for (const [label, fn] of [
    ['Claude Code', readClaude],
    ['Codex', readCodex],
    ['Gemini CLI', readGemini],
    ['OpenCode', readOpenCode],
    ['Grok Build', readGrok]
  ] as const) {
    try {
      raws.push(...fn(ctx))
    } catch (err) {
      // Nur Datei, Zeile und Spalte – nie Ausschnitte oder sonstige Fehlertexte (könnten Geheimnisse enthalten)
      errors.push(err instanceof ConfigFileError ? `${label}: ${err.message}` : `${label}: ${t('Configuration not readable')}`)
    }
  }
  return { raws, errors }
}

const READERS: Record<HarnessId, (ctx: ImportContext) => RawServer[]> = {
  'claude-code': readClaude,
  codex: readCodex,
  gemini: readGemini,
  opencode: readOpenCode,
  grok: readGrok
}

/**
 * Eigene MCP-Server je Harness für die Anzeige in den Einstellungen: nur Name, Art, Fundort und abgeschaltet.
 * Befehle, URLs, Kopfzeilen und Umgebung verlassen diese Funktion nicht. Kaputte/unlesbare Dateien → errors
 * (nur Pfad, Zeile, Spalte), die übrigen Harnesses werden trotzdem gelesen.
 */
export function listHarnessUserMcp(ctx: ImportContext = defaultImportContext()): HarnessUserMcp[] {
  return (Object.keys(READERS) as HarnessId[]).map((harness) => {
    try {
      const servers = READERS[harness](ctx).map((r) => ({ name: r.originalName, transport: r.transport, origin: r.origin, disabled: r.disabled === true }))
      return { harness, servers, errors: [] }
    } catch (err) {
      return { harness, servers: [], errors: [err instanceof ConfigFileError ? err.message : t('Configuration not readable')] }
    }
  })
}

function prepare(ctx: ImportContext, existing: ConnectorView[]): { items: Prepared[]; errors: string[] } {
  const { raws, errors } = readAll(ctx)
  const byPrint = new Map<string, string>() // fingerprint → vorhandener Name bzw. Kandidatenname
  for (const c of existing) byPrint.set(fingerprint({ transport: c.transport, url: c.url, command: c.command, args: c.args }), c.name)
  const existingPrints = new Set(byPrint.keys())
  const takenNames = new Set(existing.map((c) => c.name))
  const items: Prepared[] = []
  for (const r of raws) {
    const warnings = [...r.warnings]
    let status: ConnectorImportCandidate['status'] = 'new'
    let duplicateOf: string | null = null
    if (r.disabled) warnings.push(t('Turned off in the source'))
    if (r.transport === 'unknown' || ((r.transport === 'http' || r.transport === 'sse') && !r.url) || (r.transport === 'stdio' && !r.command)) {
      status = 'unsupported'
      warnings.push(t('Incomplete entry (neither command nor URL)'))
    }
    if (r.command && !r.command.startsWith('/') && r.command.includes('/')) {
      status = 'unsupported'
      warnings.push(t('Relative command path: cannot run without a working folder'))
    }
    const secretArgs = secretArgIndexes(r.args)
    if (secretArgs.length) {
      status = 'unsupported'
      warnings.push(t('An argument looks like a secret and would be stored in plain text in the database. Please enter it as an environment variable'))
    }
    const refRe = r.source === 'gemini' ? /\$\{?[A-Za-z_]/ : r.source === 'claude-code' || r.source === 'grok' ? /\$\{[A-Za-z_]/ : r.source === 'opencode' ? /\{env:/ : null
    if (refRe && r.args.some((a) => refRe.test(a))) {
      status = 'unsupported'
      warnings.push(t('An argument refers to an environment variable, which is not resolved at startup'))
    }
    if (r.url) {
      const why = urlSecretReason(r.url)
      if (why) {
        status = 'unsupported'
        warnings.push(t('{reason}: would be stored in plain text in the database', { reason: why }))
      }
      if (refRe?.test(r.url)) {
        status = 'unsupported'
        warnings.push(t('The URL refers to an environment variable'))
      }
    }
    const missing = [...Object.entries(r.headers), ...Object.entries(r.env)].filter(([, v]) => v.value === null).map(([k]) => k)
    if (missing.length) warnings.push(t('No value (variable not set), left out: {names}', { names: missing.join(', ') }))
    const fp = fingerprint(r)
    if (status !== 'unsupported' && byPrint.has(fp)) {
      status = 'duplicate'
      duplicateOf = byPrint.get(fp)!
      if (!existingPrints.has(fp)) warnings.push(t('Same server as “{name}” from another source', { name: duplicateOf }))
    }
    let name = normalizeName(r.originalName)
    if (status === 'new') {
      for (let k = 2; takenNames.has(name); k++) name = `${normalizeName(r.originalName).slice(0, 36)}-${k}`
      takenNames.add(name)
      byPrint.set(fp, name)
    }
    const secretSet = new Set(secretArgs)
    items.push({
      raw: r,
      candidate: {
        id: candidateId(r),
        source: r.source,
        origin: r.origin,
        originalName: r.originalName,
        name,
        transport: r.transport,
        url: r.url ? maskUrl(r.url) : null,
        command: r.command,
        args: r.args.map((a, i) => (secretSet.has(i) ? '••••••' : a)),
        headers: Object.entries(r.headers).map(([key, v]) => ({ key, masked: maskValue(v), resolved: v.value !== null })),
        env: Object.entries(r.env).map(([key, v]) => ({ key, masked: maskValue(v), resolved: v.value !== null })),
        status,
        duplicateOf,
        ...(status === 'duplicate' && !existingPrints.has(fp) ? { duplicateInScan: true } : {}),
        warnings
      }
    })
  }
  if (errors.length)
    items.push(
      ...errors.map((e, i) => ({
        raw: null as unknown as RawServer,
        candidate: {
          id: `error|${i}`,
          source: 'claude-code' as const,
          origin: e,
          originalName: '',
          name: '',
          transport: 'unknown' as const,
          url: null,
          command: null,
          args: [],
          headers: [],
          env: [],
          status: 'unsupported' as const,
          duplicateOf: null,
          warnings: [e]
        }
      }))
    )
  return { items, errors }
}

/** Vorschau: alle gefundenen Server, Werte maskiert, Dubletten markiert. */
export function scanImportCandidates(ctx: ImportContext = defaultImportContext()): ConnectorImportCandidate[] {
  return prepare(ctx, listConnectors()).items.map((x) => x.candidate)
}

/** Übernimmt die gewählten Kandidaten (liest die Quellen neu). Werte nur in den verschlüsselten Speicher. */
export function applyImport(ids: string[], ctx: ImportContext = defaultImportContext()): ConnectorImportResult {
  const { items } = prepare(ctx, listConnectors())
  const want = new Set(ids)
  const imported: ConnectorView[] = []
  const skipped: ConnectorImportResult['skipped'] = []
  for (const id of ids) if (!items.some((x) => x.candidate.id === id)) skipped.push({ id, reason: t('No longer found in the source') })
  // Server, die in diesem Durchgang wirklich gespeichert wurden (Fingerabdruck → Name)
  const importedPrints = new Map<string, string>()
  const taken = new Set(listConnectors().map((x) => x.name))
  for (const { candidate: c, raw } of items) {
    if (!want.has(c.id)) continue
    let name = c.name
    if (c.status === 'duplicate' && c.duplicateInScan) {
      // Gleicher Server aus einer anderen Quelle: nur übernehmen, wenn er in diesem Durchgang nicht schon gespeichert wurde
      // (das Original abgewählt oder beim Speichern gescheitert)
      const done = importedPrints.get(fingerprint(raw))
      if (done) {
        skipped.push({ id: c.id, reason: t('Already imported as “{name}”', { name: done }) })
        continue
      }
      name = normalizeName(raw.originalName)
      for (let k = 2; taken.has(name); k++) name = `${normalizeName(raw.originalName).slice(0, 36)}-${k}`
    } else if (c.status !== 'new') {
      skipped.push({ id: c.id, reason: c.status === 'duplicate' ? t('Already exists as “{name}”', { name: c.duplicateOf }) : c.warnings[0] ?? t('Cannot be imported') })
      continue
    }
    // Ein ersatzweise übernommener Server kann den vorgeschlagenen Namen eines späteren Kandidaten belegt haben
    for (let k = 2; taken.has(name); k++) name = `${normalizeName(raw.originalName).slice(0, 36)}-${k}`
    const entries = (o: Record<string, Val>) => Object.entries(o).filter(([k, v]) => v.value !== null && /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(k)).map(([key, v]) => ({ key, value: v.value! }))
    try {
      const saved = saveConnector({
        name,
        transport: raw.transport as 'http' | 'stdio' | 'sse',
        url: raw.transport === 'http' || raw.transport === 'sse' ? raw.url : null,
        command: raw.transport === 'stdio' ? raw.command : null,
        args: raw.transport === 'stdio' ? raw.args : [],
        enabled: !raw.disabled,
        headers: raw.transport === 'http' || raw.transport === 'sse' ? entries(raw.headers) : [],
        env: raw.transport === 'stdio' ? entries(raw.env).filter((e) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.key)) : []
      }, { kind: 'import', label: HARNESS_LABELS[c.source as HarnessId] ?? c.source, verified: false })
      imported.push(saved)
      importedPrints.set(fingerprint(raw), saved.name)
      taken.add(saved.name)
    } catch (err) {
      skipped.push({ id: c.id, reason: (err as Error).message.slice(0, 200) })
    }
  }
  if (imported.length) getRepo().addEvent('connector.imported', { names: imported.map((x) => x.name), sources: [...new Set(items.filter((x) => want.has(x.candidate.id)).map((x) => x.candidate.source))] })
  return { imported, skipped }
}
