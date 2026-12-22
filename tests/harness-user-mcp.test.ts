// The user's own MCP servers stay active in normal runs of Gemini CLI, OpenCode and Grok – Alraune's
// server injection is added on top but replaces nothing. (a) Command lines/configuration per harness, (b) dry run of the
// real adapters against the stand-in harness (scripts/fake-harness) with a test HOME in which each harness has a
// user configuration with its own MCP server. The stand-in harness mimics the real CLI's loading order
// and reports which servers it would see.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GeminiAdapter, buildGeminiArgs, geminiExcludedServers, geminiSettings, geminiSystemDefaultsPath, geminiSystemSettingsPath, readGeminiSystemSettings } from '../src/main/harness/gemini'
import { GrokAdapter, buildGrokArgs } from '../src/main/harness/grok'
import { OpenCodeAdapter, opencodeConfig } from '../src/main/harness/opencode'
import type { HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { listHarnessUserMcp } from '../src/main/hub/connector-import'
import { opencodePermissionConfig } from '../src/main/permissions/harness-args'
import { defaultPermissions } from '../src/main/permissions/rules'
import type { McpServerSpec } from '../src/shared/api/hub'
import type { ProjectPermissions } from '../src/shared/api/phase2'

const FAKE = resolve(__dirname, '../scripts/fake-harness')
const extra: McpServerSpec[] = [{ name: 'gh', transport: 'http', url: 'https://mcp.example.invalid/gh', headers: { Authorization: 'Bearer GEHEIM1' } }]
const perms = (p: Partial<ProjectPermissions>): ProjectPermissions => ({ ...defaultPermissions('p'), ...p })

let root = ''
let home = ''
let work = ''
const input = (over: Partial<HarnessRunInput> = {}): HarnessRunInput => ({
  threadId: 't',
  projectId: 'p',
  location: { kind: 'local', cwd: work || '/w' },
  prompt: 'Auftrag',
  systemContext: '',
  mcp: { url: 'http://127.0.0.1:1/mcp', token: 'tok-GEHEIM' },
  extraMcp: extra,
  ...over
})

describe('Gemini CLI: command line and settings', () => {
  it('normal run: no --allowed-mcp-server-names (that would hide the user\'s servers)', () => {
    const a = buildGeminiArgs(input(), perms({}))
    expect(a).not.toContain('--allowed-mcp-server-names')
    expect(a.join(' ')).not.toMatch(/no-mcp|strict/)
  })
  it('coordinator: still only its own servers (like Codex/OpenCode)', () => {
    const a = buildGeminiArgs(input({ role: 'coordinator', extraMcp: [] }), null)
    expect(a.slice(a.indexOf('--allowed-mcp-server-names') + 1)).toEqual(['leitstand'])
  })
  it('blocked connector/server → mcp.excluded (also hits the user\'s servers of the same name); allowed per tool → not', () => {
    expect(geminiExcludedServers(perms({ denyTools: ['mcp__files', 'mcp__gh__delete', 'mcp__leitstand'] }))).toEqual(['files'])
    expect(geminiExcludedServers(perms({ denyTools: ['mcp__files'], allowTools: ['mcp__files__read'] }))).toEqual([])
    const s = geminiSettings(input(), perms({ denyTools: ['mcp__privat'] }))
    expect(s.mcp).toEqual({ excluded: ['privat'] })
    // without blocks and without previous system settings: only mcpServers (file stays minimal)
    expect(Object.keys(geminiSettings(input(), perms({})))).toEqual(['mcpServers'])
  })
  it('previous system settings are preserved, our servers take precedence on equal names', () => {
    const base = { general: { vimMode: true }, mcpServers: { admin: { command: 'admin-mcp' }, gh: { command: 'alt' } }, mcp: { excluded: ['x'], serverCommand: 'y' } }
    const s = geminiSettings(input(), perms({ denyTools: ['mcp__privat'] }), base) as any
    expect(s.general).toEqual({ vimMode: true })
    expect(Object.keys(s.mcpServers).sort()).toEqual(['admin', 'gh', 'leitstand'])
    expect(s.mcpServers.gh.httpUrl).toBe('https://mcp.example.invalid/gh')
    expect(s.mcp).toEqual({ excluded: ['x', 'privat'], serverCommand: 'y' })
  })
  it('system settings paths as in the CLI; broken/missing file → null', () => {
    expect(geminiSystemSettingsPath({}, 'darwin')).toBe('/Library/Application Support/GeminiCli/settings.json')
    expect(geminiSystemSettingsPath({}, 'linux')).toBe('/etc/gemini-cli/settings.json')
    expect(geminiSystemSettingsPath({ GEMINI_CLI_SYSTEM_SETTINGS_PATH: '/x/s.json' }, 'linux')).toBe('/x/s.json')
    expect(geminiSystemDefaultsPath({}, 'darwin')).toBe('/Library/Application Support/GeminiCli/system-defaults.json')
    expect(geminiSystemDefaultsPath({ GEMINI_CLI_SYSTEM_DEFAULTS_PATH: '/d.json' }, 'darwin')).toBe('/d.json')
    const d = mkdtempSync(join(tmpdir(), 'gem-sys-'))
    writeFileSync(join(d, 'kaputt.json'), '{ "mcpServers": ')
    writeFileSync(join(d, 'ok.json'), '// Kommentar\n{ "mcpServers": { "a": { "command": "x" } } }')
    expect(readGeminiSystemSettings(join(d, 'fehlt.json'))).toBeNull()
    expect(readGeminiSystemSettings(join(d, 'kaputt.json'))).toBeNull()
    expect(readGeminiSystemSettings(join(d, 'ok.json'))).toEqual({ mcpServers: { a: { command: 'x' } } })
    rmSync(d, { recursive: true, force: true })
  })
})

describe('OpenCode: configuration', () => {
  it('OPENCODE_CONFIG_CONTENT contains only our own servers, turns off no foreign ones; permissions without blocks for foreign MCP tools', () => {
    const cfg = opencodeConfig(input()) as any
    expect(Object.keys(cfg.mcp).sort()).toEqual(['gh', 'leitstand'])
    expect(JSON.stringify(cfg)).not.toMatch(/"enabled":false/)
    const p = opencodePermissionConfig(perms({}), ['gh']) as Record<string, unknown>
    expect(p['*']).toBeUndefined()
    expect(Object.values(p).filter((v) => v === 'deny')).toEqual([])
  })
})

describe('Grok Build: command line', () => {
  it('no own GROK_HOME/no substitute configuration; Leitstand only as an additional plugin; "always allow" for own servers becomes --allow', () => {
    const a = buildGrokArgs(input(), perms({ allowTools: ['mcp__privat', 'mcp__docs__suche'], denyTools: ['mcp__privat__loeschen'] }), 'sid', '/tmp/plug/leitstand')
    expect(a.join(' ')).not.toMatch(/GROK_HOME|--config|no-mcp|strict/)
    expect(a.filter((x) => x === '--plugin-dir')).toHaveLength(1)
    const allows = a.flatMap((x, i) => (a[i - 1] === '--allow' ? [x] : []))
    const denies = a.flatMap((x, i) => (a[i - 1] === '--deny' ? [x] : []))
    expect(allows).toEqual(expect.arrayContaining(['MCPTool(privat__*)', 'MCPTool(docs__suche)', 'MCPTool(leitstand__*)']))
    expect(denies).toContain('MCPTool(privat__loeschen)')
  })
})

// ---------- Test HOME with user configurations ----------

function writeUserConfigs(h: string, w: string): void {
  const f = (p: string, c: string) => {
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, c)
  }
  f(join(h, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { 'gemini-eigen': { command: 'node', args: ['eigen.js'], env: { EIGEN_TOKEN: 'NUTZER-GEHEIM' } } } }))
  f(join(h, '.gemini', 'extensions', 'ext1', 'gemini-extension.json'), JSON.stringify({ name: 'ext1', mcpServers: { 'gemini-ext': { httpUrl: 'https://ext.example.invalid/mcp' } } }))
  f(join(h, '.config', 'opencode', 'opencode.jsonc'), '// eigene Konfiguration\n{ "mcp": { "opencode-eigen": { "type": "remote", "url": "https://oc.example.invalid/mcp", "headers": { "Authorization": "Bearer NUTZER-GEHEIM" } } } }')
  f(join(w, 'opencode.json'), JSON.stringify({ mcp: { 'opencode-projekt': { type: 'local', command: ['node', 'p.js'] } } }))
  f(join(h, '.grok', 'config.toml'), '[mcp_servers.grok-eigen]\ncommand = "node"\nargs = ["eigen.js"]\n\n[mcp_servers.grok-aus]\nurl = "https://x.example.invalid"\nenabled = false\n')
  f(join(h, '.claude.json'), JSON.stringify({ mcpServers: { 'claude-eigen': { type: 'http', url: 'https://c.example.invalid/mcp?token=NUTZER-GEHEIM' } } }))
  f(join(h, '.codex', 'config.toml'), '[mcp_servers.codex-eigen]\ncommand = "node"\nenv = { TOKEN = "NUTZER-GEHEIM" }\n')
}

const saved: Record<string, string | undefined> = {}
const ENV = ['HOME', 'LEITSTAND_TEST', 'LEITSTAND_FAKE_HARNESS_DIR', 'LEITSTAND_ALLOW_REAL_HARNESS', 'GEMINI_CLI_SYSTEM_SETTINGS_PATH', 'GEMINI_CLI_SYSTEM_DEFAULTS_PATH', 'GEMINI_CLI_HOME', 'XDG_CONFIG_HOME', 'GROK_HOME', 'CODEX_HOME', 'OPENCODE_CONFIG', 'FAKE_HARNESS_DUMP_DIR']

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'user-mcp-'))
  home = join(root, 'home')
  work = join(root, 'projekt')
  mkdirSync(work, { recursive: true })
  writeUserConfigs(home, work)
  // Gemini's "admin" system settings (otherwise /Library/…): must survive the run
  mkdirSync(join(root, 'gemini-system'))
  writeFileSync(join(root, 'gemini-system', 'settings.json'), JSON.stringify({ mcpServers: { 'gemini-admin': { httpUrl: 'https://admin.example.invalid/mcp' } } }))
  writeFileSync(join(root, 'gemini-system', 'system-defaults.json'), JSON.stringify({ mcpServers: { 'gemini-vorgabe': { command: 'vorgabe' } } }))
  mkdirSync(join(root, 'dump'))
  for (const k of ENV) saved[k] = process.env[k]
  for (const k of ENV) delete process.env[k]
  Object.assign(process.env, {
    HOME: home,
    LEITSTAND_TEST: '1',
    LEITSTAND_FAKE_HARNESS_DIR: FAKE,
    GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(root, 'gemini-system', 'settings.json'),
    FAKE_HARNESS_DUMP_DIR: join(root, 'dump')
  })
})
afterAll(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k]
    else process.env[k] = saved[k]
  }
  rmSync(root, { recursive: true, force: true })
})

describe('Settings: own MCP servers per harness (name/kind/location only)', () => {
  it('reads all five CLIs, no commands/URLs/values in the output', () => {
    const list = listHarnessUserMcp({ home, projectPaths: [work], env: { HOME: home } })
    const by = Object.fromEntries(list.map((x) => [x.harness, x]))
    expect(by.gemini.servers).toEqual([{ name: 'gemini-eigen', transport: 'stdio', origin: '~/.gemini/settings.json', disabled: false }])
    expect(by.opencode.servers.map((s) => `${s.name}/${s.transport}`).sort()).toEqual(['opencode-eigen/http', 'opencode-projekt/stdio'])
    expect(by.grok.servers.map((s) => `${s.name}/${s.transport}/${s.disabled}`)).toEqual(['grok-eigen/stdio/false', 'grok-aus/http/true'])
    expect(by['claude-code'].servers[0]).toMatchObject({ name: 'claude-eigen', transport: 'http' })
    expect(by.codex.servers[0]).toMatchObject({ name: 'codex-eigen', transport: 'stdio' })
    const txt = JSON.stringify(list)
    expect(txt).not.toMatch(/NUTZER-GEHEIM|example\.invalid|eigen\.js|"node"/)
  })
  it('broken file: error with path, without content; other harnesses untouched; missing files → empty', () => {
    const h2 = join(root, 'home-kaputt')
    mkdirSync(join(h2, '.gemini'), { recursive: true })
    writeFileSync(join(h2, '.gemini', 'settings.json'), '{ "mcpServers": { "x": { "env": { "T": "NUTZER-GEHEIM" ')
    mkdirSync(join(h2, '.grok'))
    writeFileSync(join(h2, '.grok', 'config.toml'), '[mcp_servers.ok]\ncommand = "x"\n')
    const list = listHarnessUserMcp({ home: h2, projectPaths: [], env: {} })
    const g = list.find((x) => x.harness === 'gemini')!
    expect(g.servers).toEqual([])
    expect(g.errors[0]).toMatch(/^~\/\.gemini\/settings\.json: Syntaxfehler/)
    expect(JSON.stringify(list)).not.toContain('NUTZER-GEHEIM')
    expect(list.find((x) => x.harness === 'grok')!.servers.map((s) => s.name)).toEqual(['ok'])
    expect(list.find((x) => x.harness === 'opencode')).toEqual({ harness: 'opencode', servers: [], errors: [] })
  })
  it('OpenCode: XDG_CONFIG_HOME is respected', () => {
    const x = join(root, 'xdg')
    mkdirSync(join(x, 'opencode'), { recursive: true })
    writeFileSync(join(x, 'opencode', 'opencode.json'), JSON.stringify({ mcp: { xdg: { type: 'local', command: ['a'] } } }))
    const oc = listHarnessUserMcp({ home: join(root, 'leer'), projectPaths: [], env: { XDG_CONFIG_HOME: x } }).find((h) => h.harness === 'opencode')!
    expect(oc.servers.map((s) => s.name)).toEqual(['xdg'])
  })
})

// ---------- (b) Dry run: real adapters against the stand-in harness ----------

interface Report {
  harness: string
  argv: string[]
  env: Record<string, string>
  visible: { name: string; transport: string; origin: string }[]
  files: { scope: string; file: string; present: boolean }[]
}
async function dryRun(run: { events: AsyncIterable<HarnessEvent> }): Promise<{ events: HarnessEvent[]; report: Report }> {
  const events: HarnessEvent[] = []
  for await (const e of run.events) events.push(e)
  const text = events
    .filter((e): e is Extract<HarnessEvent, { type: 'text' }> => e.type === 'text')
    .map((e) => e.text)
    .join('')
  const m = /```json\n([\s\S]*?)\n```/.exec(text)
  if (!m) throw new Error('Kein Bericht der Ersatz-Harness: ' + JSON.stringify(events).slice(0, 600))
  return { events, report: JSON.parse(m[1]) }
}
const names = (r: Report) => r.visible.map((v) => v.name).sort()
// Evidence for the report: USER_MCP_DRYRUN_OUT=<folder> stores the stand-in harness's reports there
const OUT = process.env.USER_MCP_DRYRUN_OUT
const keep = (name: string, r: Report) => {
  writeFileSync(join(root, 'dump', `${name}.txt`), JSON.stringify(r, null, 2))
  if (OUT) writeFileSync(join(OUT, `dryrun-${name}.json`), JSON.stringify(r, null, 2))
}

describe('Dry run with stand-in harness and test HOME', () => {
  it('Gemini CLI: user server, extension, admin system server and Alraune\'s servers are visible', async () => {
    const { report } = await dryRun(new GeminiAdapter({ binary: '/nicht/da/gemini' }).start(input()))
    expect(names(report)).toEqual(['gemini-admin', 'gemini-eigen', 'gemini-ext', 'gemini-vorgabe', 'gh', 'leitstand'])
    expect(report.argv).not.toContain('--allowed-mcp-server-names')
    expect(report.env.HOME).toBe('~')
    expect(report.env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH).toBe(join(root, 'gemini-system', 'system-defaults.json').replace(home, '~'))
    expect(report.files.find((f) => f.scope === 'user')).toMatchObject({ file: '~/.gemini/settings.json', present: true })
    keep('gemini', report)
  })
  it('Gemini CLI (mutation probe): with the old allow list the user server would be invisible', async () => {
    const { report } = await dryRun(new GeminiAdapter({ binary: '/nicht/da/gemini' }).start(input({ role: 'coordinator', extraMcp: [] })))
    expect(names(report)).toEqual(['leitstand'])
    keep('gemini-koordinator', report)
  })
  it('OpenCode: the user\'s global and project configuration stay, OPENCODE_CONFIG_CONTENT adds to them', async () => {
    const { report } = await dryRun(new OpenCodeAdapter({ binary: '/nicht/da/opencode' }).start(input()))
    expect(names(report)).toEqual(['gh', 'leitstand', 'opencode-eigen', 'opencode-projekt'])
    expect(report.env).toMatchObject({ HOME: '~', OPENCODE_CONFIG_CONTENT: '(gesetzt)' })
    expect(report.env.XDG_CONFIG_HOME).toBeUndefined()
    keep('opencode', report)
  })
  it('Grok Build: servers from ~/.grok/config.toml plus Leitstand plugin; a disabled one stays off', async () => {
    const { report } = await dryRun(new GrokAdapter({ binary: '/nicht/da/grok' }).start(input()))
    expect(names(report)).toEqual(['grok-eigen', 'leitstand'])
    expect(report.env.GROK_HOME).toBeUndefined()
    expect(report.env.HOME).toBe('~')
    keep('grok', report)
  })
  it('no token/secret in arguments or report', () => {
    for (const h of ['gemini', 'opencode', 'grok']) expect(readFileSync(join(root, 'dump', `${h}.txt`), 'utf8')).not.toMatch(/GEHEIM|tok-/)
  })
})
