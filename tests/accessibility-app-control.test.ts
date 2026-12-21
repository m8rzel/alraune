// App-Steuerung per Bedienungshilfen: Berechtigung nur prüfen, Rechte-Karte je App, Aktionen über einen gemockten Helfer,
// Aktivitätskarten im Thread und die MCP-Werkzeuge über den echten Leitstand-MCP-Server.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { AppControlActivityMeta } from '@shared/api/browser'
import type { UiEvent } from '@shared/types'
import { mergeAppActivity } from '../src/main/accessibility/activity'
import {
  appControlStatus,
  axPress,
  axTree,
  axType,
  BLOCKED_MESSAGE,
  blockReason,
  descendantPids,
  describeAppControl,
  ensureAppControlAllowed,
  focusApp,
  formatTree,
  listAppGrants,
  listApps,
  matchApp,
  revokeAppGrant,
  setSelfInfoProviderForTests,
  setTrustCheck
} from '../src/main/accessibility/app-control'
import { setAxBackend, type AxRequest, type AxResponse } from '../src/main/accessibility/ax-backend'
import { internal } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { getMcpEndpoint, MCP_TOOL_NAMES, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'
import { answerDecision } from '../src/main/services/decisions'

let projectId: string
let threadId: string
let answers: string[] = []
const questions: string[] = []
const calls: AxRequest[] = []

const APPS = [
  { name: 'Notizen', bundleId: 'com.apple.Notes', pid: 501, active: false, hidden: false },
  { name: 'Finder', bundleId: 'com.apple.finder', pid: 400, active: true, hidden: false }
]
/** Gesperrte Apps in der Liste: Terminal, Leitstand selbst (eigene PID, Dev-Bundle-ID), ein Kindprozess von Leitstand. */
const SELF_PID = 7000
const BLOCKED_APPS = [
  { name: 'Terminal', bundleId: 'com.apple.Terminal', pid: 600, active: false, hidden: false },
  { name: 'Electron', bundleId: 'com.example.leitstand-dev', pid: SELF_PID, active: false, hidden: false },
  { name: 'Spielwiese', bundleId: 'com.example.spielwiese', pid: 7100, active: false, hidden: false }
]
const TREE = {
  app: 'Notizen',
  count: 4,
  truncated: false,
  roots: [
    {
      path: '0',
      role: 'AXWindow',
      title: 'Notizen',
      children: [
        { path: '0/0', role: 'AXButton', title: 'Neue Notiz', children: [] },
        { path: '0/1', role: 'AXTextField', value: 'Einkauf', focused: true, children: [] },
        { path: '0/2', role: 'AXTextField', subrole: 'AXSecureTextField', secure: true, children: [] }
      ]
    }
  ]
}

/** Gemockter Swift-Helfer. */
let backend: (req: AxRequest) => AxResponse = (req) => {
  switch (req.op) {
    case 'list':
      return { apps: [...APPS, ...BLOCKED_APPS] }
    case 'focus':
      return { ok: true }
    case 'tree':
      return TREE
    case 'press':
      return req.path === '0/0' ? { ok: true, role: 'AXButton', title: 'Neue Notiz' } : { error: 'no_element', message: `Element ${req.path} nicht gefunden – Bedienbaum neu lesen` }
    case 'type':
      return req.path === '0/2' ? { error: 'secure_field', message: 'In Passwortfelder wird nie getippt' } : { ok: true, role: 'AXTextField', how: 'value' }
    default:
      return { error: 'bad_request', message: 'unbekannt' }
  }
}

const activities = () =>
  getRepo()
    .listMessages(projectId, threadId)
    .filter((m) => m.kind === 'activity' && m.meta.activity === 'app')
    .map((m) => m.meta as unknown as AppControlActivityMeta)

beforeAll(() => {
  setSelfInfoProviderForTests(() => ({ pids: descendantPids(SELF_PID, `${SELF_PID} 1\n7100 ${SELF_PID}\n7200 7100\n501 1`), bundleIds: [] }))
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-ax-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'Mail sortieren', harness: 'claude-code', status: 'running' }).id
  setAxBackend(async (req) => {
    calls.push(req)
    return backend(req)
  })
  internal.on('ui', (e: UiEvent) => {
    if (e.type !== 'decision.updated') return
    const d = getRepo().getDecision(e.decisionId)
    if (!d || d.status !== 'open') return
    questions.push(d.question)
    const a = answers.shift()
    if (a) setTimeout(() => answerDecision(d.id, a), 0)
  })
})
afterAll(() => {
  setTrustCheck(null)
  setAxBackend(null)
  setSelfInfoProviderForTests(null)
})
beforeEach(() => {
  calls.length = 0
})

describe('App-Steuerung: Status', () => {
  it('beschreibt, was fehlt', () => {
    expect(describeAppControl({ platform: 'linux', trusted: null })).toMatchObject({ supported: false, trusted: false, actionsBuilt: true })
    const no = describeAppControl({ platform: 'darwin', trusted: false })
    expect(no.trusted).toBe(false)
    expect(no.missing[0]).toMatch(/Bedienungshilfen → Alraune einschalten/)
    expect(describeAppControl({ platform: 'darwin', trusted: true })).toEqual({ supported: true, trusted: true, missing: [], actionsBuilt: true })
  })

  it('prüft nur – die Prüffunktion bekommt kein "fragen"', () => {
    let n = 0
    setTrustCheck(() => {
      n++
      return false
    }, 'darwin')
    expect(appControlStatus().trusted).toBe(false)
    expect(n).toBe(1)
  })
})

describe('App-Steuerung ohne Berechtigung', () => {
  it('lehnt alle Aktionen klar ab, ohne Rechte-Karte und ohne den Helfer zu starten; Statuskarte nur einmal', async () => {
    setTrustCheck(() => false, 'darwin')
    const s = { projectId, threadId }
    await expect(listApps(s)).rejects.toThrow(/Berechtigung fehlt/)
    await expect(axTree(s, 'Notizen')).rejects.toThrow(/Do not retry/)
    await expect(axPress(s, 'Notizen', '0/0')).rejects.toThrow(/Berechtigung fehlt/)
    await expect(axType(s, 'Notizen', 'x')).rejects.toThrow(/Berechtigung fehlt/)
    await expect(focusApp(s, 'Notizen')).rejects.toThrow(/Berechtigung fehlt/)
    expect(calls).toHaveLength(0)
    expect(questions).toHaveLength(0)
    const cards = activities()
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ action: 'status', trusted: false })
  })
})

describe('App-Steuerung mit Berechtigung (gemockter Helfer)', () => {
  it('listet Apps und findet sie über Name, Bundle-ID, Anfang oder PID', async () => {
    setTrustCheck(() => true, 'darwin')
    const apps = await listApps({ projectId, threadId })
    expect(apps.filter((a) => !a.blocked).map((a) => a.name)).toEqual(['Notizen', 'Finder'])
    expect(apps.filter((a) => a.blocked).map((a) => a.name)).toEqual(['Terminal', 'Electron', 'Spielwiese'])
    expect(matchApp(apps, 'com.apple.notes')?.pid).toBe(501)
    expect(matchApp(apps, 'noti')?.pid).toBe(501)
    expect(matchApp(apps, '400')?.name).toBe('Finder')
    expect(matchApp(apps, 'Mail')).toBeNull()
  })

  it('Rechte-Karte je App: ablehnen, dann für den Thread erlauben (keine zweite Karte)', async () => {
    const s = { projectId, threadId }
    answers = ['o4']
    await expect(axPress(s, 'Notizen', '0/0')).rejects.toThrow(/Denied by the user/)
    expect(questions.at(-1)).toBe('Thread „Mail sortieren“ will die App „Notizen“ steuern: Element 0/0 drücken')
    expect(calls.some((c) => c.op === 'press')).toBe(false)

    answers = ['o2']
    const tree = await axTree(s, 'Notizen')
    expect(tree).toContain('[0/0] AXButton “Neue Notiz”')
    expect(tree).toContain('[0/1] AXTextField = "Einkauf" (focused)')
    expect(tree).toContain('[0/2] AXTextField/AXSecureTextField (password field)')
    const n = questions.length
    expect(await axPress(s, 'Notizen', '0/0')).toMatch(/Pressed: \[0\/0\] AXButton “Neue Notiz”/)
    expect(await axType(s, 'notizen', 'Milch', { path: '0/1', submit: true })).toMatch(/Typed into Notizen .*pressed Enter/)
    expect(questions.length).toBe(n) // für diesen Thread gemerkt
    expect(calls.find((c) => c.op === 'type')).toMatchObject({ pid: 501, path: '0/1', text: 'Milch', submit: true })
  })

  it('Fehler des Helfers kommen als klare Meldung an', async () => {
    const s = { projectId, threadId }
    await expect(axType(s, 'Notizen', 'geheim', { path: '0/2' })).rejects.toThrow('In Passwortfelder wird nie getippt')
    await expect(axPress(s, 'Notizen', '0/9')).rejects.toThrow(/nicht gefunden/)
    await expect(axPress(s, 'Notizen', '../etc')).rejects.toThrow(/Invalid path/)
    await expect(axTree(s, 'Mail')).rejects.toThrow(/“Mail” is not running.*Notizen, Finder/)
  })

  it('Helfer sagt "nicht vertraut" → Ablehnung wie ohne Berechtigung', async () => {
    const old = backend
    backend = (req) => (req.op === 'list' ? { apps: APPS } : { error: 'not_trusted', message: 'Bedienungshilfen-Berechtigung fehlt' })
    try {
      await expect(axTree({ projectId, threadId }, 'Notizen')).rejects.toThrow(/Berechtigung fehlt/)
    } finally {
      backend = old
    }
  })

  it('„Immer für dieses Projekt“ speichert eine dauerhafte Erlaubnis, Entziehen fragt wieder', async () => {
    const other = getRepo().createThread({ projectId, title: 'Zweiter', harness: 'codex', status: 'running' }).id
    const s = { projectId, threadId: other }
    answers = ['o3']
    expect(await focusApp(s, 'Finder')).toBe('Finder is now frontmost.')
    expect(listAppGrants(projectId)).toMatchObject([{ app: 'com.apple.finder', label: 'Finder', createdBy: `thread:${other}` }])
    const n = questions.length
    await focusApp({ projectId, threadId: null }, 'Finder') // auch ohne Thread: Projekt-Erlaubnis greift
    expect(questions.length).toBe(n)
    revokeAppGrant(projectId, 'com.apple.finder')
    answers = ['o1']
    await focusApp(s, 'Finder')
    expect(questions.length).toBe(n + 1)
    expect(listAppGrants(projectId)).toEqual([])
  })

  it('Aktivitätskarten: Schritte derselben App in einer Karte', () => {
    const cards = activities().filter((c) => c.action !== 'status')
    const notes = cards.find((c) => c.app === 'Notizen' && (c.steps?.length ?? 0) > 1)
    expect(notes?.steps?.map((x) => x.action)).toEqual(expect.arrayContaining(['tree', 'click', 'type']))
    expect(cards.some((c) => c.action === 'blocked')).toBe(true)
    // neue Karte bei anderer App
    const now = new Date()
    const last = { kind: 'activity' as const, meta: { activity: 'app', action: 'click', app: 'Notizen', steps: [{ action: 'click', at: now.toISOString() }] } }
    expect(mergeAppActivity(last, { action: 'tree', app: 'Finder' }, now).mode).toBe('new')
    expect(mergeAppActivity(last, { action: 'tree', app: 'Notizen' }, now).mode).toBe('append')
  })

  it('formatTree zeigt Hinweise für leere und gekürzte Bäume', () => {
    expect(formatTree('X', [], true)).toMatch(/no windows[\s\S]*truncated/)
  })
})

describe('Harte Sperren', () => {
  const self = { pids: descendantPids(10, '10 1\n11 10\n12 11\n20 1'), bundleIds: [] }
  it('descendantPids findet Kinder und Enkel', () => {
    expect([...self.pids].sort()).toEqual([10, 11, 12])
  })
  it('sperrt Leitstand selbst, Kindprozesse und die gelernte eigene Bundle-ID samt Helpern', () => {
    const own = { name: 'Leitstand', bundleId: 'com.example.dev', pid: 10 }
    expect(blockReason(own, self)).toBe('self')
    expect(blockReason({ name: 'Helfer', bundleId: null, pid: 12 }, self)).toBe('self')
    expect(blockReason({ name: 'X Helper (Renderer)', bundleId: 'com.example.dev.helper.renderer', pid: 99 }, self, [own])).toBe('self')
    expect(blockReason({ name: 'Leitstand', bundleId: 'io.spacelane.leitstand', pid: 98 }, self)).toBe('blocked')
    expect(blockReason({ name: 'Electron', bundleId: 'com.github.Electron', pid: 97 }, self)).toBe('blocked')
  })
  it('sperrt Terminals, Automatisierung, Systemeinstellungen, Passwort- und KI-Desktop-Apps', () => {
    const ids = [
      'com.apple.Terminal',
      'com.googlecode.iterm2',
      'dev.warp.Warp-Stable',
      'com.mitchellh.ghostty',
      'net.kovidgoyal.kitty',
      'org.alacritty',
      'com.github.wez.wezterm',
      'co.zeit.hyper',
      'com.apple.ScriptEditor2',
      'com.apple.Automator',
      'com.apple.systempreferences',
      'com.apple.keychainaccess',
      'com.apple.Passwords',
      'com.1password.1password',
      'com.agilebits.onepassword7',
      'com.bitwarden.desktop',
      'com.anthropic.claudefordesktop',
      'com.openai.chat'
    ]
    for (const id of ids) expect(blockReason({ name: 'x', bundleId: id, pid: 50 }, self), id).toBe('blocked')
    for (const n of ['iTerm2', 'Systemeinstellungen', 'Schlüsselbundverwaltung', 'NordPass', 'Passwörter', 'Claude', 'ChatGPT'])
      expect(blockReason({ name: n, bundleId: null, pid: 50 }, self), n).toBe('blocked')
    expect(blockReason({ name: 'Notizen', bundleId: 'com.apple.Notes', pid: 50 }, self)).toBeNull()
  })
  it('lehnt hart ab – ohne Rechte-Karte, auch mit Projekt-Erlaubnis, mit Meldung im Thread', async () => {
    setTrustCheck(() => true, 'darwin')
    const s = { projectId, threadId }
    getRepo().db.prepare("INSERT OR IGNORE INTO app_control_grants (project_id, app, label, created_at) VALUES (?, 'com.apple.terminal', 'Terminal', 'x')").run(projectId)
    const n = questions.length
    calls.length = 0
    await expect(axType(s, 'Terminal', 'rm -rf ~', { submit: true })).rejects.toThrow(BLOCKED_MESSAGE)
    await expect(axTree(s, 'Electron')).rejects.toThrow(/Alraune itself/)
    await expect(focusApp(s, String(SELF_PID))).rejects.toThrow(BLOCKED_MESSAGE)
    await expect(axPress(s, 'Spielwiese', '0/0')).rejects.toThrow(/Alraune itself/) // Kindprozess
    await expect(ensureAppControlAllowed(s, 'Claude', 'lesen')).rejects.toThrow(BLOCKED_MESSAGE)
    expect(questions.length).toBe(n)
    expect(calls.map((c) => c.op)).toEqual(['list', 'list', 'list', 'list'])
    const last = activities().at(-1)
    expect(last).toMatchObject({ action: 'blocked' })
    expect(last?.steps?.at(-1)?.detail).toBe('Diese App steuert Alraune grundsätzlich nicht.')
  })
})

describe('MCP-Werkzeuge der App-Steuerung', () => {
  let srv: RunningMcpServer
  beforeAll(async () => {
    srv = await startMcpServer()
    setMcpEndpointResolver(srv.endpoint)
  })
  afterAll(async () => {
    await srv.close()
  })

  it('sind registriert und laufen über den Server', async () => {
    const ep = getMcpEndpoint({ projectId, threadId })
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(ep.url), { requestInit: { headers: { Authorization: `Bearer ${ep.token}` } } }))
    const names = (await client.listTools()).tools.map((t) => t.name)
    for (const n of [MCP_TOOL_NAMES.appList, MCP_TOOL_NAMES.appFocus, MCP_TOOL_NAMES.appUiTree, MCP_TOOL_NAMES.appClick, MCP_TOOL_NAMES.appType]) expect(names).toContain(n)
    const text = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0].text

    setTrustCheck(() => true, 'darwin')
    const list = await client.callTool({ name: MCP_TOOL_NAMES.appList, arguments: {} })
    expect(text(list)).toContain('Notizen · com.apple.Notes · 501')
    const tree = await client.callTool({ name: MCP_TOOL_NAMES.appUiTree, arguments: { app: 'Notizen' } })
    expect(text(tree)).toContain('[0/0] AXButton “Neue Notiz”')

    setTrustCheck(() => false, 'darwin')
    const denied = await client.callTool({ name: MCP_TOOL_NAMES.appClick, arguments: { app: 'Notizen', path: '0/0' } })
    expect(denied.isError).toBe(true)
    expect(text(denied)).toMatch(/Berechtigung fehlt/)
    await client.close()
  })
})
