import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { BrowserActivityMeta } from '@shared/api/browser'
import type { UiEvent } from '@shared/types'
import { internal } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { setBrowserDriver, type BrowserDriver, type PageState, type WindowOptions } from '../src/main/browser/driver'
import { listGrants } from '../src/main/browser/grants-repo'
import { browserClick, browserClose, browserOpen, browserScreenshot, browserSnapshot, browserType, isOfflineRequestAllowed } from '../src/main/browser/service'
import type { ElementInfo } from '../src/main/browser/snapshot'
import { OVERLAY_MARKER } from '../src/main/browser/overlay'
import { clearLive, listLive } from '../src/main/browser/live'
import { BROWSER_OVERLAY_SETTING_KEY } from '@shared/browser-engine'
import { getMcpEndpoint, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'
import { answerDecision } from '../src/main/services/decisions'
import { savePermissions } from '../src/main/permissions/store'

// ---------- Ersatz-Treiber ----------
const elements: Record<string, ElementInfo> = {
  e1: { found: true, tag: 'a', role: 'link', name: 'Mehr' },
  e2: { found: true, tag: 'input', role: 'textbox', name: 'Suche', editable: true },
  e3: { found: true, tag: 'input', role: 'textbox', name: 'Passwort', editable: true, sensitive: true, inLoginForm: true },
  e4: { found: true, tag: 'button', role: 'button', name: 'Anmelden', submits: true, inLoginForm: true },
  e5: { found: true, tag: 'input', role: 'textbox', name: 'E-Mail', editable: true, inLoginForm: true }
}
const calls: string[] = []
/** Overlay-Befehle (Cursor, Statusleiste), getrennt von den eigentlichen Seitenaktionen. */
const overlayCalls: string[] = []
/** Simuliert eine Seite, die den Fokus beim Fokussieren auf ein anderes Feld umlenkt. */
let stealFocus = false
const windows = new Map<string, { opts: WindowOptions; page: PageState }>()
const fake: BrowserDriver = {
  async open(opts, url) {
    const w = windows.get(opts.key) ?? { opts, page: { url: '', title: '' } }
    w.opts = opts
    w.page = { url, title: `Titel ${new URL(url).hostname}` }
    windows.set(opts.key, w)
    calls.push(`open ${url}`)
    return w.page
  },
  has: (k) => windows.has(k),
  state: (k) => windows.get(k)?.page ?? null,
  async evaluate<T>(k: string, script: string): Promise<T> {
    const page = windows.get(k)!.page
    if (script.includes(OVERLAY_MARKER)) {
      overlayCalls.push(/"op":"(\w+)"/.exec(script)?.[1] ?? '?')
      return true as T
    }
    if (script.includes('moreElements: more'))
      return { url: page.url, title: page.title, text: 'Hallo', elements: [{ ref: 'e1', role: 'link', name: 'Mehr', tag: 'a' }], moreElements: 0 } as T
    const ref = /const ref = "(e\d+)"/.exec(script)?.[1] ?? ''
    const op = /const op = "(\w+)"/.exec(script)?.[1] ?? ''
    calls.push(`${op} ${ref}`)
    const el = elements[ref]
    if (el && (op === 'focus' || op === 'type')) return { ...el, focused: !stealFocus, inserted: false } as T
    return (el ?? { found: false }) as T
  },
  async insertText(_k, t) {
    calls.push(`insert ${t}`)
  },
  async pressEnter() {
    calls.push('enter')
  },
  async settle(k) {
    return windows.get(k)!.page
  },
  async goBack() {
    return null
  },
  async capture() {
    overlayCalls.push('capture')
    return { pngBase64: 'iVBORw0KGgo=', thumbnailDataUrl: 'data:image/jpeg;base64,AAAA', width: 800, height: 600 }
  },
  takeBlocked: () => null,
  focus: (k) => windows.has(k),
  close(k) {
    const w = windows.get(k)
    windows.delete(k)
    w?.opts.onClosed()
  }
}

// ---------- Entscheidungen automatisch beantworten ----------
let nextAnswers: string[] = []
const questions: string[] = []

let projectId: string
let threadId: string
let srv: RunningMcpServer

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-browser-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'Recherche', harness: 'claude-code', status: 'running' }).id
  setBrowserDriver(fake)
  internal.on('ui', (e: UiEvent) => {
    if (e.type !== 'decision.updated') return
    const d = getRepo().getDecision(e.decisionId)
    if (!d || d.status !== 'open') return
    questions.push(d.question)
    const a = nextAnswers.shift()
    if (a) setTimeout(() => answerDecision(d.id, a), 0)
  })
  srv = await startMcpServer()
  setMcpEndpointResolver(srv.endpoint)
})
afterAll(async () => {
  await srv.close()
  setBrowserDriver(null)
})
beforeEach(() => {
  calls.length = 0
  overlayCalls.length = 0
  questions.length = 0
  nextAnswers = []
})

const scope = () => ({ projectId, threadId })
const activities = () => getRepo().listMessages(projectId, threadId).filter((m) => m.kind === 'activity')

describe('Browser-Dienst', () => {
  it('fragt vor der ersten Website, "immer" wird je Projekt gespeichert', async () => {
    nextAnswers = ['o2']
    const out = await browserOpen(scope(), 'example.com')
    expect(out).toContain('https://example.com/')
    expect(questions[0]).toBe('Thread „Recherche“ will example.com öffnen (https://example.com/).')
    expect(listGrants(projectId).map((g) => g.site)).toEqual(['example.com'])
    // zweites Mal: keine Karte
    await browserOpen(scope(), 'https://www.example.com/seite')
    expect(questions).toHaveLength(1)
    // Navigationswächter des Fensters kennt die Erlaubnis
    const w = windows.get(threadId)!
    expect(w.opts.isUrlAllowed('https://example.com/x')).toBe(true)
    expect(w.opts.isUrlAllowed('https://evil.test/')).toBe(false)
    expect(w.opts.isUrlAllowed('javascript:alert(1)')).toBe(false)
  })

  it('"ablehnen" lädt nichts und fragt in diesem Fenster nicht erneut', async () => {
    nextAnswers = ['o3']
    await expect(browserOpen(scope(), 'https://nein.de')).rejects.toThrow(/abgelehnt/)
    await expect(browserOpen(scope(), 'https://nein.de/anders')).rejects.toThrow(/abgelehnt/)
    expect(questions).toHaveLength(1)
    expect(calls.filter((c) => c.startsWith('open'))).toHaveLength(0)
  })

  it('"einmal" verfällt mit dem Fenster', async () => {
    nextAnswers = ['o1']
    await browserOpen(scope(), 'https://einmal.de')
    expect(listGrants(projectId).map((g) => g.site)).not.toContain('einmal.de')
    browserClose(scope())
    nextAnswers = ['o1']
    await browserOpen(scope(), 'https://einmal.de')
    expect(questions).toHaveLength(2)
  })

  it('Seitenauszug, Klick, Tippen', async () => {
    await browserOpen(scope(), 'https://example.com')
    expect(await browserSnapshot(scope())).toContain('[e1] link „Mehr“')
    expect(await browserClick(scope(), 'e1')).toContain('Geklickt: „Mehr“')
    expect(calls).toContain('click e1')
    await browserType(scope(), 'e2', 'Leitstand')
    expect(calls.slice(-2)).toEqual(['focus e2', 'insert Leitstand'])
    expect(questions).toHaveLength(0)
    await expect(browserClick(scope(), 'e99')).rejects.toThrow(/browser_snapshot/)
    await expect(browserClick(scope(), 'bla')).rejects.toThrow(/keine gültige ref/)
  })

  it('tippt nie in Passwortfelder, auch nicht nach Karte', async () => {
    await expect(browserType(scope(), 'e3', 'geheim')).rejects.toThrow(/Passwort- oder Zahlungsfeld/)
    expect(calls).not.toContain('insert geheim')
    expect(questions).toHaveLength(0)
  })

  it('Formular absenden und Anmeldeformular nur nach Extra-Karte', async () => {
    nextAnswers = ['o2']
    await expect(browserClick(scope(), 'e4')).rejects.toThrow(/abgelehnt/)
    expect(calls).not.toContain('click e4')
    expect(questions[0]).toContain('ein Anmeldeformular absenden')
    nextAnswers = ['o1']
    await browserClick(scope(), 'e4')
    expect(calls).toContain('click e4')
    nextAnswers = ['o1']
    await browserType(scope(), 'e5', 'a@b.de', { submit: true })
    expect(questions[2]).toContain('ein Anmeldeformular ausfüllen und absenden')
    expect(questions[2]).not.toContain('a@b.de')
    expect(calls.slice(-2)).toEqual(['insert a@b.de', 'enter'])
  })

  it('Aktivitätskarten werden zusammengefasst, Screenshot hat Vorschaubild', async () => {
    getRepo().addMessage({ projectId, threadId, role: 'thread', kind: 'text', content: 'Zwischentext' })
    const before = activities().length
    await browserSnapshot(scope())
    await browserScreenshot(scope())
    const after = activities()
    expect(after.length).toBe(before + 1)
    const meta = after[after.length - 1].meta as unknown as BrowserActivityMeta
    expect(meta.activity).toBe('browser')
    expect(meta.steps.map((s) => s.action)).toEqual(['snapshot', 'screenshot'])
    expect(meta.thumbnail).toBe('data:image/jpeg;base64,AAAA')
    expect(meta.windowKey).toBe(threadId)
  })

  it('Live-Sitzung für die Chrome-Erweiterung: Schritte, Vorschaubild, Ende mit dem Fenster', async () => {
    clearLive()
    nextAnswers = ['o2']
    await browserOpen(scope(), 'https://example.com')
    await browserClick(scope(), 'e1')
    await browserScreenshot(scope())
    const s = listLive().find((x) => x.key === threadId)!
    expect(s).toMatchObject({ threadId, threadTitle: 'Recherche', projectName: 'Demo', harness: 'Claude Code', running: true })
    expect(s.steps.map((x) => x.action)).toEqual(['open', 'click', 'screenshot'])
    expect(s.thumbnails).toEqual(['data:image/jpeg;base64,AAAA'])
    browserClose(scope())
    expect(listLive().find((x) => x.key === threadId)).toBeUndefined()
  })

  it('Overlay: Cursor vor dem Klick, Bildschirmfoto für den Agenten ohne Overlay', async () => {
    await browserOpen(scope(), 'https://example.com')
    expect(overlayCalls).toEqual(['status'])
    overlayCalls.length = 0
    calls.length = 0
    await browserClick(scope(), 'e1')
    // erst zeigen und pulsieren, dann klicken, danach Status (neue Seite)
    expect(overlayCalls).toEqual(['point', 'pulse', 'status'])
    overlayCalls.length = 0
    await browserScreenshot(scope())
    expect(overlayCalls).toEqual(['status', 'hide', 'capture', 'show'])
  })

  it('Overlay aus: keine Overlay-Skripte', async () => {
    getRepo().setSetting(BROWSER_OVERLAY_SETTING_KEY, false)
    try {
      await browserOpen(scope(), 'https://example.com')
      await browserSnapshot(scope())
      await browserClick(scope(), 'e1')
      await browserScreenshot(scope())
      expect(overlayCalls).toEqual(['capture'])
    } finally {
      getRepo().setSetting(BROWSER_OVERLAY_SETTING_KEY, true)
    }
  })

  it('tippt nicht, wenn die Seite den Fokus umlenkt', async () => {
    await browserOpen(scope(), 'https://example.com')
    stealFocus = true
    try {
      await expect(browserType(scope(), 'e2', 'abgelenkt')).rejects.toThrow(/Fokus liegt nicht/)
    } finally {
      stealFocus = false
    }
    expect(calls).not.toContain('insert abgelenkt')
  })

  it('„Netzwerk: ablehnen“ sperrt Websites (auch erlaubte), lokale Adressen bleiben', async () => {
    savePermissions(projectId, { network: 'deny' })
    try {
      await expect(browserOpen(scope(), 'https://example.com')).rejects.toThrow(/Netzwerkzugriffe sind in diesem Projekt abgelehnt/)
      await expect(browserOpen(scope(), 'https://neu.de')).rejects.toThrow(/Netzwerk „ablehnen“/)
      expect(questions).toHaveLength(0) // keine Karte
      // offenes Fenster einer erlaubten Website: Werkzeuge und Seitenwechsel gesperrt
      await expect(browserSnapshot(scope())).rejects.toThrow(/abgelehnt/)
      expect(windows.get(threadId)!.opts.isUrlAllowed('https://example.com/x')).toBe(false)
      nextAnswers = ['o1', 'o1', 'o1']
      await browserOpen(scope(), 'http://localhost:5173/')
      await browserOpen(scope(), 'http://127.0.0.1:8080/')
      await browserOpen(scope(), 'http://[::1]:3000/')
      expect(calls.filter((c) => c.startsWith('open'))).toEqual(['open http://localhost:5173/', 'open http://127.0.0.1:8080/', 'open http://[::1]:3000/'])
    } finally {
      savePermissions(projectId, { network: 'ask' })
    }
  })

  it('„Netzwerk: ablehnen“ sperrt auch Unterressourcen lokaler Seiten nach draußen; sonst bleiben sie frei', async () => {
    nextAnswers = ['o1']
    await browserOpen(scope(), 'http://localhost:5173/')
    const req = (u: string) => windows.get(threadId)!.opts.isRequestAllowed!(u)
    // „fragen“: Unterressourcen wie bisher frei (geprüft wird nur der Seitenwechsel)
    expect(req('https://example.org/bild.png')).toBe(true)
    expect(windows.get(threadId)!.opts.isNetworkDenied!()).toBe(false)
    savePermissions(projectId, { network: 'deny' })
    try {
      expect(windows.get(threadId)!.opts.isNetworkDenied!()).toBe(true)
      // wirkt sofort für das offene Fenster
      for (const u of ['https://example.org/bild.png', 'https://example.org/', 'wss://example.org/ws', 'http://192.168.1.5/', 'ftp://example.org/x', 'file:///etc/hosts', 'kaputt'])
        expect(req(u), u).toBe(false)
      for (const u of ['http://localhost:5173/app.js', 'ws://localhost:5173/hmr', 'http://127.0.0.1:8080/api', 'http://[::1]:3000/', 'http://app.localhost/', 'data:image/png;base64,AA', 'blob:http://localhost:5173/abc', 'devtools://devtools/x', 'about:blank'])
        expect(req(u), u).toBe(true)
    } finally {
      savePermissions(projectId, { network: 'ask' })
    }
    expect(req('https://example.org/bild.png')).toBe(true)
    expect(isOfflineRequestAllowed('https://localhost.example.org/')).toBe(false)
    expect(isOfflineRequestAllowed('http://127.0.0.1.nip.io/')).toBe(false)
  })

  it('ohne Fenster: verständlicher Fehler', async () => {
    browserClose(scope())
    await expect(browserSnapshot(scope())).rejects.toThrow(/Zuerst browser_open/)
  })
})

describe('MCP-Werkzeuge', () => {
  it('sind registriert; Screenshot liefert ein Bild; app_control_status fragt nicht nach', async () => {
    const ep = getMcpEndpoint({ projectId, threadId })
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(ep.url), { requestInit: { headers: { Authorization: `Bearer ${ep.token}` } } }))
    const names = (await client.listTools()).tools.map((t) => t.name)
    for (const n of ['browser_open', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_screenshot', 'browser_back', 'browser_close', 'app_control_status'])
      expect(names).toContain(n)
    await client.callTool({ name: 'browser_open', arguments: { url: 'https://example.com' } })
    const shot = (await client.callTool({ name: 'browser_screenshot', arguments: {} })) as { content: Array<{ type: string; mimeType?: string }> }
    expect(shot.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' })
    const st = (await client.callTool({ name: 'app_control_status', arguments: {} })) as { content: Array<{ text: string }> }
    expect(st.content[0].text).toMatch(/App-Steuerung/)
    expect(questions).toHaveLength(0)
    const bad = (await client.callTool({ name: 'browser_type', arguments: { ref: 'e3', text: 'x' } })) as { isError?: boolean }
    expect(bad.isError).toBe(true)
    await client.close()
  })
})
