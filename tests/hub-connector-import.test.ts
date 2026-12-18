// Import von MCP-Servern aus den CLI-Konfigurationen (künstliches Home, nur lesend):
// Quellen, Maskierung, Verweise auf Umgebungsvariablen, Dubletten, geheime Argumente, Werte nur verschlüsselt.
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { applyImport, type ImportContext, normalizeName, resolveRefs, scanImportCandidates, secretArgIndexes, urlSecretReason } from '../src/main/hub/connector-import'
import { getActiveConnectors, listConnectors, saveConnector } from '../src/main/hub/connectors'
import { parseJsonc, parseTomlLite } from '../src/main/hub/toml-lite'

let ctx: ImportContext
const files: Record<string, string> = {}

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-imp-')), deviceName: 'Test' })
  const home = mkdtempSync(join(tmpdir(), 'leitstand-home-'))
  const proj = join(home, 'proj')
  mkdirSync(join(home, '.codex'), { recursive: true })
  mkdirSync(join(home, '.gemini'), { recursive: true })
  mkdirSync(join(home, '.config', 'opencode'), { recursive: true })
  mkdirSync(proj, { recursive: true })
  const w = (p: string, c: string) => {
    writeFileSync(p, c)
    files[p] = c
  }
  w(
    join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        Linear: { type: 'http', url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer ${LINEAR_TOKEN}' } },
        files: { type: 'stdio', command: '/usr/local/bin/files-mcp', args: ['--root', '/tmp'], env: { FILES_KEY: 'klartext-geheim-1' } },
        old: { type: 'sse', url: 'https://old.example/sse' },
        leaky: { command: 'npx', args: ['-y', 'some-mcp', '--api-key', 'sk-abcdefghijklmnopqrstuvwxyz123456'] }
      },
      projects: { [proj]: { mcpServers: { local1: { type: 'stdio', command: 'node', args: ['server.js'] } } } }
    })
  )
  w(join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { linear: { type: 'http', url: 'https://mcp.linear.app/mcp/' } } }))
  w(
    join(home, '.codex', 'config.toml'),
    `model = "gpt-x"
[mcp_servers.github]
url = "https://api.githubcopilot.com/mcp/"
bearer_token_env_var = "GH_TOKEN"

[mcp_servers.blender]
command = "/opt/homebrew/bin/uvx"
args = [
    "--from",
    "blender-mcp", # Kommentar
]
env_vars = ["PASS_ME"]

[mcp_servers.blender.env]
BLENDER_PORT = "9876"
PASSWORD = 'pa$word'

[mcp_servers."rel"]
command = "./bin/x"
cwd = "."
enabled = false
`
  )
  w(join(home, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { gem: { httpUrl: 'https://g.example/mcp?token=abc', headers: {} }, gfiles: { command: '/usr/local/bin/files-mcp', args: ['--root', '/tmp'] } } }))
  w(
    join(home, '.config', 'opencode', 'opencode.jsonc'),
    `{
  // Kommentar
  "mcp": {
    "remote1": { "type": "remote", "url": "https://r.example/mcp", "headers": { "X-Key": "{env:R_KEY}" }, },
    "local2": { "type": "local", "command": ["/usr/bin/env", "srv"], "environment": { "A": "1" }, "enabled": false },
  },
}`
  )
  ctx = { home, projectPaths: [proj], env: { LINEAR_TOKEN: 'lin-geheim-2', GH_TOKEN: 'gh-geheim-3', PASS_ME: 'durchgereicht-4' } }
})

describe('Connector-Import', () => {
  it('Hilfen: Verweise je Quelle, geheime Argumente, URL, Namen, TOML/JSONC', () => {
    expect(resolveRefs('Bearer ${T}', { T: 'x' }).value).toBe('Bearer x')
    expect(resolveRefs('${T:-d}', {}).value).toBe('d')
    expect(resolveRefs('${T}', {}).value).toBeNull()
    expect(resolveRefs('pa$word', {}, 'codex').value).toBe('pa$word') // Codex kennt keine Verweise
    expect(resolveRefs('$HOME/x', { HOME: '/h' }, 'gemini').value).toBe('/h/x')
    expect(resolveRefs('{env:K}', { K: 'v' }, 'opencode').value).toBe('v')
    expect(secretArgIndexes(['--api-key', 'abc', '--root', '/tmp'])).toEqual([1])
    expect(secretArgIndexes(['--token=xyz', 'TOKEN=1', 'ghp_abcdefghijklmnopqrstuvwxyz'])).toEqual([0, 1, 2])
    expect(secretArgIndexes(['-y', '@modelcontextprotocol/server-everything', '/Users/x/projekt'])).toEqual([])
    expect(urlSecretReason('https://x.dev/mcp?api_key=1')).toMatch(/api_key/)
    expect(urlSecretReason('https://x.dev/mcp?mode=a')).toBeNull()
    expect(normalizeName('My Server.v2')).toBe('my-server-v2')
    expect(normalizeName('a__b')).toBe('a_b')
    expect(normalizeName('leitstand')).toBe('leitstand-import')
    expect(parseTomlLite(`a = [1, 2]\n[t."x.y"]\nk = { a = "b", c = [true] }\n`)).toEqual({ a: [1, 2], t: { 'x.y': { k: { a: 'b', c: [true] } } } })
    expect(parseJsonc('{ "a": "//kein Kommentar", /* x */ "b": [1,], }')).toEqual({ a: '//kein Kommentar', b: [1] })
  })

  it('Kaputte Dateien: Fehler nur mit Datei, Zeile und Spalte, ohne Ausschnitt', () => {
    const h = mkdtempSync(join(tmpdir(), 'leitstand-import-kaputt-'))
    mkdirSync(join(h, '.codex'))
    mkdirSync(join(h, '.gemini'))
    mkdirSync(join(h, '.config', 'opencode'), { recursive: true })
    writeFileSync(join(h, '.claude.json'), '{\n  "mcpServers": {\n    "x": { "env": { "K": "geheim-json-1" } } oops\n  }\n}\n')
    writeFileSync(join(h, '.codex', 'config.toml'), '[mcp_servers.x]\nurl = "https://x"\nbearer = geheim-toml-2\n')
    writeFileSync(join(h, '.gemini', 'settings.json'), '{ "mcpServers": { "g": { "url": "geheim-json-3" ')
    writeFileSync(join(h, '.config', 'opencode', 'opencode.jsonc'), '{\n  // Kommentar\n  "mcp": { "o": { "x": geheim-jsonc-4 } }\n}\n')
    const list = scanImportCandidates({ home: h, projectPaths: [], env: {} })
    const errs = list.filter((c) => c.id.startsWith('error|')).map((c) => c.origin)
    expect(errs).toEqual([
      'Claude Code: ~/.claude.json: Syntaxfehler in Zeile 3, Spalte 46',
      'Codex: ~/.codex/config.toml: Syntaxfehler in Zeile 3, Spalte 10',
      'Gemini CLI: ~/.gemini/settings.json: Syntaxfehler in Zeile 1, Spalte 49',
      'OpenCode: ~/.config/opencode/opencode.jsonc: Syntaxfehler in Zeile 3, Spalte 24'
    ])
    expect(JSON.stringify(list)).not.toMatch(/geheim|oops|bearer|Kommentar/)
  })

  it('Vorschau: alle Quellen, maskiert, Dubletten und Nicht-Übernehmbares markiert', () => {
    const list = scanImportCandidates(ctx)
    const by = (src: string, n: string) => list.find((c) => c.source === src && c.originalName === n)!
    const json = JSON.stringify(list)
    for (const s of ['klartext-geheim-1', 'lin-geheim-2', 'gh-geheim-3', 'durchgereicht-4', 'sk-abcdefghijklmnopqrstuvwxyz123456', 'pa$word', 'abc']) expect(json).not.toContain(s)

    expect(by('claude-code', 'Linear')).toMatchObject({ name: 'linear', transport: 'http', status: 'new', headers: [{ key: 'Authorization', masked: 'aus $LINEAR_TOKEN', resolved: true }] })
    expect(by('claude-code', 'files')).toMatchObject({ status: 'new', env: [{ key: 'FILES_KEY', resolved: true }] })
    expect(by('claude-code', 'files').env[0].masked).toMatch(/^•+ \(17 Zeichen\)$/)
    // SSE (alter Transport) läuft jetzt über Leitstands Brücke
    expect(by('claude-code', 'old')).toMatchObject({ status: 'new', transport: 'sse', url: 'https://old.example/sse' })
    expect(by('claude-code', 'leaky')).toMatchObject({ status: 'unsupported' })
    expect(by('claude-code', 'leaky').args).toContain('••••••')
    expect(by('claude-code', 'local1').origin).toMatch(/Projekt ~\/proj/)
    // gleiche URL (bis auf „/“) im Projekt → Dublette des globalen Eintrags
    expect(list.find((c) => c.origin.endsWith('.mcp.json'))).toMatchObject({ status: 'duplicate', duplicateOf: 'linear' })
    expect(by('codex', 'github')).toMatchObject({ status: 'new', headers: [{ key: 'Authorization', resolved: true }] })
    expect(by('codex', 'blender').env.map((e) => e.key).sort()).toEqual(['BLENDER_PORT', 'PASSWORD', 'PASS_ME'])
    expect(by('codex', 'rel').status).toBe('unsupported')
    expect(by('gemini', 'gem')).toMatchObject({ status: 'unsupported', url: expect.stringContaining('token=%E2%80%A2') })
    expect(by('gemini', 'gfiles')).toMatchObject({ status: 'duplicate', duplicateOf: 'files' })
    expect(by('opencode', 'remote1').headers).toEqual([{ key: 'X-Key', masked: 'aus $R_KEY (nicht gesetzt)', resolved: false }])
    expect(by('opencode', 'remote1').warnings.join()).toMatch(/X-Key/)
    expect(by('opencode', 'local2')).toMatchObject({ transport: 'stdio', command: '/usr/bin/env', args: ['srv'] })
  })

  it('Übernehmen: Werte nur verschlüsselt, Namenskonflikt gelöst, Dubletten übersprungen, Quellen unverändert', () => {
    saveConnector({ name: 'github', transport: 'stdio', command: '/bin/echo' }) // Name belegt, anderer Server
    const before = Object.fromEntries(Object.keys(files).map((f) => [f, statSync(f).mtimeMs]))
    const list = scanImportCandidates(ctx)
    const ids = list.filter((c) => c.status !== 'unsupported').map((c) => c.id)
    const res = applyImport(ids, ctx)
    const names = res.imported.map((c) => c.name).sort()
    expect(names).toEqual(['blender', 'files', 'github-2', 'linear', 'local1', 'local2', 'old', 'remote1'])
    // Dubletten aus anderen Quellen dieses Scans: Original wurde übernommen → übersprungen
    expect(res.skipped.filter((s) => /Schon übernommen als/.test(s.reason)).length).toBe(2)
    expect(res.imported.find((c) => c.name === 'local2')!.enabled).toBe(false)
    expect(res.imported.every((c) => c.origin?.kind === 'import' && !c.origin.verified && !!c.origin.label)).toBe(true)
    expect(listConnectors().find((c) => c.name === 'github')!.origin).toEqual({ kind: 'manual', verified: false })
    expect(res.imported.find((c) => c.name === 'remote1')!.headers).toEqual([]) // nicht gesetzte Variable ausgelassen
    const db = JSON.stringify(getRepo().db.prepare('SELECT * FROM hub_connectors').all()) + JSON.stringify(getRepo().db.prepare('SELECT * FROM events').all())
    for (const s of ['klartext-geheim-1', 'lin-geheim-2', 'gh-geheim-3', 'durchgereicht-4']) expect(db).not.toContain(s)
    const act = getActiveConnectors()
    expect(act.find((c) => c.name === 'linear')!.headers).toEqual({ Authorization: 'Bearer lin-geheim-2' })
    expect(act.find((c) => c.name === 'github-2')!.headers).toEqual({ Authorization: 'Bearer gh-geheim-3' })
    expect(act.find((c) => c.name === 'blender')!.env).toEqual({ BLENDER_PORT: '9876', PASSWORD: 'pa$word', PASS_ME: 'durchgereicht-4' })
    // zweiter Lauf: alles schon da
    expect(scanImportCandidates(ctx).filter((c) => c.status === 'new')).toEqual([])
    for (const f of Object.keys(files)) {
      expect(statSync(f).mtimeMs).toBe(before[f])
      expect(readFileSync(f, 'utf8')).toBe(files[f])
    }
  })
})
