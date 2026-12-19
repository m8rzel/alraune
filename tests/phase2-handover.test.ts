// Harness-Wechsel mit Übergabe, Sitzung je Harness, Ausweich bei Limit, Modell/Aufwand, Connector-Abbildung je Adapter.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { McpServerSpec } from '@shared/api/hub'
import type { HarnessInfo } from '@shared/types'
import { getRepo, initContext } from '../src/main/context'
import { buildClaudeArgs, claudeMcpConfig } from '../src/main/harness/claude-code'
import { buildCodexArgs, codexExtraMcp } from '../src/main/harness/codex'
import { buildGeminiArgs, geminiSettings } from '../src/main/harness/gemini'
import { opencodeConfig } from '../src/main/harness/opencode'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { availabilityForLocation, clearHarnessLimit, harnessLimitedUntil, setHarnessInfoProvider } from '../src/main/routing/availability'
import { fallbackStatusText, pickFallbackHarness } from '../src/main/routing/fallback'
import { restoreLimits } from '../src/main/quota/service'
import { buildCatchUpNote, buildHandoverContext } from '../src/main/routing/handover'
import { listThreadSessions, sendToThread, setThreadModel, startThread, waitForThreadIdle } from '../src/main/threads/manager'

class Fake implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  scripts: HarnessEvent[][] = []
  constructor(readonly id: HarnessAdapter['id']) {}
  async detect(): Promise<HarnessInfo> {
    return { id: this.id, label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected', detail: null, models: [] }
  }
  start(input: HarnessRunInput): HarnessRun {
    this.inputs.push(input)
    const script = this.scripts.shift() ?? [{ type: 'result', text: 'ok' }, { type: 'exit', code: 0 }]
    const q = new AsyncQueue<HarnessEvent>()
    void (async () => {
      for (const e of script) {
        await new Promise((r) => setTimeout(r, 2))
        q.push(e)
      }
      q.close()
    })()
    return { events: q, stop: async () => q.close() }
  }
}

const info = (id: HarnessInfo['id'], status: HarnessInfo['status'] = 'connected'): HarnessInfo => ({
  id,
  label: id,
  installed: status !== 'not_installed',
  binaryPath: null,
  version: null,
  loggedIn: status === 'not_logged_in' ? false : true,
  plan: null,
  status,
  detail: null,
  models: []
})

describe('Übergabe-Kontext (rein)', () => {
  it('nennt die Ergebnis-Dateien des Threads – relativ zum Arbeitsordner, ohne Doppelte, auch im Nachtrag', () => {
    const files = (paths: string[], extra: Record<string, unknown> = {}) => ({
      role: 'thread' as const,
      kind: 'result_files' as const,
      content: '',
      meta: { root: '/w/demo', files: paths.map((path) => ({ path, kind: 'image', size: 1, mtime: 1 })), ...extra }
    })
    const msgs = [files(['/w/demo/renders/a.png', '/w/demo/bericht.pdf']), files(['/w/demo/renders/a.png']), files(['/srv/x/out.png'], { root: '/srv/x', location: 'ssh:mini' })]
    const text = buildHandoverContext({ title: 'T', from: 'claude-code', to: 'codex', reason: 'r', goal: null, memoryTitles: [], checklist: [], messages: msgs, git: null })
    expect(text).toContain('### Ergebnis-Dateien dieses Threads')
    expect(text).toContain('- bericht.pdf\n- renders/a.png\n- out.png (auf mini)')
    expect(text.match(/renders\/a\.png/g)).toHaveLength(1)
    expect(buildCatchUpNote('codex', [files(['/w/demo/neu.png'])])).toContain('Neue Ergebnis-Dateien:\n- neu.png')
    // Ohne Ergebnis-Dateien kein leerer Abschnitt
    expect(buildHandoverContext({ title: 'T', from: 'claude-code', to: 'codex', reason: 'r', goal: null, memoryTitles: [], checklist: [], messages: [], git: null })).not.toContain('Ergebnis-Dateien')
  })

  it('enthält Zielbild, Memory, Checkliste, Auftrag, gekürzten Verlauf und git-Stand', () => {
    const long = 'x'.repeat(5000)
    const text = buildHandoverContext({
      title: 'Login',
      from: 'claude-code',
      to: 'codex',
      reason: 'du hast umgestellt',
      goal: '# Zielbild\n- [ ] Login geht',
      memoryTitles: ['Präferenzen'],
      checklist: [
        { text: 'Analysieren', state: 'done' },
        { text: 'Fixen', state: 'doing' }
      ],
      messages: [
        { role: 'user', kind: 'text', content: 'Repariere den Login', meta: {} },
        { role: 'thread', kind: 'text', content: long, meta: { harness: 'claude-code' } },
        { role: 'thread', kind: 'tool_use', content: 'Ändert auth.ts', meta: {} },
        ...Array.from({ length: 20 }, (_, i) => ({ role: 'user' as const, kind: 'text' as const, content: `Nachricht ${i}`, meta: {} }))
      ],
      git: { status: ' M src/auth.ts\n', diffStat: ' src/auth.ts | 4 ++--\n' }
    })
    expect(text).toContain('Übergabe von Claude Code an Codex')
    expect(text).toContain('- [ ] Login geht')
    expect(text).toContain('Präferenzen')
    expect(text).toContain('- [x] Analysieren')
    expect(text).toContain('- [~] Fixen')
    expect(text).toContain('Ursprünglicher Auftrag\nRepariere den Login')
    expect(text).toContain('Nachricht 19')
    expect(text).not.toContain('Nachricht 3\n')
    expect(text).toContain('ältere ausgelassen')
    expect(text).toContain('geändert: auth.ts')
    expect(text).toContain('M src/auth.ts')
    expect(text).not.toContain('x'.repeat(1000)) // lange Nachrichten gekürzt
    // deterministisch
    expect(buildCatchUpNote('codex', [{ role: 'thread', kind: 'text', content: 'fertig', meta: { harness: 'codex' } }])).toContain('Agent (Codex): fertig')
  })
})

describe('Ausweich (rein)', () => {
  it('nimmt die nächste verfügbare Harness laut Reihenfolge, nie die aktuelle oder schon versuchte', () => {
    const av = { codex: { available: false, reason: 'limit' as const }, gemini: { available: false, reason: 'not_logged_in' as const } }
    expect(pickFallbackHarness('claude-code', ['codex', 'gemini', 'opencode'], av)).toBe('opencode')
    expect(pickFallbackHarness('claude-code', ['codex'], {})).toBe('codex')
    expect(pickFallbackHarness('claude-code', [], { codex: { available: false } })).toBe('gemini')
    expect(pickFallbackHarness('claude-code', ['codex'], {}, ['codex', 'gemini', 'opencode', 'grok'])).toBeNull()
    expect(fallbackStatusText('claude-code', 'codex', null)).toBe('Codex übernimmt, weil Claude Code-Limit erreicht ist.')
    expect(availabilityForLocation({}, 'ssh:vps').opencode?.available).toBe(false)
    expect(availabilityForLocation({}, 'local')).toEqual({})
  })
})

describe('ThreadManager mit Phase 2', () => {
  let claude: Fake
  let codex: Fake
  beforeEach(() => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-p2mgr-')), deviceName: 'test' })
    claude = new Fake('claude-code')
    codex = new Fake('codex')
    setAdapterForTests('claude-code', claude)
    setAdapterForTests('codex', codex)
    setHarnessInfoProvider(() => [info('claude-code'), info('codex'), info('gemini', 'not_installed'), info('opencode', 'not_installed'), info('grok', 'not_installed')])
    clearHarnessLimit()
  })
  afterEach(() => {
    setAdapterForTests('claude-code', null)
    setAdapterForTests('codex', null)
    setHarnessInfoProvider(null)
    clearHarnessLimit()
  })

  it('Wechsel mit Übergabe, Sitzung je Harness, Zurückwechseln setzt alte Sitzung fort', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-p2plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'cl-1' }, { type: 'text', text: 'Analyse fertig' }, { type: 'result', text: 'Analyse fertig' }, { type: 'exit', code: 0 }])
    const t = await startThread({ projectId: p.id, title: 'Login', prompt: 'Repariere den Login', startedBy: 'user' })
    await waitForThreadIdle(t.id)

    codex.scripts.push([{ type: 'session', sessionId: 'cx-1' }, { type: 'text', text: 'Fix gebaut' }, { type: 'result', text: 'Fix gebaut' }, { type: 'exit', code: 0 }])
    await sendToThread(t.id, 'Bau den Fix', { harness: 'codex' })
    await waitForThreadIdle(t.id)
    expect(codex.inputs[0].resumeSessionId).toBeNull()
    expect(codex.inputs[0].systemContext).toContain('Übergabe von Claude Code an Codex')
    expect(codex.inputs[0].systemContext).toContain('Repariere den Login')
    expect(codex.inputs[0].prompt).toBe('Bau den Fix')
    expect(listThreadSessions(t.id).map((s) => [s.harness, s.sessionId]).sort()).toEqual([
      ['claude-code', 'cl-1'],
      ['codex', 'cx-1']
    ])

    await sendToThread(t.id, 'Prüf das bitte', { harness: 'claude-code' })
    await waitForThreadIdle(t.id)
    const back = claude.inputs.at(-1)!
    expect(back.resumeSessionId).toBe('cl-1')
    expect(back.prompt).toContain('Fix gebaut') // Kurzfassung des Zwischenstands
    expect(back.prompt.endsWith('Prüf das bitte')).toBe(true)
    expect(repo.getThread(t.id)).toMatchObject({ harness: 'claude-code', sessionId: 'cl-1' })
  })

  it('Limit → Ausweich-Harness übernimmt automatisch, Harness im Limit gilt als nicht verfügbar', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-p2plain-')) })
    const resetsAt = new Date(Date.now() + 3 * 3600_000).toISOString()
    claude.scripts.push([
      { type: 'session', sessionId: 'cl-1' },
      { type: 'limit', message: 'Nutzungslimit erreicht', resetsAt },
      { type: 'limit', message: 'You have hit your limit' }, // dieselbe Grenze ein zweites Mal (Fehlerergebnis)
      { type: 'result', text: 'limit', isError: true },
      { type: 'exit', code: 1 }
    ])
    codex.scripts.push([{ type: 'session', sessionId: 'cx-9' }, { type: 'text', text: 'weiter gemacht' }, { type: 'result', text: 'weiter gemacht' }, { type: 'exit', code: 0 }])
    const t = await startThread({ projectId: p.id, title: 'Daten', prompt: 'Werte die Daten aus', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    expect(codex.inputs).toHaveLength(1)
    expect(codex.inputs[0].prompt).toBe('Werte die Daten aus')
    expect(codex.inputs[0].systemContext).toContain('Übergabe von Claude Code an Codex')
    expect(repo.getThread(t.id)).toMatchObject({ harness: 'codex', status: 'review' })
    const status = repo.listMessages(p.id, t.id).find((m) => m.kind === 'status' && m.meta.fallback === true)
    expect(status?.content).toMatch(/^Codex übernimmt, weil Claude Code-Limit bis .+ erreicht ist\.$/)
    expect(harnessLimitedUntil('claude-code')).toBe(Date.parse(resetsAt))
    expect(repo.latestRoutingDecision(t.id)).toMatchObject({ harness: 'codex', fallbackUsed: true })
    expect(repo.listMessages(p.id, t.id).filter((m) => m.kind === 'error' && m.meta.limit === true)).toHaveLength(1)

    // Ausdrücklich Claude gewählt, obwohl im Limit: wird versucht; Erfolg hebt das Limit auf – auch nach Neustart
    claude.scripts.push([{ type: 'session', sessionId: 'cl-2' }, { type: 'text', text: 'geht wieder' }, { type: 'result', text: 'geht wieder' }, { type: 'exit', code: 0 }])
    const t2 = await startThread({ projectId: p.id, title: 'Wieder da', prompt: 'kurz', harness: 'claude-code', startedBy: 'user' })
    expect(t2.harness).toBe('claude-code')
    await waitForThreadIdle(t2.id)
    expect(repo.getThread(t2.id)!.status).toBe('review')
    expect(harnessLimitedUntil('claude-code')).toBeNull()
    restoreLimits()
    expect(harnessLimitedUntil('claude-code')).toBeNull()
  })

  it('Limit ohne verfügbaren Ausweich → fehlgeschlagen mit Hinweis', async () => {
    setHarnessInfoProvider(() => [info('claude-code'), info('codex', 'not_logged_in'), info('gemini', 'not_installed'), info('opencode', 'not_installed'), info('grok', 'not_installed')])
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-p2plain-')) })
    claude.scripts.push([{ type: 'limit', message: 'Limit' }, { type: 'exit', code: 1 }])
    const t = await startThread({ projectId: p.id, title: 'X', prompt: 'mach', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    expect(codex.inputs).toHaveLength(0)
    expect(repo.getThread(t.id)?.status).toBe('failed')
    expect(repo.listMessages(p.id, t.id).some((m) => m.content.startsWith('Kein Ausweich verfügbar'))).toBe(true)
  })

  it('Modell und Aufwand: gespeichert, beim nächsten Lauf genutzt; vorgemerkt für Wechsel', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-p2plain-')) })
    const t = await startThread({ projectId: p.id, title: 'M', prompt: 'a', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    setThreadModel(t.id, 'haiku', 'low')
    expect(() => setThreadModel(t.id, null, 'extrem')).toThrow()
    await sendToThread(t.id, 'b')
    await waitForThreadIdle(t.id)
    expect(claude.inputs.at(-1)).toMatchObject({ model: 'haiku', effort: 'low' })
    setThreadModel(t.id, 'gpt-5', 'high', 'codex')
    expect(repo.getThread(t.id)?.model).toBe('haiku') // erst beim Wechsel
    await sendToThread(t.id, 'c', { harness: 'codex' })
    await waitForThreadIdle(t.id)
    expect(codex.inputs.at(-1)).toMatchObject({ model: 'gpt-5', effort: 'high' })
  })
})

describe('Connectors (extraMcp) je Adapter', () => {
  const extra: McpServerSpec[] = [
    { name: 'github', transport: 'http', url: 'https://mcp.example/gh', headers: { Authorization: 'Bearer GEHEIM1' } },
    { name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'files-mcp'], env: { FILES_TOKEN: 'GEHEIM2' } }
  ]
  const base: HarnessRunInput = { threadId: 't', projectId: 'p', location: { kind: 'local', cwd: '/w' }, prompt: 'x', systemContext: '', mcp: { url: 'http://127.0.0.1:1/mcp', token: 'tok' }, extraMcp: extra }

  it('Claude Code: Einträge in der Konfigurationsdatei, nicht in den Argumenten', () => {
    const cfg = JSON.parse(claudeMcpConfig(base))
    expect(cfg.mcpServers.github).toEqual({ type: 'http', url: 'https://mcp.example/gh', headers: { Authorization: 'Bearer GEHEIM1' } })
    expect(cfg.mcpServers.files).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'files-mcp'], env: { FILES_TOKEN: 'GEHEIM2' } })
    expect(cfg.mcpServers.leitstand.url).toBe(base.mcp.url)
    const args = buildClaudeArgs({ ...base, mcp: { url: '', token: '' } }, [], '/tmp/c.json')
    expect(args).toContain('--mcp-config') // auch ohne Leitstand-MCP
    expect(args.join(' ')).not.toContain('GEHEIM')
  })

  it('Codex: -c mcp_servers.*, Geheimnisse nur in der Umgebung', () => {
    const { args, env } = codexExtraMcp(extra)
    expect(args).toContain('mcp_servers.github.url="https://mcp.example/gh"')
    expect(args).toContain('mcp_servers.github.env_http_headers={"Authorization"="LEITSTAND_MCP_SECRET_GITHUB_H0"}')
    expect(args).toContain('mcp_servers.files.command="npx"')
    expect(args).toContain('mcp_servers.files.args=["-y","files-mcp"]')
    expect(args).toContain('mcp_servers.files.env_vars=["FILES_TOKEN"]')
    expect(env).toEqual({ LEITSTAND_MCP_SECRET_GITHUB_H0: 'Bearer GEHEIM1', FILES_TOKEN: 'GEHEIM2' })
    expect(buildCodexArgs(base).join(' ')).not.toContain('GEHEIM')
  })

  it('Gemini und OpenCode', () => {
    const s = geminiSettings(base).mcpServers as Record<string, any>
    expect(s.github).toEqual({ httpUrl: 'https://mcp.example/gh', headers: { Authorization: 'Bearer GEHEIM1' } })
    expect(s.files).toEqual({ command: 'npx', args: ['-y', 'files-mcp'], env: { FILES_TOKEN: 'GEHEIM2' } })
    const g = buildGeminiArgs(base)
    // Server laufen über die Einstellungsdatei; keine Erlaubnisliste, damit die eigenen MCP-Server des Nutzers bleiben
    expect(g).not.toContain('--allowed-mcp-server-names')
    expect(Object.keys(geminiSettings(base).mcpServers as object).sort()).toEqual(['files', 'github', 'leitstand'])
    expect(g.join(' ')).not.toContain('GEHEIM')
    const oc = opencodeConfig(base) as Record<string, any>
    expect(oc.mcp.github).toEqual({ type: 'remote', url: 'https://mcp.example/gh', enabled: true, headers: { Authorization: 'Bearer GEHEIM1' } })
    expect(oc.mcp.files).toEqual({ type: 'local', command: ['npx', '-y', 'files-mcp'], enabled: true, environment: { FILES_TOKEN: 'GEHEIM2' } })
  })
})
