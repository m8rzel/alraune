// Grok Build: Parser, Argumente, Rechte-Abbildung und ein Lauf gegen eine Fake-CLI (Shell-Skript, das NDJSON ausgibt).
// Die Zeilen folgen der offiziellen Doku (user-guide 14-headless-mode, streaming-json) – die echte CLI ist nicht geprüft.
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { GrokAdapter, GrokStreamParser, buildGrokArgs, grokAuthHasEntry, grokIsolationEnv, writeGrokMcpPlugin } from '../src/main/harness/grok'
import type { HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { parseJsonLine } from '../src/main/harness/util'
import { enforcementFor, grokPermissionArgs } from '../src/main/permissions/harness-args'
import { defaultPermissions } from '../src/main/permissions/rules'

const LINES = [
  '{"type":"available_commands","tools":["read_file","bash"],"commands":["review"]}',
  '{"type":"thought","data":"Analysiere die Struktur…"}',
  '{"type":"plan","entries":[{"content":"README lesen","priority":"high","status":"in_progress"},{"content":"Zusammenfassen","priority":"medium","status":"pending"}]}',
  '{"type":"tool_call","toolCallId":"call_1","title":"Read","kind":"read","status":"in_progress","toolName":"read_file","rawInput":{"path":"src/main.rs"},"content":[],"locations":[]}',
  '{"type":"tool_call_update","toolCallId":"call_1","status":"completed","content":[{"type":"content","content":{"type":"text","text":"fn main() {}"}}],"rawOutput":{"lines":42},"locations":[]}',
  '{"type":"tool_call","toolCallId":"call_2","title":"Edit src/lib.rs","kind":"edit","status":"pending","toolName":"edit_file","rawInput":{"path":"src/lib.rs"},"content":[],"locations":[{"path":"/repo/src/lib.rs","line":3}]}',
  '{"type":"tool_call_update","toolCallId":"call_2","status":"failed","content":[],"rawOutput":"Permission denied","locations":[{"path":"/repo/src/lib.rs"}]}',
  '{"type":"text","data":"Hier ist "}',
  '{"type":"text","data":"die Zusammenfassung."}',
  '{"type":"usage","messageId":"resp_1","stopReason":"end_turn","usage":{"input_tokens":812,"output_tokens":45},"signature":"x"}',
  '{"type":"auto_compact_started"}',
  '{"type":"neu_und_unbekannt","foo":1}',
  '{"type":"end","stopReason":"end_turn","sessionId":"0b7c9a52-1111-4f1e-9d3e-2a4b5c6d7e8f","requestId":"xyz789","usage":{"input_tokens":812,"output_tokens":210},"num_turns":2,"modelUsage":{},"total_cost_usd":0.0127}'
]

const parseAll = (lines: string[], p: GrokStreamParser) =>
  lines.flatMap((l) => {
    const o = parseJsonLine(l)
    return o ? p.parse(o) : []
  })

const baseInput: HarnessRunInput = {
  threadId: 'thr_1',
  projectId: 'prj_1',
  location: { kind: 'local', cwd: '/tmp/projekt' },
  prompt: '-Auftrag mit Minus',
  systemContext: 'KONTEXT',
  mcp: { url: 'http://127.0.0.1:5000/mcp?thread=thr_1', token: 'geheim' }
}

describe('Grok Build: Parser', () => {
  it('übersetzt streaming-json in HarnessEvents', () => {
    const ev = parseAll(LINES, new GrokStreamParser())
    expect(ev).toEqual([
      { type: 'tool_use', id: 'grok-plan-1', name: 'write_todos', input: { todos: [{ content: 'README lesen', status: 'in_progress' }, { content: 'Zusammenfassen', status: 'pending' }] }, summary: 'Aktualisiert die Checkliste' },
      { type: 'tool_use', id: 'call_1', name: 'read_file', input: { path: 'src/main.rs' }, summary: 'Liest main.rs' },
      { type: 'tool_result', id: 'call_1', output: 'fn main() {}', isError: false },
      { type: 'tool_use', id: 'call_2', name: 'edit_file', input: { path: 'src/lib.rs' }, summary: 'Edit src/lib.rs' },
      { type: 'file_changed', path: '/repo/src/lib.rs' },
      { type: 'file_changed', path: 'src/lib.rs' },
      { type: 'tool_result', id: 'call_2', output: 'Permission denied', isError: true },
      { type: 'text', text: 'Hier ist ', partial: true },
      { type: 'text', text: 'die Zusammenfassung.', partial: true },
      { type: 'session', sessionId: '0b7c9a52-1111-4f1e-9d3e-2a4b5c6d7e8f' },
      { type: 'result', text: '', isError: false, costUsd: 0.0127, inputTokens: 812, outputTokens: 210 }
    ])
  })

  it('vorab vergebene Sitzung wird mit dem ersten Event gemeldet, nicht bei einem Startfehler', () => {
    const p = new GrokStreamParser('sid-neu')
    expect(p.parse({ type: 'error', message: "Couldn't start session: x" })).toEqual([{ type: 'error', message: "Couldn't start session: x" }])
    expect(p.parse({ type: 'text', data: 'a' })).toEqual([{ type: 'session', sessionId: 'sid-neu' }, { type: 'text', text: 'a', partial: true }])
    // end mit derselben ID: keine zweite session-Meldung; nach einem error ist das Ergebnis ein Fehler
    expect(p.parse({ type: 'end', stopReason: 'end_turn', sessionId: 'sid-neu' })).toEqual([{ type: 'result', text: '', isError: true, costUsd: undefined, inputTokens: undefined, outputTokens: undefined }])
  })

  it('Fehler, Limit (Annahme: Stichworte im Text), Ablehnung, max_turns', () => {
    const p = new GrokStreamParser()
    expect(p.parse({ type: 'error', message: 'Rate limit exceeded (429)' })).toEqual([{ type: 'limit', message: 'Rate limit exceeded (429)' }])
    expect(p.parse({ type: 'error', message: 'Authentication failed' })).toEqual([{ type: 'error', message: 'Authentication failed' }])
    expect(p.parse({ type: 'max_turns_reached' })).toEqual([{ type: 'error', message: 'Grok: maximale Anzahl an Runden erreicht' }])
    expect(new GrokStreamParser().parse({ type: 'end', stopReason: 'refusal' })[0]).toMatchObject({ type: 'result', isError: true, text: 'Grok hat die Anfrage abgelehnt.' })
  })
})

describe('Grok Build: Argumente und Rechte', () => {
  it('Modell, Aufwand, neue Sitzung, Kontext als --rules', () => {
    const a = buildGrokArgs({ ...baseInput, model: 'grok-4.6', effort: 'high' }, null, 'sid-1')
    expect(a[0]).toBe('--single=-Auftrag mit Minus')
    expect(a).toEqual(expect.arrayContaining(['--output-format', 'streaming-json', '--cwd', '/tmp/projekt', '--no-auto-update', '-m', 'grok-4.6', '--reasoning-effort', 'high', '--session-id', 'sid-1', '--rules=KONTEXT']))
    expect(a).not.toContain('--resume')
    // das Leitstand-Token steht nirgends in den Argumenten
    expect(a.join(' ')).not.toContain('geheim')
  })

  it('Leitstand-MCP als Plugin nur für diesen Lauf (--plugin-dir), Token nur in der Datei, nicht in den Argumenten', () => {
    const base = mkdtempSync(join(tmpdir(), 'grok-plug-'))
    const dir = writeGrokMcpPlugin({ mcp: { url: 'http://127.0.0.1:1/mcp?thread=t1', token: 'geheim' }, location: baseInput.location }, base)!
    expect(JSON.parse(readFileSync(join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe('leitstand')
    const cfg = JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8'))
    expect(cfg.mcpServers.leitstand).toEqual({ type: 'http', url: 'http://127.0.0.1:1/mcp?thread=t1', headers: { Authorization: 'Bearer geheim' } })
    expect(statSync(join(dir, '.mcp.json')).mode & 0o077).toBe(0)
    const a = buildGrokArgs(baseInput, null, 'sid-1', dir)
    expect(a).toEqual(expect.arrayContaining(['--plugin-dir', dir, '--allow', 'MCPTool(leitstand__*)']))
    expect(a.join(' ')).not.toContain('geheim')
    // entfernter Ort: der Plugin-Ordner käme nicht ans Ziel → kein Plugin
    expect(writeGrokMcpPlugin({ mcp: { url: 'http://127.0.0.1:1/mcp', token: 'x' }, location: { kind: 'ssh', host: 'h', cwd: '/p' } as never }, base)).toBeNull()
    rmSync(base, { recursive: true, force: true })
  })

  it('Fortsetzen mit --resume statt --session-id', () => {
    const a = buildGrokArgs({ ...baseInput, resumeSessionId: 'abc' }, null, 'sid-1')
    expect(a).toEqual(expect.arrayContaining(['--resume', 'abc']))
    expect(a).not.toContain('--session-id')
  })

  it('Projekt-Rechte: dontAsk, Schreiben im Arbeitsordner, Muster, Netzwerk, geschützte Dateien', () => {
    const perms = {
      ...defaultPermissions('p1'),
      autoAllow: ['git status', 'cargo test *', 'find *'],
      alwaysAsk: ['git push'],
      deny: ['sudo *'],
      allowedDirs: ['/Users/x/shared/'],
      network: 'allow' as const,
      denyTools: ['mcp__linear__delete_issue', 'mcp__sales']
    }
    const a = grokPermissionArgs(perms)
    const pairs = (flag: string) => a.flatMap((x, i) => (a[i - 1] === flag ? [x] : []))
    expect(a.slice(0, 2)).toEqual(['--permission-mode', 'dontAsk'])
    expect(pairs('--allow')).toEqual(expect.arrayContaining(['Edit(./**)', 'Write(./**)', 'Edit(/Users/x/shared/**)', 'Bash(git status *)', 'Bash(cargo test *)', 'WebFetch', 'WebSearch']))
    // find kann per -exec Befehle starten → keine Pauschalfreigabe an die CLI
    expect(pairs('--allow').some((x) => x.startsWith('Bash(find'))).toBe(false)
    expect(pairs('--deny')).toEqual(expect.arrayContaining(['Bash(sudo*)', 'Bash(git push*)', 'Edit(**/.git/**)', 'Edit(**/.envrc)', 'Write(**/.grok/**)', 'MCPTool(linear__delete_issue)', 'MCPTool(sales__*)']))
    // Skills des Laufs: nur lesen
    const withSkills = grokPermissionArgs(perms, false, ['/daten/skills/pdf/'])
    expect(withSkills.flatMap((x, i) => (withSkills[i - 1] === '--allow' ? [x] : []))).toContain('Read(/daten/skills/pdf/**)')
    expect(withSkills.join(' ')).not.toContain('Edit(/daten/skills')
    // Netzwerk aus → Web gesperrt
    const off = grokPermissionArgs({ ...perms, network: 'deny' })
    expect(off.flatMap((x, i) => (off[i - 1] === '--deny' ? [x] : []))).toEqual(expect.arrayContaining(['WebFetch', 'WebSearch']))
    expect(enforcementFor('grok', perms).level).toBe('partial')
  })
})

describe('Grok Build: Lauf gegen Fake-CLI', () => {
  // Fake-CLI: schreibt ihre Argumente und GROK_DISABLE_AUTOUPDATER in eine Datei und gibt NDJSON aus
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-grok-fake-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const bin = join(dir, 'grok')
  const ndjson = join(dir, 'out.ndjson')
  writeFileSync(ndjson, LINES.join('\n') + '\n')
  writeFileSync(
    bin,
    [
      '#!/bin/sh',
      'printf "%s\\n" "$@" > "$GROK_FAKE_ARGS"',
      'echo "AUTOUPDATER=$GROK_DISABLE_AUTOUPDATER" >> "$GROK_FAKE_ARGS"',
      'echo "HOME=$HOME" >> "$GROK_FAKE_ARGS"',
      'echo "GROK_HOME=$GROK_HOME" >> "$GROK_FAKE_ARGS"',
      'echo "MANAGED=$GROK_MANAGED_MCPS_ENABLED/$GROK_MANAGED_MCP_GATEWAY_TOOLS_ENABLED" >> "$GROK_FAKE_ARGS"',
      'case "$*" in *LIMIT*) echo \'{"type":"error","message":"429 Too Many Requests"}\'; echo "rate limited" >&2; exit 1;; esac',
      'cat "$GROK_FAKE_OUT"',
      'exit 0',
      ''
    ].join('\n')
  )
  chmodSync(bin, 0o755)

  async function run(prompt: string, extra: Partial<HarnessRunInput> = {}): Promise<{ events: HarnessEvent[]; args: string[] }> {
    const argsFile = join(dir, `args-${Math.random().toString(36).slice(2)}`)
    const r = new GrokAdapter({ binary: bin }).start({ ...baseInput, location: { kind: 'local', cwd: dir }, prompt, env: { GROK_FAKE_ARGS: argsFile, GROK_FAKE_OUT: ndjson }, ...extra })
    const events: HarnessEvent[] = []
    for await (const e of r.events) events.push(e)
    return { events, args: readFileSync(argsFile, 'utf8').trim().split('\n') }
  }

  it('erfolgreicher Lauf: Sitzung vorab, Text, Werkzeuge, Ergebnis, Exit 0', async () => {
    const { events, args } = await run('Fasse zusammen')
    const sid = args[args.indexOf('--session-id') + 1]
    expect(sid).toMatch(/^[0-9a-f-]{36}$/)
    expect(events[0]).toEqual({ type: 'session', sessionId: sid })
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { text: string }).text).join('')).toBe('Hier ist die Zusammenfassung.')
    expect(events.filter((e) => e.type === 'tool_use')).toHaveLength(3)
    expect(events.find((e) => e.type === 'result')).toMatchObject({ isError: false, costUsd: 0.0127 })
    expect(events.filter((e) => e.type === 'error')).toEqual([])
    expect(events.at(-1)).toEqual({ type: 'exit', code: 0 })
    expect(args).toContain('--single=Fasse zusammen')
    expect(args).toContain('AUTOUPDATER=1')
    expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'dontAsk', '--cwd', dir]))
  })

  it('Fortsetzung: --resume, Sitzung aus dem end-Event', async () => {
    const { events, args } = await run('Weiter', { resumeSessionId: 'alt-1' })
    expect(args).toEqual(expect.arrayContaining(['--resume', 'alt-1']))
    expect(args).not.toContain('--session-id')
    expect(events.filter((e) => e.type === 'session')).toEqual([{ type: 'session', sessionId: '0b7c9a52-1111-4f1e-9d3e-2a4b5c6d7e8f' }])
  })

  it('Inkognito (isolatedHome): eigenes HOME, Konto-Connectors aus, nur Lesen und Web; ohne isolatedHome unverändert', async () => {
    const isolatedHome = join(dir, 'ink', '.leitstand-home')
    const iso = await run('Hallo', { role: 'coordinator', mcp: { url: '', token: '' }, isolatedHome })
    expect(iso.args).toEqual(expect.arrayContaining([`HOME=${isolatedHome}`, `GROK_HOME=${join(isolatedHome, '.grok')}`, 'MANAGED=false/false', '--no-memory', '--no-subagents']))
    expect(iso.args[iso.args.indexOf('--tools') + 1]).toBe('read_file,list_dir,grep,web_search,web_fetch')
    expect(iso.args).not.toContain('--plugin-dir')
    expect(statSync(join(isolatedHome, '.grok')).mode & 0o777).toBe(0o700)

    const plain = await run('Hallo', { role: 'coordinator' })
    expect(plain.args).toContain(`HOME=${process.env.HOME}`)
    expect(plain.args).toContain('MANAGED=/')
    expect(plain.args).not.toContain('--tools')
  })

  it('Inkognito-Umgebung: Anmeldung bleibt an ihrem Ort, Nutzer-Quellen und Telemetrie aus', () => {
    const e = grokIsolationEnv('/tmp/h', { GROK_HOME: '/Users/x/grok', GROK_CONFIG_PATH: '/Users/x/overlay.toml' })
    expect(e).toMatchObject({ GROK_AUTH_PATH: '/Users/x/grok/auth.json', GROK_CONFIG: '{}', GROK_LOG_FILE: '/tmp/h/.grok/grok.log', GROK_EXTERNAL_OTEL: '0', DISABLE_TELEMETRY: '1' })
    expect(e).toMatchObject({ GROK_CLAUDE_MCPS_ENABLED: 'false', GROK_CLAUDE_HOOKS_ENABLED: 'false', GROK_CURSOR_MCPS_ENABLED: 'false', GROK_CURSOR_SKILLS_ENABLED: 'false' })
    expect(grokIsolationEnv('/tmp/h', { GROK_AUTH_PATH: '/a/b.json' }).GROK_AUTH_PATH).toBe('/a/b.json')
  })

  it('Limit-Fehler mit Exit 1: eine Limit-Meldung, kein zweiter Fehler über den Exit-Code', async () => {
    const { events } = await run('LIMIT bitte')
    expect(events.filter((e) => e.type === 'limit')).toEqual([{ type: 'limit', message: '429 Too Many Requests' }])
    expect(events.filter((e) => e.type === 'error')).toEqual([])
    expect(events.find((e) => e.type === 'session')).toBeUndefined()
    expect(events.at(-1)).toEqual({ type: 'exit', code: 1 })
  })
})

describe('Grok Build: Connector-Import aus ~/.grok/config.toml (nur lesend)', () => {
  it('liest [mcp_servers.*] global und im Projekt, löst ${VAR} auf, maskiert Werte', async () => {
    const { mkdirSync } = await import('node:fs')
    const { initContext } = await import('../src/main/context')
    const { scanImportCandidates } = await import('../src/main/hub/connector-import')
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-grok-imp-')), deviceName: 'Test' })
    const home = mkdtempSync(join(tmpdir(), 'leitstand-grok-home-'))
    const proj = join(home, 'proj')
    mkdirSync(join(home, '.grok'), { recursive: true })
    mkdirSync(join(proj, '.grok'), { recursive: true })
    writeFileSync(
      join(home, '.grok', 'config.toml'),
      '[mcp_servers.internal]\nurl = "https://mcp.internal.example.com/mcp"\nheaders = { "Authorization" = "Bearer ${INTERNAL_TOKEN}" }\n\n[mcp_servers.files]\ncommand = "/usr/local/bin/files-mcp"\nargs = ["--root", "/tmp"]\nenv = { FILES_KEY = "grok-geheim-1" }\nenabled = false\n'
    )
    writeFileSync(join(proj, '.grok', 'config.toml'), '[mcp_servers.tok]\nurl = "https://t.example/mcp"\nbearer_token_env_var = "TOK"\n')
    const list = scanImportCandidates({ home, projectPaths: [proj], env: { INTERNAL_TOKEN: 'int-geheim-2', TOK: 'tok-geheim-3' } })
    const json = JSON.stringify(list)
    for (const s of ['grok-geheim-1', 'int-geheim-2', 'tok-geheim-3']) expect(json).not.toContain(s)
    const by = (n: string) => list.find((c) => c.source === 'grok' && c.originalName === n)!
    expect(by('internal')).toMatchObject({ transport: 'http', origin: '~/.grok/config.toml', headers: [{ key: 'Authorization', resolved: true }] })
    expect(by('files')).toMatchObject({ transport: 'stdio', command: '/usr/local/bin/files-mcp', env: [{ key: 'FILES_KEY', resolved: true }] })
    expect(by('tok')).toMatchObject({ transport: 'http', origin: '~/proj/.grok/config.toml', headers: [{ key: 'Authorization', resolved: true }] })
  })
})

describe('Grok Build am SSH-Ziel (nur lesend)', () => {
  it('Version und Login-Datei aus dem Prüfskript', async () => {
    const { parseRemoteHarnesses, remoteHarnessScript } = await import('../src/main/locations/remote-harness')
    expect(remoteHarnessScript()).toContain('${GROK_HOME:-$HOME/.grok}/auth.json')
    const out = ['H\tgrok\tpath\t/home/u/.local/bin/grok', 'H\tgrok\tversion\tgrok 0.1.42', 'H\tgrok\tcreds\tyes'].join('\n')
    expect(parseRemoteHarnesses(out).find((h) => h.harness === 'grok')).toEqual({ harness: 'grok', installed: true, path: '/home/u/.local/bin/grok', version: '0.1.42', loggedIn: true, detail: null })
    expect(parseRemoteHarnesses('').find((h) => h.harness === 'grok')).toMatchObject({ installed: false, detail: 'grok ist am Ziel nicht installiert' })
  })
})

describe('Grok Build: Login-Erkennung', () => {
  it('leere auth.json ({}) zählt als nicht angemeldet, Einträge als angemeldet', () => {
    const d = mkdtempSync(join(tmpdir(), 'leitstand-grok-auth-'))
    try {
      const f = join(d, 'auth.json')
      expect(grokAuthHasEntry(f)).toBe(false)
      writeFileSync(f, '{}')
      expect(grokAuthHasEntry(f)).toBe(false)
      writeFileSync(f, '{"x":{}}')
      expect(grokAuthHasEntry(f)).toBe(true)
      writeFileSync(f, 'kein json')
      expect(grokAuthHasEntry(f)).toBe(true)
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
  it('„Not signed in“ wird zu einem deutschen Hinweis mit grok login', () => {
    const p = new GrokStreamParser(null)
    const ev = p.parse({ type: 'error', message: 'Not signed in. To authenticate without a browser, run: grok login --device-code' })
    expect(ev).toEqual([{ type: 'error', message: expect.stringContaining('grok login') }])
    expect(JSON.stringify(ev)).not.toContain('Not signed in')
  })
})
