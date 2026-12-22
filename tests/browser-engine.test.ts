// Choice of browser for the browser tools: setting → driver, "Network: deny" forces the built-in
// browser, switching closes open windows; reading DevToolsActivePort; error messages for "My Chrome".
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { effectiveBrowserEngine, normalizeBrowserEngine, type BrowserEngine } from '@shared/browser-engine'
import { parseDevToolsActivePort, readDevToolsActivePort } from '../src/main/browser/cdp'
import { isDownloadResponse } from '../src/main/browser/chrome-driver'
import { chromeCandidates, connectUserChrome, defaultChromeProfileDir, findChrome, profileChromeArgs, userChromeHelp, CHROME_INSPECT_URL } from '../src/main/browser/chrome-launch'
import type { BrowserDriver, PageState, WindowOptions } from '../src/main/browser/driver'
import { RoutingBrowserDriver } from '../src/main/browser/router'

describe('Setting', () => {
  it('normalizes unknown values to "Built-in"', () => {
    expect(normalizeBrowserEngine('chrome-profile')).toBe('chrome-profile')
    expect(normalizeBrowserEngine('chrome-user')).toBe('chrome-user')
    expect(normalizeBrowserEngine(null)).toBe('builtin')
    expect(normalizeBrowserEngine('firefox')).toBe('builtin')
  })
  it('"Network: deny" forces the built-in browser', () => {
    expect(effectiveBrowserEngine('chrome-user', true)).toBe('builtin')
    expect(effectiveBrowserEngine('chrome-profile', true)).toBe('builtin')
    expect(effectiveBrowserEngine('chrome-user', false)).toBe('chrome-user')
    expect(effectiveBrowserEngine('builtin', false)).toBe('builtin')
  })
})

// ---------- Stub drivers ----------
function fakeDriver(name: string, log: string[]): BrowserDriver & { shutdown(): Promise<void>; open_: Map<string, WindowOptions> } {
  const open_ = new Map<string, WindowOptions>()
  const page = (key: string): PageState => ({ url: `https://${name}/${key}`, title: name })
  return {
    open_,
    async open(opts, url) {
      open_.set(opts.key, opts)
      log.push(`${name}.open ${opts.key} ${url}`)
      return page(opts.key)
    },
    has: (k) => open_.has(k),
    state: (k) => (open_.has(k) ? page(k) : null),
    async evaluate<T>(k: string) {
      log.push(`${name}.eval ${k}`)
      return 1 as T
    },
    async insertText() {},
    async pressEnter() {},
    async settle(k) {
      return page(k)
    },
    async goBack() {
      return null
    },
    async capture() {
      return { pngBase64: '', thumbnailDataUrl: '', width: 1, height: 1 }
    },
    takeBlocked: () => null,
    focus: (k) => open_.has(k),
    close(k) {
      const o = open_.get(k)
      if (!o) return
      open_.delete(k)
      log.push(`${name}.close ${k}`)
      o.onClosed()
    },
    async shutdown() {
      log.push(`${name}.shutdown`)
    }
  }
}

function setup(initial: BrowserEngine) {
  const log: string[] = []
  let setting = initial
  const drivers = { builtin: fakeDriver('builtin', log), 'chrome-profile': fakeDriver('profile', log), 'chrome-user': fakeDriver('user', log) }
  const router = new RoutingBrowserDriver(
    { builtin: () => drivers.builtin, 'chrome-profile': () => drivers['chrome-profile'], 'chrome-user': () => drivers['chrome-user'] },
    () => setting
  )
  let denied = false
  const closed: string[] = []
  const opts = (key: string): WindowOptions => ({
    key,
    projectId: 'p',
    title: 't',
    isUrlAllowed: () => true,
    isNetworkDenied: () => denied,
    onClosed: () => closed.push(key)
  })
  return {
    log,
    router,
    drivers,
    opts,
    closed,
    set: (v: BrowserEngine) => (setting = v),
    deny: (v: boolean) => (denied = v)
  }
}

describe('Distribution to the drivers', () => {
  it('uses the configured driver', async () => {
    const s = setup('chrome-profile')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    expect(s.router.engineOf('a')).toBe('chrome-profile')
    await s.router.evaluate('a', '1', 1000)
    expect(s.log).toEqual(['profile.open a https://x', 'profile.eval a'])
  })

  it('"deny" opens in the built-in browser, no matter what is configured', async () => {
    const s = setup('chrome-user')
    s.deny(true)
    await s.router.open(s.opts('a'), 'http://localhost:3000', 1000)
    expect(s.router.engineOf('a')).toBe('builtin')
    expect(s.drivers['chrome-user'].open_.size).toBe(0)
  })

  it('closes a Chrome tab as soon as the project switches to "deny"', async () => {
    const s = setup('chrome-user')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    s.deny(true)
    expect(s.router.has('a')).toBe(false)
    expect(s.log).toContain('user.close a')
    expect(s.closed).toEqual(['a'])
    await expect(s.router.evaluate('a', '1', 1000)).rejects.toThrow(/No browser window/)
    // next open lands in the built-in browser
    await s.router.open(s.opts('a'), 'http://localhost', 1000)
    expect(s.router.engineOf('a')).toBe('builtin')
  })

  it('enforceNetwork closes such tabs even without access', async () => {
    const s = setup('chrome-profile')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    s.deny(true)
    s.router.enforceNetwork()
    expect(s.drivers['chrome-profile'].open_.size).toBe(0)
  })

  it('moves a window to the new driver without ending the session of the new open', async () => {
    const s = setup('builtin')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    s.set('chrome-profile')
    await s.router.open(s.opts('a'), 'https://y', 1000)
    expect(s.log).toContain('builtin.close a')
    expect(s.router.engineOf('a')).toBe('chrome-profile')
    // late onClosed of the old window does not end the new session
    expect(s.closed).toEqual([])
    expect(s.router.has('a')).toBe(true)
  })

  it('changing the setting closes all open windows and disconnects Chrome connections no longer needed', async () => {
    const s = setup('chrome-user')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    s.deny(true)
    await s.router.open(s.opts('b'), 'http://localhost', 1000)
    s.deny(false)
    s.set('chrome-profile')
    await s.router.switchEngine('chrome-profile')
    expect(s.router.has('a')).toBe(false)
    expect(s.router.has('b')).toBe(false)
    expect(s.closed.sort()).toEqual(['a', 'b'])
    expect(s.log).toContain('user.shutdown')
    expect(s.log).not.toContain('builtin.shutdown')
  })

  it('close() ends the session (one-time permissions expire)', async () => {
    const s = setup('builtin')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    s.router.close('a')
    expect(s.closed).toEqual(['a'])
    expect(s.router.has('a')).toBe(false)
  })

  it('quitting closes only Chrome drivers', async () => {
    const s = setup('chrome-user')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    await s.router.shutdown()
    expect(s.log).toContain('user.shutdown')
    expect(s.log).not.toContain('builtin.shutdown')
  })

  it('leaves no mapping behind when opening fails', async () => {
    const s = setup('chrome-profile')
    s.drivers['chrome-profile'].open = async () => {
      throw new Error('Google Chrome ist auf diesem Rechner nicht installiert.')
    }
    await expect(s.router.open(s.opts('a'), 'https://x', 1000)).rejects.toThrow(/nicht installiert/)
    expect(s.router.engineOf('a')).toBeNull()
    expect(s.router.has('a')).toBe(false)
  })
})

describe('DevToolsActivePort', () => {
  it('reads port and path', () => {
    expect(parseDevToolsActivePort('9222\n/devtools/browser/0b5c4a8e-1234-4f00-9abc-def012345678\n')).toEqual({
      port: 9222,
      path: '/devtools/browser/0b5c4a8e-1234-4f00-9abc-def012345678'
    })
    expect(parseDevToolsActivePort('51234\r\n/devtools/browser/abc\r\n')).toEqual({ port: 51234, path: '/devtools/browser/abc' })
  })
  it('rejects invalid input', () => {
    expect(parseDevToolsActivePort('')).toBeNull()
    expect(parseDevToolsActivePort('abc\n/devtools/browser/x')).toBeNull()
    expect(parseDevToolsActivePort('70000\n/devtools/browser/x')).toBeNull()
    expect(parseDevToolsActivePort('9222\n/json/version')).toBeNull()
    expect(parseDevToolsActivePort('9222')).toBeNull()
    expect(parseDevToolsActivePort('9222\n/devtools/browser/x?y=1')).toBeNull()
  })
  it('reads the file from the profile folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alraune-dtap-'))
    try {
      expect(readDevToolsActivePort(dir)).toBeNull()
      writeFileSync(join(dir, 'DevToolsActivePort'), '9333\n/devtools/browser/x1')
      expect(readDevToolsActivePort(dir)).toEqual({ port: 9333, path: '/devtools/browser/x1' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('My Chrome: error messages (without real Chrome)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('explains what to switch on in chrome://inspect', () => {
    for (const r of ['no-port', 'refused', 'timeout'] as const) {
      const m = userChromeHelp(r)
      expect(m).toContain(CHROME_INSPECT_URL)
      expect(m).toMatch(/Remote debugging/)
      expect(m).toMatch(/Do not retry on your own/)
    }
    expect(userChromeHelp('timeout')).toMatch(/consent/)
  })

  it('without DevToolsActivePort: clear message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alraune-userchrome-'))
    dirs.push(dir)
    await expect(connectUserChrome(dir, 2000)).rejects.toThrow(/Remote debugging.*not turned on/)
  })

  it('stale file (Chrome closed): message instead of hanging', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alraune-userchrome-'))
    dirs.push(dir)
    // find a free port and close it again → nobody listens there
    const port = await new Promise<number>((resolve) => {
      const srv = createServer().listen(0, '127.0.0.1', () => {
        const p = (srv.address() as { port: number }).port
        srv.close(() => resolve(p))
      })
    })
    writeFileSync(join(dir, 'DevToolsActivePort'), `${port}\n/devtools/browser/stale`)
    await expect(connectUserChrome(dir, 3000)).rejects.toThrow(/No connection to the user's Chrome/)
  })
})

describe('Finding and starting Chrome', () => {
  it('knows the usual locations and profile folders', () => {
    expect(chromeCandidates('darwin', {}, '/Users/x')[0]).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    expect(chromeCandidates('win32', { PROGRAMFILES: 'C:\\PF' }, 'C:\\U')[0]).toContain('chrome.exe')
    expect(defaultChromeProfileDir('darwin', {}, '/Users/x')).toBe('/Users/x/Library/Application Support/Google/Chrome')
    expect(defaultChromeProfileDir('linux', {}, '/home/x')).toBe('/home/x/.config/google-chrome')
  })
  it('reports missing Chrome', () => {
    const prev = process.env.LEITSTAND_CHROME_PATH
    try {
      delete process.env.LEITSTAND_CHROME_PATH
      expect(findChrome(() => false)).toBeNull()
      process.env.LEITSTAND_CHROME_PATH = '/gibt/es/nicht'
      expect(findChrome(() => false)).toBeNull()
    } finally {
      if (prev === undefined) delete process.env.LEITSTAND_CHROME_PATH
      else process.env.LEITSTAND_CHROME_PATH = prev
    }
  })
  it('starts with its own profile, pipe and without first-run dialogs', () => {
    const args = profileChromeArgs('/tmp/p')
    expect(args).toContain('--user-data-dir=/tmp/p')
    expect(args).toContain('--remote-debugging-pipe')
    expect(args).toContain('--no-first-run')
    expect(args).toContain('--no-default-browser-check')
    expect(args.some((a) => a.startsWith('--remote-debugging-port'))).toBe(false)
  })
})

describe('Downloads in the user Chrome', () => {
  const h = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ name, value }))
  it('recognizes attachments and non-displayable types', () => {
    expect(isDownloadResponse(h({ 'Content-Disposition': 'attachment; filename=a.zip' }), 200)).toBe(true)
    expect(isDownloadResponse(h({ 'content-type': 'application/zip' }), 200)).toBe(true)
    expect(isDownloadResponse(h({ 'content-type': 'application/octet-stream' }), 200)).toBe(true)
  })
  it('lets pages, images, JSON, PDF and redirects through', () => {
    expect(isDownloadResponse(h({ 'content-type': 'text/html; charset=utf-8' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-type': 'image/png' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-type': 'application/json' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-type': 'application/pdf' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-type': 'application/xhtml+xml' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-disposition': 'attachment' }), 302)).toBe(false)
    expect(isDownloadResponse([], 200)).toBe(false)
  })
})
