// Koordinator mit jeder Harness: Wählbarkeit, Koordinator-Bezug des MCP-Servers, Argumente je CLI (nur lesend),
// Start mit Codex gegen eine Fake-CLI (ruft thread_start und memory_write über den echten MCP-Server) und
// Harness-Wechsel mit Übergabe des Chat-Verlaufs.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { harnessPickability } from '@shared/harness-pick'
import { getRepo, initContext } from '../src/main/context'
import { coordinatorRole } from '../src/main/coordinator/prompt'
import { coordinatorChoiceFor, coordinatorSessions, getCoordinatorDefault, sendChat, setCoordinatorDefault, setProjectCoordinator, waitForCoordinatorIdle } from '../src/main/coordinator/coordinator'
import { buildClaudeCoordinatorArgs } from '../src/main/harness/claude-code'
import { buildCodexArgs, CodexAdapter } from '../src/main/harness/codex'
import { buildGeminiArgs } from '../src/main/harness/gemini'
import { buildGrokArgs } from '../src/main/harness/grok'
import { OPENCODE_COORDINATOR_PERMISSION } from '../src/main/harness/opencode'
import { refreshHarnesses, setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { COORDINATOR_MCP_TOOL_NAMES, getMcpEndpoint, MCP_TOOL_NAMES, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'
import { clearHarnessLimit, setHarnessInfoProvider } from '../src/main/routing/availability'
import { waitForThreadIdle } from '../src/main/threads/manager'

const info = (id: HarnessId, status: HarnessInfo['status'], extra: Partial<HarnessInfo> = {}): HarnessInfo => ({
  id,
  label: id,
  installed: status !== 'not_installed',
  binaryPath: null,
  version: '1',
  loggedIn: status === 'connected' ? true : status === 'not_logged_in' ? false : null,
  plan: null,
  status,
  detail: null,
  models: [],
  ...extra
})

/** Fake-Adapter: spielt je Lauf ein Skript ab und merkt sich die Eingaben. */
class FakeAdapter implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  scripts: HarnessEvent[][] = []
  constructor(
    readonly id: HarnessId,
    public status: HarnessInfo['status'] = 'connected'
  ) {}
  async detect() {
    return info(this.id, this.status)
  }
  start(input: HarnessRunInput) {
    this.inputs.push(input)
    const script = this.scripts.shift() ?? [{ type: 'text', text: 'ok' }, { type: 'result', text: 'ok' }, { type: 'exit', code: 0 }]
    const q = new AsyncQueue<HarnessEvent>()
    void (async () => {
      for (const e of script) {
        await new Promise((r) => setTimeout(r, 1))
        q.push(e)
      }
      q.close()
    })()
    return { events: q, stop: async () => q.close() }
  }
}

describe('Wählbarkeit einer Harness', () => {
  it('sperrt nur „nicht installiert“ und „nicht angemeldet“ – mit Grund und Hinweis', () => {
    expect(harnessPickability('gemini', info('gemini', 'not_installed'))).toMatchObject({ pickable: false, reason: 'Gemini CLI ist nicht installiert' })
    const nl = harnessPickability('codex', info('codex', 'not_logged_in'))
    expect(nl.pickable).toBe(false)
    expect(nl.reason).toBe('Codex ist nicht angemeldet')
    expect(nl.hint).toContain('`codex login`')
  })
  it('lässt Limit, Erkennungsfehler, unbekannten Status und Ortsgrenzen wählbar und nennt sie', () => {
    expect(harnessPickability('grok', info('grok', 'error', { detail: 'Zeitüberschreitung' }))).toMatchObject({ pickable: true, warning: 'Erkennung unsicher: Zeitüberschreitung' })
    expect(harnessPickability('codex', info('codex', 'connected'), { limited: true }).warning).toMatch(/Limit erreicht/)
    expect(harnessPickability('opencode', undefined)).toMatchObject({ pickable: true, warning: null })
    expect(harnessPickability('opencode', info('opencode', 'connected'), { locationNote: 'läuft nur lokal' }).warning).toBe('läuft nur lokal')
    expect(harnessPickability('claude-code', info('claude-code', 'connected'))).toEqual({ pickable: true, reason: null, hint: null, warning: null })
  })
})

describe('Koordinator-Argumente je CLI: nur lesend, nur Leitstand-Werkzeuge', () => {
  const base: HarnessRunInput = {
    threadId: 'coordinator:prj_1',
    projectId: 'prj_1',
    role: 'coordinator',
    location: { kind: 'local', cwd: '/tmp/projekt' },
    prompt: 'Hallo',
    systemContext: 'ROLLE',
    model: 'm1',
    effort: 'low',
    mcp: { url: 'http://127.0.0.1:5000/mcp?project=prj_1&role=coordinator', token: 'geheim' },
    extraMcp: []
  }
  it('Claude Code: eingebaute Werkzeuge nur lesend, Koordinator-Werkzeuge vorab erlaubt, keine Rechte-Abfrage', () => {
    const a = buildClaudeCoordinatorArgs(base, '/tmp/mcp.json')
    expect(a).toEqual(expect.arrayContaining(['--model', 'm1', '--effort', 'low', '--mcp-config', '/tmp/mcp.json', '--strict-mcp-config', '--setting-sources', 'project']))
    expect(a[a.indexOf('--tools') + 1]).toBe('Read,Glob,Grep,WebSearch,WebFetch')
    expect(a[a.indexOf('--disallowedTools') + 1]).toBe('Bash,Edit,Write,MultiEdit,NotebookEdit,CronCreate,CronDelete,CronList,ScheduleWakeup')
    const allowed = a[a.indexOf('--allowedTools') + 1].split(',')
    expect(allowed).toEqual(expect.arrayContaining(COORDINATOR_MCP_TOOL_NAMES.map((n) => `mcp__leitstand__${n}`)))
    expect(allowed.some((t) => t.startsWith('Bash') || t === 'Edit' || t === 'Write')).toBe(false)
    expect(a).not.toContain('--permission-prompt-tool')
    expect(a.join(' ')).not.toContain('geheim')
  })
  it('Codex: Sandbox read-only, Modell, Aufwand, Leitstand-MCP mit Token aus der Umgebung', () => {
    const a = buildCodexArgs(base, null)
    expect(a).toEqual(expect.arrayContaining(['-m', 'm1', '-c', 'sandbox_mode="read-only"', '-c', 'model_reasoning_effort="low"']))
    expect(a).toContain(`mcp_servers.leitstand.url=${JSON.stringify(base.mcp.url)}`)
    expect(a.join(' ')).not.toContain('geheim')
    // Thread bleibt bei workspace-write
    expect(buildCodexArgs({ ...base, role: undefined }, null)).toContain('sandbox_mode="workspace-write"')
  })
  it('Gemini: Freigabe-Modus default (Schreiben wird im Hintergrund abgelehnt), Thread: auto_edit', () => {
    const a = buildGeminiArgs(base, null)
    expect(a[a.indexOf('--approval-mode') + 1]).toBe('default')
    const t = buildGeminiArgs({ ...base, role: undefined }, null)
    expect(t[t.indexOf('--approval-mode') + 1]).toBe('auto_edit')
  })
  it('Grok: dontAsk, Lesen/Web/Leitstand erlaubt, Schreiben und Shell gesperrt', () => {
    const a = buildGrokArgs(base, null, 'sid', '/tmp/plugin')
    expect(a).toEqual(expect.arrayContaining(['--permission-mode', 'dontAsk', '--allow', 'MCPTool(leitstand__*)', '--deny', 'Edit', '--deny', 'Write', '--deny', 'Bash']))
    expect(a).not.toContain('Edit(./**)')
  })
  it('OpenCode: Schreiben und Shell abgelehnt', () => {
    expect(OPENCODE_COORDINATOR_PERMISSION).toMatchObject({ edit: 'deny', bash: 'deny' })
  })
})

describe('Koordinator über den Leitstand-MCP-Server', () => {
  let srv: RunningMcpServer
  const adapters: Partial<Record<HarnessId, FakeAdapter>> = {}
  const fakeDir = mkdtempSync(join(tmpdir(), 'leitstand-codex-fake-'))

  beforeAll(async () => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-koharness-')), deviceName: 'Test' })
    srv = await startMcpServer()
    setMcpEndpointResolver(srv.endpoint)
    setHarnessInfoProvider(() => [])
  })
  afterAll(async () => {
    for (const id of ['claude-code', 'codex', 'gemini', 'opencode', 'grok'] as HarnessId[]) setAdapterForTests(id, null)
    setMcpEndpointResolver(null)
    setHarnessInfoProvider(null)
    await srv.close()
    rmSync(fakeDir, { recursive: true, force: true })
  })
  beforeEach(async () => {
    clearHarnessLimit()
    for (const id of ['claude-code', 'codex', 'gemini', 'opencode', 'grok'] as HarnessId[]) {
      adapters[id] = new FakeAdapter(id)
      setAdapterForTests(id, adapters[id]!)
    }
    await refreshHarnesses()
  })

  const project = () => getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-koharness-p-')) })

  it('Koordinator-Bezug: eigene Werkzeuge, eigenes Token, kein Zugriff mit Thread-Token', async () => {
    const p = project()
    const ep = getMcpEndpoint({ projectId: p.id, role: 'coordinator' })
    expect(ep.url).toContain('role=coordinator')
    const connect = async (token: string) => {
      const c = new Client({ name: 't', version: '1' })
      await c.connect(new StreamableHTTPClientTransport(new URL(ep.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
      return c
    }
    const c = await connect(ep.token)
    const names = (await c.listTools()).tools.map((t) => t.name).sort()
    expect(names).toEqual([...COORDINATOR_MCP_TOOL_NAMES].sort())
    expect(names).not.toContain(MCP_TOOL_NAMES.permissionRequest)
    await c.close()
    // Token des Projekts ohne Rolle (bzw. eines Threads) öffnet den Koordinator-Bezug nicht
    await expect(connect(getMcpEndpoint({ projectId: p.id }).token)).rejects.toThrow()
  })

  it('jede installierte und angemeldete Harness ist als Koordinator wählbar – je Projekt und als Standard', async () => {
    const p = project()
    expect(coordinatorChoiceFor(p)).toMatchObject({ harness: 'claude-code', inherited: true })
    for (const h of ['codex', 'gemini', 'opencode', 'grok', 'claude-code'] as HarnessId[]) {
      const u = setProjectCoordinator(p.id, { harness: h })
      expect(coordinatorChoiceFor(u)).toMatchObject({ harness: h, inherited: false })
    }
    const u = setProjectCoordinator(p.id, { harness: 'codex', model: 'gpt-5.6-luna', effort: 'xhigh' })
    expect(coordinatorChoiceFor(u)).toEqual({ harness: 'codex', model: 'gpt-5.6-luna', effort: 'xhigh', inherited: false })
    expect(() => setProjectCoordinator(p.id, { harness: 'gemini', effort: 'high' })).toThrow(/Aufwand „high“ gibt es bei Gemini CLI nicht/)
    // Globaler Standard gilt für Projekte ohne eigene Wahl
    setCoordinatorDefault({ harness: 'opencode', model: null, effort: 'low' })
    const q = project()
    expect(coordinatorChoiceFor(q)).toEqual({ harness: 'opencode', model: null, effort: 'low', inherited: true })
    expect(coordinatorChoiceFor(setProjectCoordinator(u.id, { harness: null }))).toMatchObject({ harness: 'opencode', inherited: true })
    setCoordinatorDefault({ harness: 'claude-code', model: null, effort: null })
    expect(getCoordinatorDefault().harness).toBe('claude-code')
  })

  it('nicht angemeldet oder nicht installiert bleibt gesperrt – mit Login-Hinweis', async () => {
    adapters.grok!.status = 'not_logged_in'
    adapters.gemini!.status = 'not_installed'
    await refreshHarnesses()
    const p = project()
    expect(() => setProjectCoordinator(p.id, { harness: 'grok' })).toThrow(/Grok Build ist nicht angemeldet\. Im Terminal `grok login` ausführen/)
    expect(() => setCoordinatorDefault({ harness: 'gemini', model: null, effort: null })).toThrow(/nicht installiert/)
  })

  it('Start mit Codex (Fake-CLI): startet einen Thread und schreibt Memory über den MCP-Server, nur lesend', async () => {
    // Fake-Codex: liest Auftrag und Argumente, ruft die Leitstand-Werkzeuge per HTTP und gibt codex-JSONL aus
    const script = join(fakeDir, 'codex.mjs')
    writeFileSync(
      script,
      `import { readFileSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
const stdin = readFileSync(0, 'utf8')
writeFileSync(process.env.CODEX_FAKE_LOG, JSON.stringify({ args, stdin, hasToken: !!process.env.LEITSTAND_MCP_TOKEN }))
const url = JSON.parse(args.find((a) => a.startsWith('mcp_servers.leitstand.url=')).slice('mcp_servers.leitstand.url='.length))
let id = 0
const rpc = async (method, params) => {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + process.env.LEITSTAND_MCP_TOKEN }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })
  const t = await res.text()
  const line = t.split('\\n').find((l) => l.startsWith('data: '))
  return JSON.parse(line ? line.slice(6) : t)
}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'thread.started', thread_id: 'codex-sess-1' })
const r1 = await rpc('tools/call', { name: 'thread_start', arguments: { title: 'Login prüfen', prompt: 'Prüfe den Login', harness: 'gemini' } })
out({ type: 'item.completed', item: { id: 'i1', type: 'mcp_tool_call', server: 'leitstand', tool: 'thread_start', arguments: {}, result: r1.result, status: 'completed' } })
const r2 = await rpc('tools/call', { name: 'memory_write', arguments: { slug: 'memory', content: '# Memory\\n\\n- Login wird geprüft' } })
out({ type: 'item.completed', item: { id: 'i2', type: 'mcp_tool_call', server: 'leitstand', tool: 'memory_write', arguments: {}, result: r2.result, status: 'completed' } })
out({ type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'Thread gestartet und Memory notiert.' } })
out({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } })
`
    )
    const bin = join(fakeDir, 'codex')
    writeFileSync(bin, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${script}" "$@"\n`)
    chmodSync(bin, 0o755)
    const log = join(fakeDir, 'log.json')
    const real = new CodexAdapter({ binary: bin })
    setAdapterForTests('codex', {
      id: 'codex',
      detect: async () => info('codex', 'connected'),
      start: (input) => real.start({ ...input, env: { ...input.env, CODEX_FAKE_LOG: log } })
    })
    await refreshHarnesses()

    const p = project()
    setProjectCoordinator(p.id, { harness: 'codex', model: 'gpt-5.6-luna', effort: 'low' })
    sendChat(p.id, 'Starte einen Thread für den Login und merk dir das im Memory.')
    await waitForCoordinatorIdle(p.id)

    const run = JSON.parse(readFileSync(log, 'utf8')) as { args: string[]; stdin: string; hasToken: boolean }
    expect(run.args).toEqual(expect.arrayContaining(['-m', 'gpt-5.6-luna', '-c', 'sandbox_mode="read-only"', '-c', 'model_reasoning_effort="low"']))
    expect(run.hasToken).toBe(true)
    expect(run.stdin).toContain(coordinatorRole().slice(0, 60))
    expect(run.stdin).toContain('Starte einen Thread für den Login')

    const threads = getRepo().listThreads(p.id)
    expect(threads).toHaveLength(1)
    expect(threads[0]).toMatchObject({ title: 'Login prüfen', harness: 'gemini' })
    await waitForThreadIdle(threads[0].id)
    expect(adapters.gemini!.inputs[0]).toMatchObject({ prompt: 'Prüfe den Login' })
    expect(getRepo().listDocs(p.id, false).find((d) => d.slug === 'memory')!.content).toContain('Login wird geprüft')

    const chat = getRepo().listMessages(p.id, null)
    expect(chat.some((m) => m.kind === 'thread_card' && m.meta.threadId === threads[0].id)).toBe(true)
    expect(chat.find((m) => m.role === 'coordinator' && m.kind === 'text')).toMatchObject({ content: 'Thread gestartet und Memory notiert.', meta: { harness: 'codex' } })
    expect(chat.some((m) => m.kind === 'error')).toBe(false)
    expect(coordinatorSessions(p.id).codex?.sessionId).toBe('codex-sess-1')
  })

  it('Harness-Wechsel behält den Chat: neue Sitzung mit Übergabe, Rückkehr setzt die alte Sitzung mit Kurzfassung fort', async () => {
    const p = project()
    setProjectCoordinator(p.id, { harness: 'codex' })
    adapters.codex!.scripts.push([{ type: 'session', sessionId: 'cx-1' }, { type: 'text', text: 'Zielbild notiert.' }, { type: 'result', text: 'Zielbild notiert.' }, { type: 'exit', code: 0 }])
    sendChat(p.id, 'Wir bauen einen Rechnungsexport.')
    await waitForCoordinatorIdle(p.id)

    setProjectCoordinator(p.id, { harness: 'opencode', model: 'ollama/qwen' })
    expect(getRepo().listMessages(p.id, null).some((m) => m.meta.coordinatorSwitch === true && m.content.includes('von Codex zu OpenCode'))).toBe(true)
    adapters.opencode!.scripts.push([{ type: 'session', sessionId: 'oc-1' }, { type: 'text', text: 'Ich übernehme.' }, { type: 'result', text: 'Ich übernehme.' }, { type: 'exit', code: 0 }])
    sendChat(p.id, 'Wie ist der Stand?')
    await waitForCoordinatorIdle(p.id)
    const oc = adapters.opencode!.inputs[0]
    expect(oc).toMatchObject({ role: 'coordinator', resumeSessionId: null, model: 'ollama/qwen' })
    expect(oc.systemContext).toContain('Previous history in the project chat (handover)')
    expect(oc.systemContext).toContain('User: Wir bauen einen Rechnungsexport.')
    expect(oc.systemContext).toContain('Coordinator: Zielbild notiert.')
    expect(oc.systemContext).not.toContain('Wie ist der Stand?')
    expect(oc.prompt).toContain('Wie ist der Stand?')
    expect(oc.prompt).toContain('<context>')

    // Zurück zu Codex: alte Sitzung fortsetzen, mit Kurzfassung dessen, was OpenCode inzwischen gemacht hat
    setProjectCoordinator(p.id, { harness: 'codex' })
    sendChat(p.id, 'Weiter.')
    await waitForCoordinatorIdle(p.id)
    const cx = adapters.codex!.inputs[1]
    expect(cx.resumeSessionId).toBe('cx-1')
    expect(cx.prompt).toContain('In the meantime, OpenCode has worked in the project chat')
    expect(cx.prompt).toContain('Ich übernehme.')
    expect(cx.systemContext).not.toContain('Previous history')
    expect(getRepo().listMessages(p.id, null).filter((m) => m.role === 'coordinator').map((m) => m.meta.harness)).toEqual(['codex', 'opencode', 'codex'])
  })

  it('gleiche Harness, aber Chat-Einträge von einem anderen Gerät: Kurzfassung statt stiller Lücke; eigene Antwort nie', async () => {
    const p = project()
    setProjectCoordinator(p.id, { harness: 'codex' })
    adapters.codex!.scripts.push([{ type: 'session', sessionId: 'cx-a' }, { type: 'text', text: 'Erster Zug.' }, { type: 'result', text: 'Erster Zug.' }, { type: 'exit', code: 0 }])
    sendChat(p.id, 'Eins')
    await waitForCoordinatorIdle(p.id)
    const n = adapters.codex!.inputs.length
    adapters.codex!.scripts.push([{ type: 'text', text: 'Zweiter Zug.' }, { type: 'result', text: 'Zweiter Zug.' }, { type: 'exit', code: 0 }])
    sendChat(p.id, 'Zwei')
    await waitForCoordinatorIdle(p.id)
    // Folgezug ohne fremde Einträge: keine Kurzfassung (auch nicht der eigenen Antwort)
    expect(adapters.codex!.inputs[n].prompt).not.toContain('Kurzfassung')
    // Eintrag, den die Sitzung nicht kennt (z. B. auf dem anderen Gerät entstanden)
    await new Promise((r) => setTimeout(r, 5))
    getRepo().addMessage({ projectId: p.id, threadId: null, role: 'coordinator', kind: 'text', content: 'Auf dem Mac mini erledigt.', meta: { harness: 'codex' } })
    adapters.codex!.scripts.push([{ type: 'text', text: 'Ok.' }, { type: 'result', text: 'Ok.' }, { type: 'exit', code: 0 }])
    sendChat(p.id, 'Drei')
    await waitForCoordinatorIdle(p.id)
    const third = adapters.codex!.inputs[n + 1]
    expect(third.resumeSessionId).toBe('cx-a')
    expect(third.prompt).toContain('Auf dem Mac mini erledigt.')
    expect(third.prompt).not.toContain('Zweiter Zug.')
  })

  it('verlorene Sitzung: einmal frisch mit Verlauf statt Fehler', async () => {
    const p = project()
    setProjectCoordinator(p.id, { harness: 'grok' })
    adapters.grok!.scripts.push([{ type: 'session', sessionId: 'g-1' }, { type: 'text', text: 'Hallo.' }, { type: 'result', text: 'Hallo.' }, { type: 'exit', code: 0 }])
    sendChat(p.id, 'Erste Nachricht')
    await waitForCoordinatorIdle(p.id)
    adapters.grok!.scripts.push([{ type: 'result', text: 'Session g-1 not found', isError: true }, { type: 'exit', code: 1 }])
    adapters.grok!.scripts.push([{ type: 'session', sessionId: 'g-2' }, { type: 'text', text: 'Wieder da.' }, { type: 'result', text: 'Wieder da.' }, { type: 'exit', code: 0 }])
    sendChat(p.id, 'Zweite Nachricht')
    await waitForCoordinatorIdle(p.id)
    const [, second, third] = adapters.grok!.inputs
    expect(second.resumeSessionId).toBe('g-1')
    expect(third.resumeSessionId).toBeNull()
    expect(third.systemContext).toContain('User: Erste Nachricht')
    expect(coordinatorSessions(p.id).grok?.sessionId).toBe('g-2')
    expect(getRepo().listMessages(p.id, null).some((m) => m.kind === 'error')).toBe(false)
  })

  it('nicht angemeldete Harness: Zug bricht mit Grund und Login-Befehl ab, statt still zu hängen', async () => {
    const p = project()
    setProjectCoordinator(p.id, { harness: 'codex' })
    adapters.codex!.status = 'not_logged_in'
    await refreshHarnesses()
    sendChat(p.id, 'Hallo')
    await waitForCoordinatorIdle(p.id)
    const err = getRepo().listMessages(p.id, null).find((m) => m.kind === 'error')!
    expect(err.content).toContain('Codex ist nicht angemeldet')
    expect(err.content).toContain('`codex login`')
    expect(adapters.codex!.inputs).toHaveLength(0)
  })
})

describe('Koordinator ohne fremde MCP-Server', () => {
  it('Codex: Server aus config.toml und Plugins aus, Leitstand bleibt', async () => {
    const { codexConfiguredMcpServers, codexCoordinatorConnectors, codexUserMcpOffArgs } = await import('../src/main/harness/codex')
    expect(codexConfiguredMcpServers('[mcp_servers.blender]\ncommand="x"\n[mcp_servers.blender.env]\nA="1"\n[mcp_servers."mein server"]\nurl="u"\n[mcp_servers.leitstand]\nurl="v"\n')).toEqual(['blender', 'mein server'])
    const home = mkdtempSync(join(tmpdir(), 'codex-home-'))
    writeFileSync(join(home, 'config.toml'), '[mcp_servers.rounds]\ncommand = "r"\n')
    expect(codexUserMcpOffArgs(home)).toEqual(['-c', 'features.plugins=false', '-c', 'features.apps=false', '-c', 'mcp_servers.rounds.enabled=false'])
    // Gleichnamiger Leitstand-Connector bekommt im Koordinator einen eigenen Schlüssel, der des Nutzers bleibt aus
    expect(codexCoordinatorConnectors([{ name: 'rounds', transport: 'http', url: 'http://127.0.0.1:1/connector/c' }, { name: 'echo', transport: 'http', url: 'http://127.0.0.1:1/connector/d' }] as never, home).map((c) => c.name)).toEqual(['rounds-leitstand', 'echo'])
  })
  it('OpenCode: alles verboten außer Lesen, Web und Leitstand', async () => {
    const { OPENCODE_COORDINATOR_PERMISSION: p } = await import('../src/main/harness/opencode')
    expect(Object.keys(p)[0]).toBe('*')
    expect(p['*']).toBe('deny')
    expect(p['leitstand_*']).toBe('allow')
    expect(p.bash).toBe('deny')
    expect(p.edit).toBe('deny')
  })

  it('Koordinator: Adapter nehmen nur Connectors über den Proxy (zweite Sicherung)', async () => {
    const { coordinatorExtraMcp } = await import('../src/main/harness/types')
    const extraMcp = [
      { name: 'web', transport: 'http', url: 'http://127.0.0.1:1/connector/con_a?project=p&role=coordinator', headers: {} },
      { name: 'direkt', transport: 'http', url: 'https://example.invalid/mcp', headers: {} },
      { name: 'lokal', transport: 'stdio', command: 'true' }
    ]
    const mcp = { url: 'http://127.0.0.1:1/mcp?project=p&role=coordinator', token: 't' }
    expect(coordinatorExtraMcp({ extraMcp, mcp } as never)?.map((c) => c.name)).toEqual(['web'])
    // Fremder Host mit gleichem Pfad: nicht
    expect(coordinatorExtraMcp({ extraMcp: [{ name: 'x', transport: 'http', url: 'https://fremd.invalid/connector/con_a' }], mcp } as never)).toEqual([])
  })
})
