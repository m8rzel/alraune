// "My Chrome" through the extension: extensions/chrome/control.js with a simulated chrome API.
import { beforeEach, describe, expect, it } from 'vitest'
import { cdpParts as appParts } from '../src/shared/extension-bridge'
// @ts-expect-error plain JS of the extension
import { cdpParts, createControl, isAllowedMethod } from '../extensions/chrome/control.js'
// @ts-expect-error plain JS of the extension
import { browserName } from '../extensions/chrome/lib.js'

const MARK = 'about:blank#alraune-0123456789abcdef'

function fakeChrome() {
  const listeners: Record<string, ((...a: any[]) => void)[]> = { event: [], detach: [], created: [], removed: [] }
  const calls: any[] = []
  const tabs = new Map<number, any>([[1, { id: 1, windowId: 5, url: 'https://bank.example/', title: 'Bank' }]])
  let next = 10
  const add = (url: string, windowId: number) => {
    const tab = { id: next++, windowId, url, title: '' }
    tabs.set(tab.id, tab)
    return tab
  }
  const event = (k: string) => ({ addListener: (f: any) => listeners[k].push(f) })
  return {
    calls,
    tabs_: tabs,
    fire: (k: string, ...a: any[]) => listeners[k].forEach((f) => f(...a)),
    chrome: {
      debugger: {
        attach: async (d: any) => void calls.push(['attach', d.tabId]),
        detach: async (d: any) => void calls.push(['detach', d.tabId]),
        getTargets: async () => [...tabs.values()].map((t) => ({ id: `T${t.id}`, tabId: t.id })),
        sendCommand: async (d: any, m: string, p: any) => {
          calls.push(['send', d, m, p])
          if (m === 'Page.fail') throw new Error('{"code":-32000,"message":"Cannot find context"}')
          return { ok: 1 }
        },
        onEvent: event('event'),
        onDetach: event('detach')
      },
      tabs: {
        create: async (o: any) => add(o.url, o.windowId),
        remove: async (id: number) => {
          tabs.delete(id)
          listeners.removed.forEach((f) => f(id))
        },
        get: async (id: number) => tabs.get(id),
        update: async () => {},
        onCreated: event('created'),
        onRemoved: event('removed')
      },
      windows: { getLastFocused: async () => ({ id: 5, incognito: false }), create: async (o: any) => ({ tabs: [add(o.url, 6)] }), update: async () => {} }
    }
  }
}

describe('Extension: control of our own tabs', () => {
  let f: ReturnType<typeof fakeChrome>
  let out: any[]
  let control: any
  let id: number
  const flush = () => new Promise((r) => setTimeout(r, 5))
  const call = async (method: string, params: any = {}, sessionId?: string) => {
    const n = ++id
    control.handle({ type: 'cdp', channel: 'c1', data: JSON.stringify({ id: n, method, params, sessionId }), more: false })
    await flush()
    return out.find((m) => m.id === n)
  }
  const open = async () => {
    const { targetId } = (await call('Target.createTarget', { url: MARK, newWindow: false, background: true })).result
    const { sessionId } = (await call('Target.attachToTarget', { targetId, flatten: true })).result
    return { targetId, sessionId, tabId: Number(targetId.slice(1)) }
  }
  beforeEach(() => {
    f = fakeChrome()
    out = []
    id = 0
    let buf = ''
    control = createControl(f.chrome, (m: any) => {
      buf += m.data
      if (!m.more) (out.push(JSON.parse(buf)), (buf = ''))
    })
    control.handle({ type: 'control', channel: 'c1' })
  })

  it('creates, attaches and controls its own tab', async () => {
    const t = await open()
    expect((await call('Page.enable', {}, t.sessionId)).result).toEqual({ ok: 1 })
    expect(f.calls.at(-1)).toEqual(['send', { tabId: t.tabId }, 'Page.enable', {}])
    expect((await call('Browser.getWindowForTarget', { targetId: t.targetId })).result).toEqual({ windowId: 5 })
    f.fire('event', { tabId: t.tabId }, 'Page.frameStoppedLoading', { frameId: 'x' })
    expect(out.at(-1)).toEqual({ method: 'Page.frameStoppedLoading', params: { frameId: 'x' }, sessionId: t.sessionId })
  })

  it("never touches the user's tabs", async () => {
    for (const m of ['Target.attachToTarget', 'Target.closeTarget', 'Target.getTargetInfo', 'Target.activateTarget'])
      expect((await call(m, { targetId: 'T1' })).error, m).toBeTruthy()
    expect(f.tabs_.has(1)).toBe(true)
    expect(f.calls).toEqual([])
    f.fire('event', { tabId: 1 }, 'Page.frameNavigated', {})
    expect(out.every((m) => typeof m.id === 'number')).toBe(true)
  })

  it('creates only empty tabs and allows only the needed domains', async () => {
    expect((await call('Target.createTarget', { url: 'https://bank.example/' })).error).toBeTruthy()
    const t = await open()
    for (const m of ['Network.getCookies', 'Storage.getCookies', 'Target.getTargets', 'Target.attachToTarget', 'Browser.close'])
      expect((await call(m, {}, t.sessionId)).error, m).toBeTruthy()
    expect((await call('Browser.setDownloadBehavior')).error).toBeTruthy()
    expect(isAllowedMethod('Target.setAutoAttach')).toBe(true)
  })

  it('passes on the plain CDP error text', async () => {
    const t = await open()
    expect((await call('Page.fail', {}, t.sessionId)).error).toEqual({ message: 'Cannot find context' })
  })

  it('reports "Cancel" in the bar; when Alraune is gone only its own tabs are closed', async () => {
    const a = await open()
    const b = await open()
    f.fire('detach', { tabId: a.tabId }, 'canceled_by_user')
    expect(out.at(-1)).toMatchObject({ method: 'Target.detachedFromTarget', params: { sessionId: a.sessionId, reason: 'canceled_by_user' } })
    control.stop()
    // b goes; a now belongs to the user, 1 always did
    expect([f.tabs_.has(b.tabId), f.tabs_.has(a.tabId), f.tabs_.has(1)]).toEqual([false, true, true])
  })

  it('closes its tabs when Alraune reconnects and reports the selected tab', async () => {
    const t = await open()
    expect((await call('Target.getTargetInfo', { targetId: t.targetId })).result.targetInfo.active).toBe(false)
    f.tabs_.get(t.tabId).active = true
    expect((await call('Target.getTargetInfo', { targetId: t.targetId })).result.targetInfo.active).toBe(true)
    control.handle({ type: 'control', channel: 'c2' })
    expect([f.tabs_.has(t.tabId), f.tabs_.has(1)]).toEqual([false, true])
  })

  it('closes new windows of its own tabs, not those of the user', async () => {
    const t = await open()
    f.tabs_.set(50, { id: 50 }).set(51, { id: 51 })
    f.fire('created', { id: 50, openerTabId: t.tabId })
    f.fire('created', { id: 51, openerTabId: 1 })
    expect([f.tabs_.has(50), f.tabs_.has(51)]).toEqual([false, true])
  })

  it('ignores other channels', async () => {
    control.handle({ type: 'cdp', channel: 'old', data: JSON.stringify({ id: 99, method: 'Browser.getVersion' }), more: false })
    await flush()
    expect(out).toEqual([])
  })

  it('splits long messages without tearing emoji apart', () => {
    const text = 'a😀b😀'
    for (const parts of [cdpParts(text, 2), appParts(text, 2)]) {
      expect(parts.join('')).toBe(text)
      expect(parts.every((p: string) => !/[\ud800-\udbff]$/.test(p))).toBe(true)
    }
  })

  it('browser name from the brands', () => {
    expect(browserName([{ brand: 'Not)A;Brand' }, { brand: 'Chromium' }, { brand: 'Google Chrome' }])).toBe('Google Chrome')
    expect(browserName(undefined)).toBeNull()
  })
})
