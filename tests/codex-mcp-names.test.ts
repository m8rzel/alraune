// Connector named like a server in the user's Codex configuration: Codex merges both entries and used to abort with
// "url is not supported for stdio in `mcp_servers.blender`". (a) names and arguments, (b) the real adapter against a
// stand-in CLI that records its arguments, (c) optionally the real CLI – `codex mcp list` only, no model, no costs:
//   LEITSTAND_ALLOW_REAL_HARNESS=1 npm test -- tests/codex-mcp-names.test.ts
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildCodexArgs, CodexAdapter } from '../src/main/harness/codex'
import { codexConfiguredServers, codexMcpNames, codexMcpNamesNote } from '../src/main/harness/codex-mcp-names'
import type { HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { ConfigSyntaxError, parseTomlLite } from '../src/main/hub/toml-lite'
import { defaultPermissions } from '../src/main/permissions/rules'
import type { McpServerSpec } from '../src/shared/api/hub'

let root = ''
let home = ''
let work = ''
let savedHome: string | undefined

const put = (file: string, content: string) => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}
const http = (name: string): McpServerSpec => ({ name, transport: 'http', url: `http://127.0.0.1:1/connector/${name}`, headers: { Authorization: 'Bearer GEHEIM' } })
const input = (over: Partial<HarnessRunInput> = {}): HarnessRunInput => ({
  threadId: 't',
  projectId: 'p',
  location: { kind: 'local', cwd: work },
  prompt: 'Auftrag',
  systemContext: 'Regeln',
  mcp: { url: 'http://127.0.0.1:1/mcp', token: 'tok' },
  extraMcp: [http('blender')],
  ...over
})
const argsFor = (i: HarnessRunInput, perms = defaultPermissions('p')) => buildCodexArgs(i, perms, codexMcpNames(i, perms))

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-names-')))
  home = join(root, 'codex-home')
  work = join(root, 'projekt')
  mkdirSync(home)
  mkdirSync(join(work, '.git'), { recursive: true })
  savedHome = process.env.CODEX_HOME
  process.env.CODEX_HOME = home
})
afterEach(() => {
  if (savedHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = savedHome
  rmSync(root, { recursive: true, force: true })
})

describe('Codex: names of the user\'s servers', () => {
  it.each([
    ['table', '[mcp_servers.blender]\ncommand = "x"\n[mcp_servers.blender.env]\nA = "1"\n'],
    ['double quotes', '[mcp_servers."blender"]\ncommand = "x"\n'],
    ['single quotes', "[mcp_servers.'blender']\ncommand = 'x'\n"],
    ['spaces in the header', '[ mcp_servers . blender ]\ncommand = "x"\n'],
    ['inline table', 'mcp_servers = { blender = { command = "x" } }\n'],
    ['inline table below the parent', '[mcp_servers]\nblender = { command = "x" }\n'],
    ['dotted keys', 'mcp_servers.blender.command = "x"\n']
  ])('recognizes: %s', (_n, toml) => {
    put(join(home, 'config.toml'), toml)
    expect([...codexConfiguredServers(home).servers]).toEqual([['blender', { transport: 'stdio', certain: true }]])
    const a = argsFor(input())
    expect(a.join('\n')).not.toContain('mcp_servers.blender.url')
    expect(a).toContain('mcp_servers.blender.enabled=false')
    expect(a).toContain('mcp_servers.blender-leitstand.url="http://127.0.0.1:1/connector/blender"')
  })

  it('no server of the same name: nothing renamed, nothing switched off, no note', () => {
    put(join(home, 'config.toml'), '[mcp_servers.rounds]\ncommand = "r"\n')
    const names = codexMcpNames(input())
    expect([names.keys.size, names.off, codexMcpNamesNote(names)]).toEqual([0, [], ''])
    expect(argsFor(input())).toContain('mcp_servers.blender.url="http://127.0.0.1:1/connector/blender"')
  })

  it('same transport is renamed too: the user\'s headers and enabled=false must not apply to the connector', () => {
    put(join(home, 'config.toml'), '[mcp_servers.blender]\nurl = "https://x.invalid"\nenabled = false\nhttp_headers = { A = "b" }\n')
    expect(codexMcpNames(input()).keys.get('blender')).toBe('blender-leitstand')
  })

  it('the new name is taken neither by the user nor by another connector', () => {
    put(join(home, 'config.toml'), '[mcp_servers.blender]\ncommand = "x"\n[mcp_servers.blender-leitstand]\ncommand = "y"\n')
    expect([...codexMcpNames(input({ extraMcp: [http('blender'), http('blender-leitstand-2')] })).keys]).toEqual([['blender', 'blender-leitstand-3']])
  })

  it('unreadable notation: all connectors get their own name', () => {
    put(join(home, 'config.toml'), "x = ?\n[mcp_servers.'rounds']\ncommand = 'r'\n")
    put(join(work, '.codex', 'config.toml'), 'x = ?\n[mcp_servers.proj]\nargs = [\n  "a"]\nurl = "u"\n[mcp_servers.proj.env]\ncommand = "x"\n')
    const names = codexMcpNames(input())
    expect(names.keys.get('blender')).toBe('blender-leitstand')
    expect(names.off).toEqual([])
    // The coordinator still switches off what can be recognized
    expect(codexMcpNames(input({ role: 'coordinator' })).off).toEqual(expect.arrayContaining(['mcp_servers.rounds.enabled=false', 'mcp_servers.proj.enabled=false', 'mcp_servers.proj.url="http://127.0.0.1"']))
  })

  it('project configuration up to the repository; placeholder because an untrusted project is not loaded', () => {
    const cwd = join(work, 'packages', 'a')
    mkdirSync(cwd, { recursive: true })
    put(join(work, '.codex', 'config.toml'), '[mcp_servers.blender]\ncommand = "x"\n')
    put(join(cwd, '.codex', 'config.toml'), '[mcp_servers.gh]\nurl = "https://x.invalid"\n')
    put(join(root, '.codex', 'config.toml'), '[mcp_servers.outside]\ncommand = "x"\n')
    const names = codexMcpNames(input({ location: { kind: 'local', cwd }, extraMcp: [http('blender'), http('gh'), http('outside')] }))
    expect([...names.keys.keys()]).toEqual(['blender', 'gh'])
    expect(names.off.filter((x) => x !== '-c')).toEqual(['mcp_servers.gh.enabled=false', 'mcp_servers.gh.url="http://127.0.0.1"', 'mcp_servers.blender.enabled=false', 'mcp_servers.blender.command="true"'])
  })

  it('additional account: its own folder counts, not the main one', () => {
    put(join(home, 'config.toml'), '[mcp_servers.main]\ncommand = "x"\n')
    const dir = join(root, 'konto2')
    put(join(dir, 'config.toml'), '[mcp_servers.blender]\ncommand = "x"\n')
    expect([...codexMcpNames(input({ account: { id: 'acc', dir }, extraMcp: [http('blender'), http('main')] })).keys.keys()]).toEqual(['blender'])
  })

  it.each(['docker', 'ssh'] as const)('%s: configuration there unknown → always own names, never switch anything off', (kind) => {
    put(join(home, 'config.toml'), '[mcp_servers.blender]\ncommand = "x"\n')
    const names = codexMcpNames(input({ location: { kind, cwd: '/w', host: 'box' }, extraMcp: [http('blender'), http('gh')] }))
    expect([...names.keys.values()]).toEqual(['blender-leitstand', 'gh-leitstand'])
    expect(names.off).toEqual([])
  })

  it('permissions stay with the connector name; a denied connector leaves the user\'s server alone', () => {
    put(join(home, 'config.toml'), '[mcp_servers.blender]\ncommand = "x"\n')
    const allowed = argsFor(input(), { ...defaultPermissions('p'), allowTools: ['mcp__blender'], denyTools: ['mcp__blender__wipe'] })
    expect(allowed).toContain('mcp_servers.blender-leitstand.default_tools_approval_mode="approve"')
    expect(allowed).toContain('mcp_servers.blender-leitstand.disabled_tools=["wipe"]')
    const denied = argsFor(input(), { ...defaultPermissions('p'), denyTools: ['mcp__blender'] }).join('\n')
    expect(denied).not.toContain('mcp_servers.blender')
  })

  it('even the user\'s own server "leitstand" does not stop the start', () => {
    put(join(home, 'config.toml'), '[mcp_servers.leitstand]\ncommand = "x"\n')
    const a = argsFor(input())
    expect(a).toContain('mcp_servers.alraune.url="http://127.0.0.1:1/mcp"')
    expect(a.join('\n')).not.toContain('mcp_servers.leitstand.url')
  })

  it('coordinator: all of the user\'s servers off, names with a dot as a table before the others', () => {
    put(join(home, 'config.toml'), '[mcp_servers."a.b"]\ncommand = "x"\n[mcp_servers.rounds]\ncommand = "r"\n')
    put(join(work, '.codex', 'config.toml'), '[mcp_servers.proj]\ncommand = "x"\n')
    const { off, keys } = codexMcpNames(input({ role: 'coordinator', extraMcp: [http('rounds')] }))
    expect(off.filter((x) => x !== '-c')).toEqual(['features.plugins=false', 'features.apps=false', 'mcp_servers={"a.b"={enabled=false}}', 'mcp_servers.rounds.enabled=false', 'mcp_servers.proj.enabled=false', 'mcp_servers.proj.command="true"'])
    expect(keys.get('rounds')).toBe('rounds-leitstand')
  })
})

describe('TOML reader on foreign project files', () => {
  it.each(["'offen = 1", 'a = """offen', "a = '''offen"])('ends with an error instead of an endless loop: %s', (src) => {
    expect(() => parseTomlLite(src)).toThrow(ConfigSyntaxError)
  })
  it('reads times, inf and nan', () => {
    expect(parseTomlLite('a = 07:32:00\nb = -inf\nc = nan\n')).toEqual({ a: '07:32:00', b: -Infinity, c: NaN })
  })
  it('never writes into built-in objects', () => {
    parseTomlLite('[__proto__]\nverseucht = true\n[constructor.prototype]\nverseucht = true\n[hasOwnProperty]\nverseucht = true\n[a]\nx = { __proto__.verseucht = true }\n')
    expect(({} as Record<string, unknown>).verseucht).toBeUndefined()
    expect('verseucht' in Object.prototype.hasOwnProperty).toBe(false)
  })
})

describe('Codex adapter', () => {
  it('starts with a free name; history shows the connector name, the agent learns the new one', async () => {
    put(join(home, 'config.toml'), '[mcp_servers.blender]\ncommand = "x"\n')
    const bin = join(root, 'codex')
    const call = { id: 'i1', type: 'mcp_tool_call', server: 'blender-leitstand', tool: 'render', arguments: {}, status: 'completed', result: { content: [{ type: 'text', text: 'ok' }] } }
    // Like the real CLI: url on top of the user's stdio entry aborts the start
    writeFileSync(
      bin,
      `#!/bin/sh
printf '%s\\n' "$@" > "${root}/args"
cat > "${root}/stdin"
if grep -q '^mcp_servers.blender.url=' "${root}/args"; then echo 'Error loading config.toml: url is not supported for stdio in \`mcp_servers.blender\`' >&2; exit 1; fi
echo '${JSON.stringify({ type: 'item.completed', item: call })}'
echo '{"type":"turn.completed"}'
`
    )
    chmodSync(bin, 0o755)
    const events: HarnessEvent[] = []
    for await (const e of new CodexAdapter({ binary: bin }).start(input()).events) events.push(e)
    expect(events.filter((e) => e.type === 'error')).toEqual([])
    expect(events.at(-1)).toEqual({ type: 'exit', code: 0 })
    expect(events.find((e) => e.type === 'tool_use')).toMatchObject({ name: 'mcp__blender__render', summary: 'MCP: blender → render' })
    expect(readFileSync(join(root, 'stdin'), 'utf8')).toMatch(/Regeln[\s\S]*server "blender-leitstand"[\s\S]*Auftrag/)
    expect(readFileSync(join(root, 'args'), 'utf8')).not.toContain('GEHEIM')
    // Resumed session: the rules are known, the names may be new
    for await (const e of new CodexAdapter({ binary: bin }).start(input({ resumeSessionId: 'sid' })).events) void e
    const resumed = readFileSync(join(root, 'stdin'), 'utf8')
    expect(resumed).toMatch(/server "blender-leitstand"[\s\S]*Auftrag/)
    expect(resumed).not.toContain('Regeln')
    // Without renaming the resumed task stays as it is
    for await (const e of new CodexAdapter({ binary: bin }).start(input({ resumeSessionId: 'sid', extraMcp: [] })).events) void e
    expect(readFileSync(join(root, 'stdin'), 'utf8')).toBe('Auftrag')
    // Short writing rules also reach a resumed session, the full context does not
    for await (const e of new CodexAdapter({ binary: bin }).start(input({ resumeSessionId: 'sid', extraMcp: [], resumeContext: 'Kurz schreiben' })).events) void e
    expect(readFileSync(join(root, 'stdin'), 'utf8')).toMatch(/^<leitstand-context>\nKurz schreiben\n<\/leitstand-context>\n\nAuftrag$/)
  })
})

describe.skipIf(process.env.LEITSTAND_ALLOW_REAL_HARNESS !== '1')('real Codex CLI (only `mcp list`)', () => {
  const list = (i: HarnessRunInput): Record<string, boolean> => {
    const a = argsFor(i)
    const config = a.flatMap((x, n) => (a[n - 1] === '-c' ? ['-c', x] : []))
    const out = execFileSync('codex', [...config, 'mcp', 'list', '--json'], { cwd: i.location.cwd, env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return Object.fromEntries((JSON.parse(out) as { name: string; enabled: boolean }[]).map((s) => [s.name, s.enabled]))
  }
  const own = '[mcp_servers.blender]\ncommand = "true"\n[mcp_servers]\n"a.b" = { command = "true" }\n'
  it('user configuration: loads, connector on, the user\'s server of the same name off', () => {
    put(join(home, 'config.toml'), own)
    expect(list(input())).toEqual({ 'a.b': true, blender: false, 'blender-leitstand': true, leitstand: true })
    expect(list(input({ role: 'coordinator' }))).toEqual({ 'a.b': false, blender: false, 'blender-leitstand': true, leitstand: true })
  })
  it.each([true, false])('project configuration, trusted: %s', (trusted) => {
    rmSync(join(work, '.git'), { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: work })
    put(join(home, 'config.toml'), trusted ? `[projects."${work}"]\ntrust_level = "trusted"\n` : '')
    put(join(work, '.codex', 'config.toml'), '[mcp_servers.blender]\ncommand = "true"\n')
    expect(list(input())).toEqual({ blender: false, 'blender-leitstand': true, leitstand: true })
  })
})
