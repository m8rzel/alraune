// Integration test of the Chrome driver in "Chrome with Alraune profile" mode against a local test page.
// Runs with a Chrome for Testing already present on the machine (Playwright Chromium or LEITSTAND_TEST_CHROME_PATH) –
// never with the installed Google Chrome. Own temporary profile folder, headless – never the real profile, never the
// user's running Chrome. At the end no process started from here is still running.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ChromeDriver } from '../src/main/browser/chrome-driver'
import { launchedChromeCount } from '../src/main/browser/chrome-launch'
import { cftExecutableRelPath, cftPlatform } from '../src/main/browser/chrome-for-testing'
import type { WindowOptions } from '../src/main/browser/driver'
import { buildOverlayScript, CURSOR_MOVE_MIN_MS, OVERLAY_TAG, TIP_X, TIP_Y } from '../src/main/browser/overlay'
import { buildElementScript, buildSnapshotScript, sanitizeRawSnapshot, formatSnapshot, type ElementInfo } from '../src/main/browser/snapshot'

/** Chrome for Testing from the Playwright cache (newest chromium-NNNN), never Google Chrome. */
function testChromePath(): string | null {
  const env = process.env.LEITSTAND_TEST_CHROME_PATH
  if (env) return existsSync(env) ? env : null
  const p = cftPlatform()
  if (!p) return null
  const caches = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')].filter((x): x is string => !!x)
  for (const dir of caches) {
    if (!existsSync(dir)) continue
    const builds = readdirSync(dir)
      .filter((n) => /^chromium-\d+$/.test(n))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    for (const b of builds) {
      const exe = join(dir, b, cftExecutableRelPath(p))
      if (existsSync(exe)) return exe
    }
  }
  return null
}

const chrome = testChromePath()

const PAGES: Record<string, string> = {
  '/': `<!doctype html><title>Start</title><h1>Hallo Test</h1>
    <a href="/zwei">Weiter</a>
    <a href="/raus">Nach draußen</a>
    <button id="pop" onclick="window.open('/zwei')">Popup</button>
    <input id="q" aria-label="Suche">
    <script>window.pageSecret = 42; alert('soll nicht blockieren')</script>`,
  '/zwei': `<!doctype html><title>Zwei</title><p>Seite zwei</p>`,
  '/raus': '',
  '/datei': 'binär'
}

let server: Server
let base = ''
let profile = ''
let driver: ChromeDriver
let closed = 0
const blockedRequests: string[] = []

function opts(key = 't1'): WindowOptions {
  return {
    key,
    projectId: 'p1',
    title: 'Test',
    // "/raus" stands for a website without permission
    isUrlAllowed: (u) => u === 'about:blank' || (u.startsWith(base) && !u.includes('/raus')),
    isRequestAllowed: (u) => {
      if (u.includes('verboten')) {
        blockedRequests.push(u)
        return false
      }
      return true
    },
    isNetworkDenied: () => false,
    onClosed: () => closed++
  }
}

describe.skipIf(!chrome)('Chrome driver (own profile, headless)', () => {
  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0]
      if (path === '/raus') {
        res.writeHead(302, { location: 'https://example.invalid/' })
        return res.end()
      }
      if (path === '/umleitung') {
        res.writeHead(302, { location: '/raus' })
        return res.end()
      }
      if (path === '/datei') {
        res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="x.zip"' })
        return res.end('PK')
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(PAGES[path] ?? '<title>404</title>')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    profile = mkdtempSync(join(tmpdir(), 'alraune-chrome-test-'))
    driver = new ChromeDriver({ mode: 'profile', profileDir: profile, chromePath: () => chrome, extraArgs: ['--headless=new', '--window-size=1280,900'] })
  }, 30_000)

  afterAll(async () => {
    await driver?.shutdown()
    await new Promise<void>((r) => server?.close(() => r()))
    for (let i = 0; i < 50 && launchedChromeCount() > 0; i++) await new Promise((r) => setTimeout(r, 100))
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    expect(launchedChromeCount()).toBe(0)
  })

  it('opens a page, reads it in the isolated world and clicks', async () => {
    const page = await driver.open(opts(), `${base}/`, 25_000)
    expect(page.url).toBe(`${base}/`)
    expect(page.title).toBe('Start')
    expect(driver.has('t1')).toBe(true)
    // isolated world: variables of the page are not visible
    expect(await driver.evaluate('t1', 'typeof window.pageSecret', 5_000)).toBe('undefined')
    const snap = formatSnapshot(sanitizeRawSnapshot(await driver.evaluate('t1', buildSnapshotScript(), 8_000)))
    expect(snap).toContain('Hallo Test')
    const ref = /\[(e\d+)\][^\n]*Weiter/.exec(snap)?.[1] ?? /(e\d+)[^\n]*Weiter/.exec(snap)?.[1]
    expect(ref).toBeTruthy()
    await driver.evaluate('t1', buildElementScript(ref!, 'click'), 8_000)
    const after = await driver.settle('t1', 5_000)
    expect(after.url).toBe(`${base}/zwei`)
    expect(after.title).toBe('Zwei')
    const back = await driver.goBack('t1', 10_000)
    expect(back?.url).toBe(`${base}/`)
  })

  it('types text into the focused field', async () => {
    const snap = formatSnapshot(sanitizeRawSnapshot(await driver.evaluate('t1', buildSnapshotScript(), 8_000)))
    const ref = /(e\d+)[^\n]*Suche/.exec(snap)?.[1]
    expect(ref).toBeTruthy()
    await driver.evaluate<ElementInfo>('t1', buildElementScript(ref!, 'focus'), 8_000)
    await driver.insertText('t1', 'abc')
    expect(await driver.evaluate('t1', 'document.getElementById("q").value', 5_000)).toBe('abc')
  })

  it('blocks redirects and page changes without permission', async () => {
    await expect(driver.open(opts(), `${base}/umleitung`, 25_000)).rejects.toThrow(/Redirect blocked/)
    expect(driver.takeBlocked('t1')).toContain('/raus')
    await driver.open(opts(), `${base}/`, 25_000)
    await driver.evaluate('t1', 'location.href = "/raus"', 5_000)
    await driver.settle('t1', 5_000)
    expect(driver.state('t1')?.url).toBe(`${base}/`)
    expect(driver.takeBlocked('t1')).toContain('/raus')
  })

  it('checks subresources via isRequestAllowed', async () => {
    await driver.evaluate('t1', 'fetch("/verboten").catch(() => null).then(() => 1)', 5_000)
    expect(blockedRequests.some((u) => u.includes('/verboten'))).toBe(true)
  })

  it('downloads nothing', async () => {
    await driver.open(opts(), `${base}/`, 25_000).catch(() => {})
    await driver.open(opts(), `${base}/datei`, 25_000).catch(() => {})
    // page stays where it was (no download tab, no file in the profile)
    expect(driver.state('t1')?.url).not.toContain('/datei')
  })

  it('opens new windows of the page in the same tab', async () => {
    await driver.open(opts(), `${base}/`, 25_000)
    await driver.evaluate('t1', 'document.getElementById("pop").click()', 5_000)
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline && !driver.state('t1')?.url.endsWith('/zwei')) await new Promise((r) => setTimeout(r, 100))
    expect(driver.state('t1')?.url).toBe(`${base}/zwei`)
  })

  it('takes a screenshot (PNG 1024 px, preview JPEG)', async () => {
    const shot = await driver.capture('t1')
    expect(shot.width).toBeLessThanOrEqual(1024)
    expect(shot.width).toBeGreaterThan(100)
    expect(Buffer.from(shot.pngBase64, 'base64').subarray(1, 4).toString()).toBe('PNG')
    expect(shot.thumbnailDataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)
  })

  it('overlay: appears, is not in the snapshot and not in the screenshot for the agent', async () => {
    await driver.open(opts(), `${base}/zwei`, 25_000)
    const clean = await driver.capture('t1')
    await driver.open(opts(), `${base}/`, 25_000)
    await driver.open(opts(), `${base}/zwei`, 25_000)
    expect(await driver.evaluate('t1', buildOverlayScript({ op: 'status', title: 'Alraune steuert diesen Tab – Test', step: 'Liest die Seite' }), 3_000)).toBe(true)
    // in the DOM (host), but closed: the page cannot get in
    expect(await driver.evaluate('t1', `!!document.querySelector('${OVERLAY_TAG}') && document.querySelector('${OVERLAY_TAG}').shadowRoot === null`, 3_000)).toBe(true)
    const snap = formatSnapshot(sanitizeRawSnapshot(await driver.evaluate('t1', buildSnapshotScript(), 8_000)))
    expect(snap).toContain('Seite zwei')
    expect(snap).not.toContain('steuert diesen Tab')
    expect(snap).not.toContain('Liest die Seite')
    // with overlay the image looks different, hidden like without overlay
    const withOverlay = await driver.capture('t1')
    expect(withOverlay.pngBase64).not.toBe(clean.pngBase64)
    expect(await driver.evaluate('t1', buildOverlayScript({ op: 'hide' }), 3_000)).toBe(true)
    const hidden = await driver.capture('t1')
    await driver.evaluate('t1', buildOverlayScript({ op: 'show' }), 3_000)
    expect(hidden.pngBase64).toBe(clean.pngBase64)
    // after a navigation it is gone until the next step inserts it again
    await driver.open(opts(), `${base}/`, 25_000)
    expect(await driver.evaluate('t1', `!!document.querySelector('${OVERLAY_TAG}')`, 3_000)).toBe(false)
  })

  it('overlay: cursor glides to the element without framing it', async () => {
    const snap = formatSnapshot(sanitizeRawSnapshot(await driver.evaluate('t1', buildSnapshotScript(), 8_000)))
    const ref = /(e\d+)[^\n]*Suche/.exec(snap)![1]
    // headless the tab is hidden: there the cursor jumps (nobody is watching), visible it glides
    const visible = await driver.evaluate<boolean>('t1', `document.visibilityState === 'visible'`, 3_000)
    const t0 = Date.now()
    expect(await driver.evaluate('t1', buildOverlayScript({ op: 'point', title: 'T', step: 'Tippt in „Suche“', ref, animate: true, mode: 'type' }), 3_000)).toBe(true)
    if (visible) expect(Date.now() - t0).toBeGreaterThanOrEqual(CURSOR_MOVE_MIN_MS)
    // tip of the arrow is in the field, the tag shows the typing state
    const tip = `(() => { const r = window.__leitstand.overlay.root; const c = r.querySelector('.cursor').getBoundingClientRect(); const i = document.getElementById('q').getBoundingClientRect();
      return { inside: c.left + ${TIP_X} >= i.left && c.left <= i.right && c.top + ${TIP_Y} >= i.top && c.top <= i.bottom, typing: r.querySelector('.pill').classList.contains('typing'), name: r.querySelector('.name').textContent } })()`
    expect(await driver.evaluate('t1', tip, 3_000)).toEqual({ inside: true, typing: true, name: 'tippt' })
    const t1 = Date.now()
    await driver.evaluate('t1', buildOverlayScript({ op: 'point', title: 'T', step: 'x', ref, animate: false }), 3_000)
    expect(Date.now() - t1).toBeLessThan(300)
    // only cursor (with tag) and status bar are drawn
    const parts = `[...window.__leitstand.overlay.root.children].map((e) => e.className.split(' ')[0] || e.tagName.toLowerCase())`
    expect(await driver.evaluate('t1', parts, 3_000)).toEqual(['style', 'cursor', 'bar'])
    // window narrower / element moved (e.g. sidebar opened): the cursor follows the element
    await driver.evaluate('t1', `document.getElementById('q').style.marginLeft = '180px'; dispatchEvent(new Event('resize')); true`, 3_000)
    expect(await driver.evaluate('t1', tip, 3_000)).toMatchObject({ inside: true })
    await driver.evaluate('t1', `document.getElementById('q').style.marginLeft = ''; true`, 3_000)
    // unknown ref: no error, only false
    expect(await driver.evaluate('t1', buildOverlayScript({ op: 'point', title: 'T', step: 'x', ref: 'e9999', animate: true }), 3_000)).toBe(false)
    // click feedback: only the arrow presses in, no circle or ring around the cursor
    expect(await driver.evaluate('t1', buildOverlayScript({ op: 'pulse' }), 3_000)).toBe(true)
    const round = `(() => { const r = window.__leitstand.overlay.root; return { rings: r.querySelectorAll('.ring').length, press: r.querySelector('.arrow').classList.contains('press'),
      round: [...r.querySelectorAll('*')].filter((e) => e.closest('.bar') === null && e.closest('.pill') === null && getComputedStyle(e).borderRadius === '50%').length } })()`
    expect(await driver.evaluate('t1', round, 3_000)).toEqual({ rings: 0, press: true, round: 0 })
    // tab comes from before an update: the old overlay with frame is replaced, even if only its host is still in the page
    await driver.evaluate('t1', `(() => { const f = document.createElement('div'); f.className = 'frame on'; window.__leitstand.overlay.root.prepend(f); document.documentElement.appendChild(document.createElement('${OVERLAY_TAG}')); return true })()`, 3_000)
    expect(await driver.evaluate('t1', buildOverlayScript({ op: 'status', title: 'T', step: 'S' }), 3_000)).toBe(true)
    expect(await driver.evaluate('t1', parts, 3_000)).toEqual(['style', 'cursor', 'bar'])
    expect(await driver.evaluate('t1', `document.querySelectorAll('${OVERLAY_TAG}').length`, 3_000)).toBe(1)
    // clicks go through the overlay
    expect(await driver.evaluate('t1', `document.elementFromPoint(innerWidth / 2, innerHeight - 20)?.tagName.toLowerCase()`, 3_000)).not.toBe(OVERLAY_TAG)
  })

  it('tab mode (default): second thread gets a background tab with identifier, screenshot works there too', async () => {
    await driver.open(opts('t1'), `${base}/`, 25_000)
    await driver.open(opts('bg'), `${base}/zwei`, 25_000)
    const m1 = driver.tabMarkerOf('t1')
    const m2 = driver.tabMarkerOf('bg')
    expect(m1).toMatch(/^alraune-[0-9a-f]{18}$/)
    expect(m2).toMatch(/^alraune-[0-9a-f]{18}$/)
    expect(m1).not.toBe(m2)
    // both tabs in the same window (no own window per thread)
    expect(await driver.windowIdOf('bg')).toBe(await driver.windowIdOf('t1'))
    const shot = await driver.capture('bg')
    expect(shot.width).toBeGreaterThan(100)
    expect(await driver.evaluate('bg', 'document.title', 3_000)).toBe('Zwei')
    driver.close('bg')
  })

  it('closes only its own tab and reports that', async () => {
    const before = closed
    driver.close('t1')
    expect(driver.has('t1')).toBe(false)
    expect(closed).toBe(before + 1)
    // second key gets its own tab
    await driver.open(opts('t2'), `${base}/zwei`, 25_000)
    expect(driver.keys()).toEqual(['t2'])
  })

  it('own window per thread on request: without identifier, own window', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alraune-chrome-win-'))
    const d = new ChromeDriver({ mode: 'profile', profileDir: dir, chromePath: () => chrome, windowPerThread: () => true, extraArgs: ['--headless=new'] })
    try {
      await d.open(opts('w1'), `${base}/`, 25_000)
      await d.open(opts('w2'), `${base}/zwei`, 25_000)
      expect(d.tabMarkerOf('w1')).toBeNull()
      expect(await d.windowIdOf('w1')).not.toBe(await d.windowIdOf('w2'))
    } finally {
      await d.shutdown()
      for (let i = 0; i < 50 && launchedChromeCount() > 0; i++) await new Promise((r) => setTimeout(r, 100))
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  })
})

describe.skipIf(!chrome)('Test Chrome: idle', () => {
  it('quits after the configured time without a tool call and restarts on the next open', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alraune-chrome-idle-'))
    const srv = createServer((_req, res) => res.end('<title>Leer</title>'))
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/`
    let closedCount = 0
    const o: WindowOptions = { key: 'idle', projectId: 'p', title: 'x', isUrlAllowed: () => true, isNetworkDenied: () => false, onClosed: () => closedCount++ }
    const d = new ChromeDriver({ mode: 'profile', profileDir: dir, chromePath: () => chrome, idleMs: () => 1_500, extraArgs: ['--headless=new'] })
    try {
      await d.open(o, url, 20_000)
      expect(d.running()).toBe(true)
      // idle 1.5 s; afterwards Chrome closes itself (Browser.close, a bit later under load)
      for (let i = 0; i < 100 && (d.running() || launchedChromeCount() > 0 || d.has('idle')); i++) await new Promise((r) => setTimeout(r, 100))
      expect(d.running()).toBe(false)
      expect(d.has('idle')).toBe(false)
      expect(closedCount).toBe(1)
      expect(launchedChromeCount()).toBe(0)
      // next call starts again
      await d.open(o, url, 20_000)
      expect(d.running()).toBe(true)
    } finally {
      await d.shutdown()
      await new Promise<void>((r) => srv.close(() => r()))
      // Chrome still writes to the profile when quitting: clean up only afterwards, errors there do not matter
      for (let i = 0; i < 50 && launchedChromeCount() > 0; i++) await new Promise((r) => setTimeout(r, 100))
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      } catch {
        /* temporary folder */
      }
    }
    expect(launchedChromeCount()).toBe(0)
  }, 60_000)
})
