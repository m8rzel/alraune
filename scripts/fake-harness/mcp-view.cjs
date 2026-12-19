// Gemeinsamer Teil der Ersatz-Harnesses gemini/opencode/grok: zeigt, welche MCP-Server die echte CLI mit genau diesen
// Argumenten, dieser Umgebung und diesen Konfigurationsdateien laden würde. Die Ladereihenfolge ist der echten CLI
// nachgebaut (Gemini 0.74.1: Bundle gelesen; OpenCode 1.19.6: Binary-Strings gelesen; Grok 1.0.100: user-guide 07 +
// `grok inspect`). Gibt nur Namen, Art und Fundort aus – nie Befehle, URLs, Kopfzeilen oder Umgebungswerte.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

const home = () => process.env.HOME || os.homedir()
const tilde = (p) => (p && p.startsWith(home()) ? '~' + p.slice(home().length) : p)

function readText(p) {
  try {
    return fs.readFileSync(p, 'utf8')
  } catch {
    return null
  }
}
function stripJsonc(s) {
  let out = ''
  let inStr = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      out += c
      if (c === '\\') out += s[++i] ?? ''
      else if (c === '"') inStr = false
    } else if (c === '"') (inStr = true), (out += c)
    else if (c === '/' && s[i + 1] === '/') while (i < s.length && s[i] !== '\n') i++
    else if (c === '/' && s[i + 1] === '*') {
      i += 2
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++
      i++
    } else out += c
  }
  return out.replace(/,(\s*[}\]])/g, '$1')
}
/** JSON(C) lesen; fehlt → null, kaputt → { __broken: true } */
function readJson(p) {
  const t = readText(p)
  if (t === null) return null
  try {
    return JSON.parse(stripJsonc(t))
  } catch {
    return { __broken: true }
  }
}
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
function deepMerge(a, b) {
  if (!isObj(a) || !isObj(b)) return b
  const out = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : v
  return out
}

function argValues(argv, flag) {
  const i = argv.indexOf(flag)
  if (i < 0) return null
  const vals = []
  for (let j = i + 1; j < argv.length && !argv[j].startsWith('--'); j++) vals.push(argv[j])
  return vals
}

// ---------- Gemini CLI ----------
function geminiView(argv) {
  const files = []
  const gHome = process.env.GEMINI_CLI_HOME || home()
  const sys = process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH || '/Library/Application Support/GeminiCli/settings.json'
  const sysDefaults = process.env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH || path.join(path.dirname(sys), 'system-defaults.json')
  // Reihenfolge wie computeMergedSettings: systemDefaults < user < workspace < system; mcpServers: shallow_merge
  const scopes = [
    ['system-defaults', sysDefaults],
    ['user', path.join(gHome, '.gemini', 'settings.json')],
    ['workspace', path.join(process.cwd(), '.gemini', 'settings.json')],
    ['system', sys]
  ]
  const servers = {}
  const excluded = []
  for (const [scope, f] of scopes) {
    const j = readJson(f)
    files.push({ scope, file: tilde(f), present: j !== null, broken: !!j?.__broken })
    if (!isObj(j) || j.__broken) continue
    if (isObj(j.mcpServers)) for (const [n, d] of Object.entries(j.mcpServers)) servers[n] = { def: d, origin: `${scope}:${tilde(f)}` }
    if (Array.isArray(j.mcp?.excluded)) excluded.push(...j.mcp.excluded)
  }
  // Erweiterungen (~/.gemini/extensions/<name>/gemini-extension.json)
  const extDir = path.join(gHome, '.gemini', 'extensions')
  for (const e of fs.existsSync(extDir) ? fs.readdirSync(extDir) : []) {
    const j = readJson(path.join(extDir, e, 'gemini-extension.json'))
    if (isObj(j?.mcpServers)) for (const [n, d] of Object.entries(j.mcpServers)) if (!servers[n]) servers[n] = { def: d, origin: `extension:${e}` }
  }
  const allowed = argValues(argv, '--allowed-mcp-server-names')
  const visible = []
  for (const [name, { def, origin }] of Object.entries(servers)) {
    // wie config.ts: --allowed-mcp-server-names ersetzt die Erlaubnisliste und schaltet mcp.excluded ab
    if (allowed && !allowed.includes(name)) continue
    if (!allowed && excluded.includes(name)) continue
    visible.push({ name, transport: def.httpUrl ? 'http' : def.url ? 'sse' : def.command ? 'stdio' : 'unknown', origin })
  }
  return { files, visible, allowedFlag: allowed }
}

// ---------- OpenCode ----------
function opencodeView() {
  const files = []
  const cfgDir = path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'opencode')
  const layers = [
    ...['config.json', 'opencode.json', 'opencode.jsonc'].map((n) => ['global', path.join(cfgDir, n)]),
    ...(process.env.OPENCODE_CONFIG ? [['OPENCODE_CONFIG', process.env.OPENCODE_CONFIG]] : []),
    ...['opencode.json', 'opencode.jsonc'].map((n) => ['project', path.join(process.cwd(), n)])
  ]
  let merged = {}
  const origin = {}
  const add = (label, j) => {
    if (!isObj(j) || j.__broken) return
    for (const n of Object.keys(isObj(j.mcp) ? j.mcp : {})) origin[n] = label
    merged = deepMerge(merged, j)
  }
  for (const [scope, f] of layers) {
    const j = readJson(f)
    files.push({ scope, file: tilde(f), present: j !== null, broken: !!j?.__broken })
    add(`${scope}:${tilde(f)}`, j)
  }
  if (process.env.OPENCODE_CONFIG_CONTENT) {
    let j = null
    try {
      j = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT)
    } catch {
      j = { __broken: true }
    }
    files.push({ scope: 'OPENCODE_CONFIG_CONTENT', file: '(Umgebung)', present: true, broken: !!j.__broken })
    add('OPENCODE_CONFIG_CONTENT', j)
  }
  const visible = Object.entries(isObj(merged.mcp) ? merged.mcp : {})
    .filter(([, d]) => isObj(d) && d.enabled !== false)
    .map(([name, d]) => ({ name, transport: d.type === 'remote' ? 'http' : d.type === 'local' ? 'stdio' : 'unknown', origin: origin[name] }))
  return { files, visible, merged }
}

// ---------- Grok Build ----------
function tomlServers(txt) {
  const out = {}
  let cur = null
  for (const raw of txt.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim()
    const h = /^\[mcp_servers\.(?:"([^"]+)"|([A-Za-z0-9_-]+))\]$/.exec(line)
    if (h) {
      cur = h[1] ?? h[2]
      out[cur] = {}
      continue
    }
    if (/^\[/.test(line)) {
      cur = null
      continue
    }
    const kv = /^([A-Za-z_]+)\s*=\s*(.+)$/.exec(line)
    if (cur && kv) out[cur][kv[1]] = kv[2].trim()
  }
  return out
}
function grokView(argv) {
  const files = []
  const gHome = process.env.GROK_HOME || path.join(home(), '.grok')
  const visible = []
  // Projekt-Konfiguration (.grok/config.toml) lädt Grok nur mit --trust (ARCHITEKTUR.md, Grok-Adapter)
  for (const [scope, f] of [
    ['user', path.join(gHome, 'config.toml')],
    ...(argv.includes('--trust') ? [['project', path.join(process.cwd(), '.grok', 'config.toml')]] : [])
  ]) {
    const t = readText(f)
    files.push({ scope, file: tilde(f), present: t !== null })
    if (t === null) continue
    for (const [name, d] of Object.entries(tomlServers(t))) {
      if (d.enabled === 'false') continue
      visible.push({ name, transport: d.url ? 'http' : d.command ? 'stdio' : 'unknown', origin: `${scope}:${tilde(f)}` })
    }
  }
  const pluginDirs = []
  argv.forEach((a, i) => a === '--plugin-dir' && argv[i + 1] && pluginDirs.push(argv[i + 1]))
  for (const d of pluginDirs) {
    const j = readJson(path.join(d, '.mcp.json'))
    files.push({ scope: 'plugin-dir', file: '(Temp)/' + path.basename(d) + '/.mcp.json', present: j !== null })
    if (isObj(j?.mcpServers)) for (const [name, s] of Object.entries(j.mcpServers)) visible.push({ name, transport: s.type === 'http' || s.url ? 'http' : 'stdio', origin: 'plugin-dir' })
  }
  return { files, visible }
}

const ENV_KEYS = ['HOME', 'XDG_CONFIG_HOME', 'GEMINI_CLI_HOME', 'GEMINI_CLI_SYSTEM_SETTINGS_PATH', 'GEMINI_CLI_SYSTEM_DEFAULTS_PATH', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_DISABLE_PROJECT_CONFIG', 'GROK_HOME']

/** Bericht über einen Lauf; Argumente gekürzt (Auftrag/Regeln), Umgebung nur die Konfigurations-Schlüssel. */
function report(harness, argv) {
  const view = harness === 'gemini' ? geminiView(argv) : harness === 'opencode' ? opencodeView() : grokView(argv)
  const env = {}
  for (const k of ENV_KEYS) if (process.env[k] !== undefined) env[k] = tilde(process.env[k])
  if (process.env.OPENCODE_CONFIG_CONTENT !== undefined) env.OPENCODE_CONFIG_CONTENT = '(gesetzt)'
  const args = argv.map((a) => (/^--(prompt|single|rules)=/.test(a) ? a.slice(0, a.indexOf('=') + 1) + '…' : a))
  const r = { harness, argv: args, env, cwd: process.cwd(), files: view.files, visible: view.visible, ...(view.allowedFlag ? { allowedFlag: view.allowedFlag } : {}) }
  if (process.env.FAKE_HARNESS_DUMP_DIR) {
    try {
      fs.writeFileSync(path.join(process.env.FAKE_HARNESS_DUMP_DIR, `${harness}-${process.pid}.json`), JSON.stringify(r, null, 2))
    } catch {
      /* egal */
    }
  }
  return r
}
const summary = (r) => `Ersatz-Harness (${r.harness}): sichtbare MCP-Server: ${r.visible.map((v) => `${v.name} (${v.transport}, ${v.origin})`).join(', ') || 'keine'}`

module.exports = { report, summary }
