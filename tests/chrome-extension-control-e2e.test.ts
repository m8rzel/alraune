// "My Chrome" through the extension with a real Chrome for Testing (Playwright), its own temporary profile and the loaded
// extension: driver → bridge → host program → extension → tab. Never the installed Google Chrome, never a real profile.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ChromeDriver } from '../src/main/browser/chrome-driver'
import { cftExecutableRelPath, cftPlatform } from '../src/main/browser/chrome-for-testing'
import type { WindowOptions } from '../src/main/browser/driver'
import { installNativeHost, readBridgeConfig, startBridgeServer, type BridgeServer } from '../src/main/browser/extension-bridge'

const ROOT = join(__dirname, '..')

function testChromePath(): string | null {
  const env = process.env.LEITSTAND_TEST_CHROME_PATH
  if (env) return existsSync(env) ? env : null
  const p = cftPlatform()
  if (!p) return null
  for (const dir of [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')]) {
    if (!dir || !existsSync(dir)) continue
    const builds = readdirSync(dir).filter((n) => /^chromium-\d+$/.test(n)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
    for (const b of builds) if (existsSync(join(dir, b, cftExecutableRelPath(p)))) return join(dir, b, cftExecutableRelPath(p))
  }
  return null
}

const chrome = testChromePath()
const until = async (ok: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms
  while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
  return ok()
}

describe.skipIf(!chrome || process.platform === 'win32')('Chrome driver through the extension (headless)', () => {
  let web: Server
  let base = ''
  let dir = ''
  let proc: ChildProcess
  let bridge: BridgeServer
  let driver: ChromeDriver
  const requests: string[] = []
  const opts = (key = 't1'): WindowOptions => ({
    key,
    projectId: 'p1',
    title: 'Test',
    isUrlAllowed: (u) => u === 'about:blank' || (u.startsWith(base) && !u.includes('/gesperrt')),
    isRequestAllowed: () => true,
    isNetworkDenied: () => false,
    onClosed: () => {}
  })

  beforeAll(async () => {
    web = createServer((req, res) => {
      requests.push(req.url ?? '')
      if (req.url === '/datei') {
        res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="x.zip"' })
        return res.end('PK')
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(
        req.url === '/zwei'
          ? '<!doctype html><title>Zwei</title><p>Seite zwei</p>'
          : `<!doctype html><title>Start</title><h1>Hallo 😀</h1><input id="q"><button id="auf" onclick="window.open('/zwei')">Auf</button><button id="zu" onclick="window.open('/gesperrt')">Zu</button><canvas id="c" width="1200" height="800"></canvas>
             <script>window.pageSecret = 42
             const x = document.getElementById('c').getContext('2d'), d = x.createImageData(1200, 800)
             for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 255
             x.putImageData(d, 0, 0)</script>`
      )
    })
    await new Promise<void>((r) => web.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`
    dir = mkdtempSync(join(tmpdir(), 'alr-ctl-'))
    const data = join(dir, 'data')
    const profile = join(dir, 'profile')
    mkdirSync(data)
    const installed = installNativeHost({
      dataDir: data,
      execPath: process.execPath,
      hostSource: join(ROOT, 'extensions/native-host/alraune-bridge-host.cjs'),
      extensionSource: join(ROOT, 'extensions/chrome'),
      hostDirs: [join(profile, 'NativeMessagingHosts')]
    })
    bridge = await startBridgeServer({
      config: readBridgeConfig(data)!,
      appName: 'Alraune',
      appVersion: '0',
      controlTestChrome: true,
      handlers: { list: () => [], stop: () => {}, focus: () => false, message: () => {} }
    })
    proc = spawn(chrome!, [`--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--window-size=1280,900', `--load-extension=${installed.extensionDir}`, 'about:blank'], { stdio: 'ignore' })
    expect(await until(() => bridge.canControl())).toBe(true)
    driver = new ChromeDriver({ mode: 'user', userProfileDir: join(dir, 'none'), extension: async () => bridge.openControl() })
  }, 40_000)

  afterAll(async () => {
    await driver?.shutdown()
    await bridge?.close()
    if (proc && proc.exitCode === null) {
      const exited = new Promise((r) => proc.once('exit', r))
      proc.kill()
      await exited
    }
    await new Promise<void>((r) => web?.close(() => r()))
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  it('opens a page in a background tab, isolated world, typing, back', async () => {
    const page = await driver.open(opts(), `${base}/`, 15_000)
    expect(page).toEqual({ url: `${base}/`, title: 'Start' })
    expect(await driver.evaluate('t1', 'typeof window.pageSecret', 5_000)).toBe('undefined')
    expect(await driver.evaluate('t1', 'document.querySelector("h1").textContent', 5_000)).toBe('Hallo 😀')
    await driver.evaluate('t1', 'document.getElementById("q").focus()', 5_000)
    await driver.insertText('t1', 'äbc 😀')
    expect(await driver.evaluate('t1', 'document.getElementById("q").value', 5_000)).toBe('äbc 😀')
    expect((await driver.open(opts(), `${base}/zwei`, 15_000)).title).toBe('Zwei')
    expect((await driver.goBack('t1', 10_000))?.url).toBe(`${base}/`)
    expect(typeof (await driver.windowIdOf('t1'))).toBe('number')
  })

  it('takes a large screenshot (several parts)', async () => {
    const c = await driver.capture('t1')
    expect(c.width).toBe(1024)
    expect(c.pngBase64.length).toBeGreaterThan(900_000)
    expect(Buffer.from(c.pngBase64, 'base64').subarray(1, 4).toString()).toBe('PNG')
  })

  it('blocks pages without permission and downloads', async () => {
    await driver.evaluate('t1', `void (location.href = '${base}/gesperrt')`, 5_000).catch(() => {})
    await driver.settle('t1', 3_000)
    expect(driver.takeBlocked('t1')).toBe(`${base}/gesperrt`)
    expect(requests).not.toContain('/gesperrt')
    await driver.open(opts(), `${base}/datei`, 5_000).catch(() => {})
    expect(readdirSync(dir).sort()).toEqual(['data', 'profile'])
  })

  it('opens new windows of the page in the same tab, blocked ones not at all', async () => {
    await driver.open(opts(), `${base}/`, 15_000)
    await driver.evaluate('t1', `document.getElementById('auf').click()`, 5_000)
    expect(await until(() => driver.state('t1')?.url === `${base}/zwei`, 5_000)).toBe(true)
    await driver.open(opts(), `${base}/`, 15_000)
    await driver.evaluate('t1', `document.getElementById('zu').click()`, 5_000)
    await driver.settle('t1', 2_000)
    expect(driver.takeBlocked('t1')).toBe(`${base}/gesperrt`)
    expect(requests).not.toContain('/gesperrt')
    // Link with target=_blank: also in the same tab
    await driver.open(opts(), `${base}/`, 15_000)
    await driver.evaluate('t1', `void (() => { const a = document.createElement('a'); a.href = '/zwei'; a.target = '_blank'; document.body.append(a); a.click() })()`, 5_000)
    expect((await driver.settle('t1', 5_000)).url).toBe(`${base}/zwei`)
  })

  it('several threads at once, closing only the own tab', async () => {
    const [b] = await Promise.all([driver.open(opts('t2'), `${base}/zwei`, 15_000), driver.open(opts('t1'), `${base}/`, 15_000)])
    expect(b.title).toBe('Zwei')
    driver.close('t2')
    expect(driver.has('t2')).toBe(false)
    expect(await driver.evaluate('t1', 'document.title', 5_000)).toBe('Start')
  })

  it('new connection after ending the old one', async () => {
    await driver.shutdown()
    expect(driver.has('t1')).toBe(false)
    expect((await driver.open(opts(), `${base}/zwei`, 15_000)).title).toBe('Zwei')
  })
})
