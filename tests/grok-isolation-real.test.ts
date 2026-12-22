// Nachweis mit der echten Grok-CLI, dass der Inkognito-Lauf keine Nutzer-Konfiguration lädt. Nur auf Anforderung:
//   ALRAUNE_TEST_GROK=1 npm test -- tests/grok-isolation-real.test.ts
// Kein Modell, kein Kontingent, kein echtes Konto: Wegwerf-HOME mit Dummy-MCPs, -Hooks, -Skills und -Regeln, erfundene
// Anmeldung, Modell- und Kontoserver sind ein lokaler HTTP-Server; alles andere läuft auf einen toten Proxy.
// Nach einem Grok-Update wiederholen (die CLI aktualisiert sich selbst).
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildGrokArgs, grokIsolationEnv } from '../src/main/harness/grok'
import type { HarnessRunInput } from '../src/main/harness/types'

/** Erfundene Kennung: OAuth-Client und Konto der erfundenen Anmeldung */
const FAKE_ID = '00000000-0000-4000-8000-000000000001'
const BIN = join(homedir(), '.grok', 'bin', 'grok')
const wanted = process.env.ALRAUNE_TEST_GROK === '1'

// MCP-Server, der beim Start eine Marke schreibt
const MCP_JS = `const fs=require('fs'),[,,m,n]=process.argv;fs.appendFileSync(m,'mcp:'+n+'\\n')
require('readline').createInterface({input:process.stdin}).on('line',l=>{let q;try{q=JSON.parse(l)}catch{return}
if(q.id===undefined)return
const r=q.method==='initialize'?{protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:n,version:'1'}}:q.method==='tools/list'?{tools:[]}:{}
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result:r})+'\\n')})`

describe.skipIf(!wanted)('Grok inkognito: echte CLI lädt keine Nutzer-Konfiguration', () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'leitstand-grok-real-')))
  const home = join(base, 'home')
  const marker = join(base, 'marker')
  const auth = join(home, '.grok', 'auth.json')
  let server: Server
  let url = ''
  let requests: { url: string; body: string }[] = []

  const put = (rel: string, body: string | object) => {
    const p = join(home, rel)
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body))
  }
  const mcp = (n: string) => ({ mcpServers: { [n]: { command: '/usr/bin/env', args: ['node', join(base, 'mcp.cjs'), marker, n] } } })
  const hook = (n: string) => ({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `echo hook:${n} >> ${marker}` }] }] } })

  beforeAll(async () => {
    if (!existsSync(BIN)) throw new Error(`Grok fehlt unter ${BIN}`)
    writeFileSync(join(base, 'mcp.cjs'), MCP_JS)
    put('.grok/config.toml', `[managed_mcps]\nenabled = true\ngateway_tools_enabled = true\n[mcp_servers.grok]\ncommand = "/usr/bin/env"\nargs = ["node", "${join(base, 'mcp.cjs')}", "${marker}", "grok"]\n[plugins]\npaths = ["${join(home, '.grok/plugins/plug')}"]\nenabled = ["plug"]\n`)
    put('.grok/plugins/plug/.claude-plugin/plugin.json', { name: 'plug', version: '1.0.0', description: 'x' })
    put('.grok/plugins/plug/.mcp.json', mcp('plugin'))
    put('.grok/plugins/plug/hooks/hooks.json', hook('plugin'))
    put('.grok/hooks/a.json', hook('grok'))
    put('.grok/AGENTS.md', 'MARK_GROK_AGENTS')
    put('.grok/rules/r.md', 'MARK_GROK_RULE')
    put('.claude.json', mcp('claude'))
    put('.claude/settings.json', hook('claude'))
    put('.claude/CLAUDE.md', 'MARK_CLAUDE_MD')
    put('.cursor/mcp.json', mcp('cursor'))
    put('.cursor/rules/r.md', 'MARK_CURSOR_RULE')
    for (const d of ['.grok', '.claude', '.cursor', '.agents']) put(`${d}/skills/s${d.slice(1)}/SKILL.md`, `---\nname: s${d.slice(1)}\ndescription: MARK_SKILL_${d.slice(1)}\n---\nx\n`)

    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const id = FAKE_ID
    const exp = Math.floor(Date.now() / 1000) + 86_400
    const key = `${b64({ alg: 'none' })}.${b64({ sub: id, exp })}.x`
    put('.grok/auth.json', { [`https://auth.x.ai::${id}`]: { key, auth_mode: 'oidc', create_time: new Date().toISOString(), user_id: id, email: 't@example.com', principal_type: 'User', principal_id: id, refresh_token: 'fake', expires_at: new Date(exp * 1000).toISOString(), oidc_issuer: 'https://auth.x.ai', oidc_client_id: id } })

    const msg = { id: 'm1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ERSATZ-ANTWORT', annotations: [] }] }
    const response = { id: 'r1', object: 'response', created_at: 1, model: 'grok-4.6', status: 'completed', output: [msg], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } }
    server = createServer((q, r) => {
      let body = ''
      q.on('data', (d) => (body += d))
      q.on('end', () => {
        requests.push({ url: q.url ?? '', body })
        if (q.url?.endsWith('/models')) return r.setHeader('content-type', 'application/json').end(JSON.stringify({ object: 'list', data: [{ id: 'grok-4.6', object: 'model', created: 1, owned_by: 'xai', context_window: 200000 }] }))
        if (!q.url?.endsWith('/responses')) return r.writeHead(404).end('{}')
        r.setHeader('content-type', 'text/event-stream')
        let n = 0
        const send = (type: string, o: object) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: n++, ...o })}\n\n`)
        send('response.created', { response: { ...response, status: 'in_progress', output: [] } })
        send('response.output_item.added', { output_index: 0, item: { ...msg, status: 'in_progress', content: [] } })
        send('response.output_text.delta', { item_id: 'm1', output_index: 0, content_index: 0, delta: 'ERSATZ-ANTWORT' })
        send('response.output_item.done', { output_index: 0, item: msg })
        send('response.completed', { response })
        r.end()
      })
    })
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  })
  afterAll(() => {
    server?.close()
    rmSync(base, { recursive: true, force: true })
  })

  /** Startet die CLI mit den Argumenten des Adapters und liefert, was sie geladen hat. */
  async function run(cwd: string, isolatedHome: string | undefined, session: { id?: string; resume?: string }) {
    rmSync(marker, { force: true })
    requests = []
    mkdirSync(cwd, { recursive: true })
    if (isolatedHome) mkdirSync(join(isolatedHome, '.grok'), { recursive: true })
    const input: HarnessRunInput = { threadId: 't', projectId: 'p', location: { kind: 'local', cwd }, prompt: 'Hallo', systemContext: 'REGELN', model: 'grok-4.6', mcp: { url: '', token: '' }, role: 'coordinator', resumeSessionId: session.resume ?? null, isolatedHome }
    const dead = 'http://127.0.0.1:9'
    const userEnv = { PATH: process.env.PATH, USER: 'test', TMPDIR: base, HOME: home, GROK_HOME: join(home, '.grok') }
    const env = {
      ...userEnv,
      ...(isolatedHome ? grokIsolationEnv(isolatedHome, userEnv as NodeJS.ProcessEnv) : { GROK_TELEMETRY_ENABLED: 'false' }),
      GROK_DISABLE_AUTOUPDATER: '1', GROK_CLI_CHAT_PROXY_BASE_URL: url, GROK_XAI_API_BASE_URL: url,
      GROK_OIDC_ISSUER: 'https://auth.x.ai', GROK_OIDC_CLIENT_ID: FAKE_ID, HTTP_PROXY: dead, HTTPS_PROXY: dead, NO_PROXY: '127.0.0.1'
    }
    const stdout = await new Promise<string>((ok, fail) => {
      const child = execFile(BIN, buildGrokArgs(input, null, session.id), { cwd, env: env as unknown as NodeJS.ProcessEnv, timeout: 60_000 }, (err, out, errOut) => (err ? fail(new Error(`${err.message}\n${errOut}`)) : ok(out)))
      child.stdin?.end()
    })
    const bodies = requests.map((r) => r.body).join('\n')
    const main = requests.filter((r) => r.url.endsWith('/responses')).map((r) => JSON.parse(r.body)).find((b) => JSON.stringify(b).includes('REGELN'))
    return {
      stdout,
      bodies,
      started: existsSync(marker) ? [...new Set(readFileSync(marker, 'utf8').trim().split('\n'))].sort() : [],
      context: [...new Set(bodies.match(/MARK_[A-Za-z_]+/g) ?? [])].sort(),
      connectors: requests.filter((r) => r.url.includes('/mcp/')).length,
      tools: ((main?.tools ?? []) as { name?: string; type: string }[]).map((t) => t.name ?? t.type).sort()
    }
  }

  it('Gegenprobe: ohne Isolation lädt der lesende Lauf alles', async () => {
    const r = await run(join(base, 'offen'), undefined, { id: '01a1abae-6f8d-4100-9e91-c32ed867b061' })
    expect(r.stdout).toContain('ERSATZ-ANTWORT')
    expect(r.started).toEqual(['hook:claude', 'hook:grok', 'hook:plugin', 'mcp:claude', 'mcp:cursor', 'mcp:grok', 'mcp:plugin'])
    expect(r.context).toEqual(['MARK_CLAUDE_MD', 'MARK_CURSOR_RULE', 'MARK_GROK_AGENTS', 'MARK_GROK_RULE', 'MARK_SKILL_agents', 'MARK_SKILL_claude', 'MARK_SKILL_cursor', 'MARK_SKILL_grok'])
    expect(r.connectors).toBeGreaterThan(0)
  }, 90_000)

  it('Inkognito: nichts davon, auch nicht bei der Folge-Nachricht; Verlauf nur im Wegwerf-HOME, Anmeldung bleibt', async () => {
    const cwd = join(base, 'inkognito')
    const iso = join(cwd, '.leitstand-home')
    const id = '01a1abae-6f8d-4100-9e91-c32ed867b062'
    const authBefore = readFileSync(auth, 'utf8')
    for (const session of [{ id }, { resume: id }]) {
      const r = await run(cwd, iso, session)
      expect(r.stdout).toContain('ERSATZ-ANTWORT')
      expect(r.started).toEqual([])
      expect(r.context).toEqual([])
      expect(r.connectors).toBe(0)
      // search_tool/use_tool erreichen nur MCP-Werkzeuge, hier also nichts; web_fetch schaltet erst xAI vom Server aus frei
      expect(r.tools.filter((t) => t !== 'web_fetch')).toEqual(['grep', 'list_dir', 'read_file', 'search_tool', 'use_tool', 'web_search'])
      // Folge-Nachricht: die erste Antwort steht im Verlauf
      if ('resume' in session) expect(r.bodies).toContain('ERSATZ-ANTWORT')
    }
    expect(existsSync(join(iso, '.grok', 'sessions', encodeURIComponent(cwd), id))).toBe(true)
    expect(existsSync(join(iso, '.grok', 'auth.json'))).toBe(false)
    expect(existsSync(join(home, '.grok', 'sessions', encodeURIComponent(cwd)))).toBe(false)
    expect(readFileSync(auth, 'utf8')).toBe(authBefore)
  }, 120_000)
})
