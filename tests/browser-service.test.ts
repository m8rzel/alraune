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
import { answerDecision, cancelOpenThreadDecisions } from '../src/main/services/decisions'
import { getGlobalPermissions, getPermissions, saveGlobalPermissions, savePermissions, setProjectLevel } from '../src/main/permissions/store'
import { recheckOpenPermissionCards } from '../src/main/mcp/tools'
import { permissionOutcome } from '@shared/permission-card'

// ---------- Stub drivers ----------
const elements: Record<string, ElementInfo> = {
  e1: { found: true, tag: 'a', role: 'link', name: 'Mehr' },
  e2: { found: true, tag: 'input', role: 'textbox', name: 'Suche', editable: true },
  e3: { found: true, tag: 'input', role: 'textbox', name: 'Passwort', editable: true, sensitive: true, inLoginForm: true },
  e4: { found: true, tag: 'button', role: 'button', name: 'Anmelden', submits: true, inLoginForm: true },
  e5: { found: true, tag: 'input', role: 'textbox', name: 'E-Mail', editable: true, inLoginForm: true }
}
const calls: string[] = []
/** Overlay commands (cursor, status bar), separate from the actual page actions. */
const overlayCalls: string[] = []
/** Simulates a page that redirects focus to another field when focusing. */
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

// ---------- Answer decisions automatically ----------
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

describe('Browser service', () => {
  it('asks before the first website, "always" is stored per project', async () => {
    nextAnswers = ['o2']
    const out = await browserOpen(scope(), 'example.com')
    expect(out).toContain('https://example.com/')
    expect(questions[0]).toBe('Thread „Recherche“ will example.com öffnen (https://example.com/).')
    expect(listGrants(projectId).map((g) => g.site)).toEqual(['example.com'])
    // second time: no card
    await browserOpen(scope(), 'https://www.example.com/seite')
    expect(questions).toHaveLength(1)
    // the window navigation guard knows the permission
    const w = windows.get(threadId)!
    expect(w.opts.isUrlAllowed('https://example.com/x')).toBe(true)
    expect(w.opts.isUrlAllowed('https://evil.test/')).toBe(false)
    expect(w.opts.isUrlAllowed('javascript:alert(1)')).toBe(false)
  })

  it('"deny" loads nothing and does not ask again in this window', async () => {
    nextAnswers = ['o4']
    await expect(browserOpen(scope(), 'https://nein.de')).rejects.toThrow(/denied/)
    await expect(browserOpen(scope(), 'https://nein.de/anders')).rejects.toThrow(/denied/)
    expect(questions).toHaveLength(1)
    expect(calls.filter((c) => c.startsWith('open'))).toHaveLength(0)
  })

  it('"once" expires with the window', async () => {
    nextAnswers = ['o1']
    await browserOpen(scope(), 'https://einmal.de')
    expect(listGrants(projectId).map((g) => g.site)).not.toContain('einmal.de')
    browserClose(scope())
    nextAnswers = ['o1']
    await browserOpen(scope(), 'https://einmal.de')
    expect(questions).toHaveLength(2)
  })

  it('page extract, click, typing', async () => {
    await browserOpen(scope(), 'https://example.com')
    expect(await browserSnapshot(scope())).toContain('[e1] link "Mehr"')
    expect(await browserClick(scope(), 'e1')).toContain('Clicked: „Mehr“')
    expect(calls).toContain('click e1')
    await browserType(scope(), 'e2', 'Leitstand')
    expect(calls.slice(-2)).toEqual(['focus e2', 'insert Leitstand'])
    expect(questions).toHaveLength(0)
    await expect(browserClick(scope(), 'e99')).rejects.toThrow(/browser_snapshot/)
    await expect(browserClick(scope(), 'bla')).rejects.toThrow(/not a valid ref/)
  })

  it('never types into password fields, not even after a card', async () => {
    await expect(browserType(scope(), 'e3', 'geheim')).rejects.toThrow(/password or payment field/)
    expect(calls).not.toContain('insert geheim')
    expect(questions).toHaveLength(0)
  })

  it('submitting a form and a sign-in form only after an extra card', async () => {
    nextAnswers = ['o2']
    await expect(browserClick(scope(), 'e4')).rejects.toThrow(/Denied by the user/)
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

  it('activity cards are summarized, screenshot has a preview image', async () => {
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

  it('live session for the Chrome extension: steps, preview image, end with the window', async () => {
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

  it('overlay: cursor before the click, screenshot for the agent without overlay', async () => {
    await browserOpen(scope(), 'https://example.com')
    expect(overlayCalls).toEqual(['status'])
    overlayCalls.length = 0
    calls.length = 0
    await browserClick(scope(), 'e1')
    // first show and pulse, then click, afterwards status (new page)
    expect(overlayCalls).toEqual(['point', 'pulse', 'status'])
    overlayCalls.length = 0
    await browserScreenshot(scope())
    expect(overlayCalls).toEqual(['status', 'hide', 'capture', 'show'])
  })

  it('overlay off: no overlay scripts', async () => {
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

  it('does not type if the page redirects the focus', async () => {
    await browserOpen(scope(), 'https://example.com')
    stealFocus = true
    try {
      await expect(browserType(scope(), 'e2', 'abgelenkt')).rejects.toThrow(/Focus is not on/)
    } finally {
      stealFocus = false
    }
    expect(calls).not.toContain('insert abgelenkt')
  })

  it('"Network: deny" blocks websites (even allowed ones), local addresses stay', async () => {
    savePermissions(projectId, { network: 'deny' })
    try {
      await expect(browserOpen(scope(), 'https://example.com')).rejects.toThrow(/Network access is denied in this project/)
      await expect(browserOpen(scope(), 'https://neu.de')).rejects.toThrow(/network "deny"/)
      expect(questions).toHaveLength(0) // no card
      // open window of an allowed website: tools and page changes blocked
      await expect(browserSnapshot(scope())).rejects.toThrow(/denied/)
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

  it('"Network: deny" also blocks subresources of local pages going outside; otherwise they stay free', async () => {
    nextAnswers = ['o1']
    await browserOpen(scope(), 'http://localhost:5173/')
    const req = (u: string) => windows.get(threadId)!.opts.isRequestAllowed!(u)
    // "ask": subresources free as before (only the page change is checked)
    expect(req('https://example.org/bild.png')).toBe(true)
    expect(windows.get(threadId)!.opts.isNetworkDenied!()).toBe(false)
    savePermissions(projectId, { network: 'deny' })
    try {
      expect(windows.get(threadId)!.opts.isNetworkDenied!()).toBe(true)
      // takes effect immediately for the open window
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

  it('without a window: understandable error', async () => {
    browserClose(scope())
    await expect(browserSnapshot(scope())).rejects.toThrow(/Call browser_open/)
  })
})

describe('Websites and forms: ask or allow', () => {
  const reset = () => {
    browserClose(scope())
    saveGlobalPermissions({ level: 'workspace', websites: 'ask', webForms: 'ask' })
    setProjectLevel(projectId, null)
    savePermissions(projectId, { websites: null, webForms: null, network: 'ask' })
  }
  beforeEach(reset)
  afterAll(reset)
  const openCards = () => getRepo().listThreadDecisions(threadId).filter((d) => d.status === 'open')
  const waitCards = async (n: number) => {
    for (let i = 0; i < 100 && openCards().length < n; i++) await new Promise((r) => setTimeout(r, 5))
    expect(openCards()).toHaveLength(n)
    return openCards()
  }

  it('asks by default, without stored values too', () => {
    getRepo().setSetting('permissions.global', { level: 'workspace' })
    expect(getGlobalPermissions()).toMatchObject({ websites: 'ask', webForms: 'ask' })
    getRepo().setSetting('permissions.global', { level: 'workspace', websites: 'yes', webForms: 1 })
    expect(getGlobalPermissions()).toMatchObject({ websites: 'ask', webForms: 'ask' })
  })

  it('all websites allowed globally: opens without a card, forms still ask', async () => {
    saveGlobalPermissions({ websites: 'allow' })
    await browserOpen(scope(), 'https://global.test')
    expect(questions).toHaveLength(0)
    // page changes and reading work as well
    expect(windows.get(threadId)!.opts.isUrlAllowed('https://anders.test/')).toBe(true)
    await browserSnapshot(scope())
    expect(listGrants(projectId).map((g) => g.site)).not.toContain('global.test')
    nextAnswers = ['o2']
    await expect(browserClick(scope(), 'e4')).rejects.toThrow(/Denied/)
    nextAnswers = ['o2']
    await expect(browserType(scope(), 'e2', 'x', { submit: true })).rejects.toThrow(/Denied/)
    // filling in a sign-in form asks too, even without submitting
    nextAnswers = ['o2']
    await expect(browserType(scope(), 'e5', 'a@b.de')).rejects.toThrow(/Denied/)
    expect(questions).toHaveLength(3)
    // switched back: takes effect in the open window
    saveGlobalPermissions({ websites: 'ask' })
    expect(windows.get(threadId)!.opts.isUrlAllowed('https://anders.test/')).toBe(false)
  })

  it('a project can differ in both directions', async () => {
    saveGlobalPermissions({ websites: 'allow', webForms: 'allow' })
    savePermissions(projectId, { websites: 'ask', webForms: 'ask' })
    nextAnswers = ['o1', 'o2']
    await browserOpen(scope(), 'https://projekt.test')
    await expect(browserClick(scope(), 'e4')).rejects.toThrow(/Denied/)
    expect(questions).toHaveLength(2)
    browserClose(scope())
    saveGlobalPermissions({ websites: 'ask', webForms: 'ask' })
    savePermissions(projectId, { websites: 'allow', webForms: 'allow' })
    await browserOpen(scope(), 'https://projekt.test')
    await browserClick(scope(), 'e4')
    expect(questions).toHaveLength(2)
  })

  it('forms allowed: submits without a card, websites still ask, passwords stay blocked', async () => {
    saveGlobalPermissions({ webForms: 'allow' })
    nextAnswers = ['o1']
    await browserOpen(scope(), 'https://formular.test')
    expect(questions).toHaveLength(1)
    await browserClick(scope(), 'e4')
    await browserType(scope(), 'e5', 'a@b.de')
    await browserType(scope(), 'e5', 'a@b.de', { submit: true })
    expect(questions).toHaveLength(1)
    expect(calls).toContain('click e4')
    await expect(browserType(scope(), 'e3', 'geheim')).rejects.toThrow(/password or payment field/)
  })

  it.each(['global', 'project'])('"Unrestricted" (%s) opens and submits without asking, even if set to ask', async (where) => {
    if (where === 'global') saveGlobalPermissions({ level: 'free' })
    else setProjectLevel(projectId, 'free')
    savePermissions(projectId, { websites: 'ask', webForms: 'ask' })
    await browserOpen(scope(), 'https://frei.test')
    await browserClick(scope(), 'e4')
    await browserType(scope(), 'e5', 'a@b.de', { submit: true })
    expect(questions).toHaveLength(0)
    await expect(browserType(scope(), 'e3', 'geheim')).rejects.toThrow(/password or payment field/)
  })

  it('network "deny" and denied websites take precedence', async () => {
    nextAnswers = ['o4']
    await expect(browserOpen(scope(), 'https://gesperrt.test')).rejects.toThrow(/denied/)
    saveGlobalPermissions({ level: 'free', websites: 'allow' })
    await expect(browserOpen(scope(), 'https://gesperrt.test')).rejects.toThrow(/denied/)
    // closing the window does not lift the denial, the user is asked again
    await browserOpen(scope(), 'https://ok.test')
    browserClose(scope())
    expect(questions).toHaveLength(1)
    const again = browserOpen(scope(), 'https://gesperrt.test')
    const [card] = await waitCards(1)
    expect(recheckOpenPermissionCards()).toBe(0)
    answerDecision(card.id, 'o4')
    await expect(again).rejects.toThrow(/denied/)
    savePermissions(projectId, { network: 'deny' })
    await expect(browserOpen(scope(), 'https://ok.test')).rejects.toThrow(/Network access is denied/)
  })

  it('a card cancelled with its run is not a denial', async () => {
    const p = browserOpen(scope(), 'https://abbruch.test').catch((e: Error) => e)
    await waitCards(1)
    cancelOpenThreadDecisions(threadId)
    expect(await p).toBeInstanceOf(Error)
    saveGlobalPermissions({ websites: 'allow' })
    await browserOpen(scope(), 'https://abbruch.test')
    expect(questions).toHaveLength(1)
  })

  it('network "deny": an open card for a local address is answered after a change, too', async () => {
    savePermissions(projectId, { network: 'deny' })
    const p = browserOpen(scope(), 'http://localhost:4999/')
    await waitCards(1)
    saveGlobalPermissions({ websites: 'allow' })
    expect(recheckOpenPermissionCards()).toBe(1)
    await p
  })

  it('network denied while the card is open: "allow" opens nothing', async () => {
    const p = browserOpen(scope(), 'https://spaet.test')
    const [card] = await waitCards(1)
    savePermissions(projectId, { network: 'deny' })
    answerDecision(card.id, 'o1')
    await expect(p).rejects.toThrow(/Network access is denied/)
    expect(calls).toHaveLength(0)
  })

  it('"Always allow all websites" on the card applies everywhere and answers other open website cards, not forms', async () => {
    savePermissions(projectId, { websites: 'ask' })
    nextAnswers = ['o1']
    await browserOpen(scope(), 'https://start.test')
    const form = browserClick(scope(), 'e4').catch((e: Error) => e)
    await waitCards(1)
    const other = { projectId, threadId: null }
    const waiting = browserOpen(other, 'https://zweite.test')
    const p = browserOpen(scope(), 'https://dritte.test')
    await waitCards(2)
    const card = openCards().find((d) => d.meta?.browserSite === 'dritte.test')!
    expect(card.options.map((o) => o.label)).toEqual(['Einmal erlauben', 'Immer für dieses Projekt erlauben', 'Immer für alle Webseiten erlauben', 'Ablehnen'])
    expect(['o1', 'o2', 'o3', 'o4'].map((answer) => permissionOutcome({ options: card.options, status: 'answered', answer }))).toEqual(['allowed', 'allowed', 'allowed', 'denied'])
    answerDecision(card.id, 'o3')
    await p
    await waiting
    expect(getGlobalPermissions()).toMatchObject({ websites: 'allow', webForms: 'ask' })
    expect(getPermissions(projectId).websites).toBeNull()
    // the form card is still waiting
    const [left] = await waitCards(1)
    expect(left.meta?.browserConfirm).toBe(true)
    saveGlobalPermissions({ webForms: 'allow' })
    expect(recheckOpenPermissionCards()).toBe(1)
    expect(await form).toContain('Clicked')
    browserClose(other)
  })
})

describe('MCP tools', () => {
  it('are registered; screenshot returns an image; app_control_status does not ask', async () => {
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
