// Auswahl des Browsers für die Browser-Werkzeuge: Einstellung → Treiber, „Netzwerk: ablehnen“ erzwingt den eingebauten
// Browser, Wechsel schließt offene Fenster; DevToolsActivePort lesen; Fehlermeldungen für „Mein Chrome“.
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

describe('Einstellung', () => {
  it('normalisiert unbekannte Werte auf „Eingebaut“', () => {
    expect(normalizeBrowserEngine('chrome-profile')).toBe('chrome-profile')
    expect(normalizeBrowserEngine('chrome-user')).toBe('chrome-user')
    expect(normalizeBrowserEngine(null)).toBe('builtin')
    expect(normalizeBrowserEngine('firefox')).toBe('builtin')
  })
  it('„Netzwerk: ablehnen“ erzwingt den eingebauten Browser', () => {
    expect(effectiveBrowserEngine('chrome-user', true)).toBe('builtin')
    expect(effectiveBrowserEngine('chrome-profile', true)).toBe('builtin')
    expect(effectiveBrowserEngine('chrome-user', false)).toBe('chrome-user')
    expect(effectiveBrowserEngine('builtin', false)).toBe('builtin')
  })
})

// ---------- Ersatz-Treiber ----------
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

describe('Verteilung auf die Treiber', () => {
  it('nutzt den eingestellten Treiber', async () => {
    const s = setup('chrome-profile')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    expect(s.router.engineOf('a')).toBe('chrome-profile')
    await s.router.evaluate('a', '1', 1000)
    expect(s.log).toEqual(['profile.open a https://x', 'profile.eval a'])
  })

  it('„ablehnen“ öffnet im eingebauten Browser, egal was eingestellt ist', async () => {
    const s = setup('chrome-user')
    s.deny(true)
    await s.router.open(s.opts('a'), 'http://localhost:3000', 1000)
    expect(s.router.engineOf('a')).toBe('builtin')
    expect(s.drivers['chrome-user'].open_.size).toBe(0)
  })

  it('schließt einen Chrome-Tab, sobald das Projekt auf „ablehnen“ wechselt', async () => {
    const s = setup('chrome-user')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    s.deny(true)
    expect(s.router.has('a')).toBe(false)
    expect(s.log).toContain('user.close a')
    expect(s.closed).toEqual(['a'])
    await expect(s.router.evaluate('a', '1', 1000)).rejects.toThrow(/Kein Browser-Fenster/)
    // nächstes Öffnen landet im eingebauten Browser
    await s.router.open(s.opts('a'), 'http://localhost', 1000)
    expect(s.router.engineOf('a')).toBe('builtin')
  })

  it('enforceNetwork schließt solche Tabs auch ohne Zugriff', async () => {
    const s = setup('chrome-profile')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    s.deny(true)
    s.router.enforceNetwork()
    expect(s.drivers['chrome-profile'].open_.size).toBe(0)
  })

  it('wechselt ein Fenster in den neuen Treiber, ohne die Sitzung des neuen Öffnens zu beenden', async () => {
    const s = setup('builtin')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    s.set('chrome-profile')
    await s.router.open(s.opts('a'), 'https://y', 1000)
    expect(s.log).toContain('builtin.close a')
    expect(s.router.engineOf('a')).toBe('chrome-profile')
    // verspätetes onClosed des alten Fensters beendet die neue Sitzung nicht
    expect(s.closed).toEqual([])
    expect(s.router.has('a')).toBe(true)
  })

  it('Wechsel der Einstellung schließt alle offenen Fenster und trennt nicht mehr gebrauchte Chrome-Verbindungen', async () => {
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

  it('close() beendet die Sitzung (Einmal-Erlaubnisse verfallen)', async () => {
    const s = setup('builtin')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    s.router.close('a')
    expect(s.closed).toEqual(['a'])
    expect(s.router.has('a')).toBe(false)
  })

  it('Beenden schließt nur Chrome-Treiber', async () => {
    const s = setup('chrome-user')
    await s.router.open(s.opts('a'), 'https://x', 1000)
    await s.router.shutdown()
    expect(s.log).toContain('user.shutdown')
    expect(s.log).not.toContain('builtin.shutdown')
  })

  it('lässt keine Zuordnung stehen, wenn das Öffnen scheitert', async () => {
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
  it('liest Port und Pfad', () => {
    expect(parseDevToolsActivePort('9222\n/devtools/browser/0b5c4a8e-1234-4f00-9abc-def012345678\n')).toEqual({
      port: 9222,
      path: '/devtools/browser/0b5c4a8e-1234-4f00-9abc-def012345678'
    })
    expect(parseDevToolsActivePort('51234\r\n/devtools/browser/abc\r\n')).toEqual({ port: 51234, path: '/devtools/browser/abc' })
  })
  it('lehnt Ungültiges ab', () => {
    expect(parseDevToolsActivePort('')).toBeNull()
    expect(parseDevToolsActivePort('abc\n/devtools/browser/x')).toBeNull()
    expect(parseDevToolsActivePort('70000\n/devtools/browser/x')).toBeNull()
    expect(parseDevToolsActivePort('9222\n/json/version')).toBeNull()
    expect(parseDevToolsActivePort('9222')).toBeNull()
    expect(parseDevToolsActivePort('9222\n/devtools/browser/x?y=1')).toBeNull()
  })
  it('liest die Datei aus dem Profilordner', () => {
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

describe('Mein Chrome: Fehlermeldungen (ohne echtes Chrome)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('erklärt, was in chrome://inspect einzuschalten ist', () => {
    for (const r of ['no-port', 'refused', 'timeout'] as const) {
      const m = userChromeHelp(r)
      expect(m).toContain(CHROME_INSPECT_URL)
      expect(m).toMatch(/Remote debugging/)
      expect(m).toMatch(/Nicht selbst erneut versuchen/)
    }
    expect(userChromeHelp('timeout')).toMatch(/Zustimmung/)
  })

  it('ohne DevToolsActivePort: klare Meldung', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alraune-userchrome-'))
    dirs.push(dir)
    await expect(connectUserChrome(dir, 2000)).rejects.toThrow(/Remote debugging.*nicht eingeschaltet|nicht eingeschaltet/)
  })

  it('veraltete Datei (Chrome zu): Meldung statt Hängen', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alraune-userchrome-'))
    dirs.push(dir)
    // freien Port finden und wieder schließen → niemand hört dort
    const port = await new Promise<number>((resolve) => {
      const srv = createServer().listen(0, '127.0.0.1', () => {
        const p = (srv.address() as { port: number }).port
        srv.close(() => resolve(p))
      })
    })
    writeFileSync(join(dir, 'DevToolsActivePort'), `${port}\n/devtools/browser/stale`)
    await expect(connectUserChrome(dir, 3000)).rejects.toThrow(/Keine Verbindung zu deinem Chrome/)
  })
})

describe('Chrome finden und starten', () => {
  it('kennt die üblichen Orte und Profilordner', () => {
    expect(chromeCandidates('darwin', {}, '/Users/x')[0]).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    expect(chromeCandidates('win32', { PROGRAMFILES: 'C:\\PF' }, 'C:\\U')[0]).toContain('chrome.exe')
    expect(defaultChromeProfileDir('darwin', {}, '/Users/x')).toBe('/Users/x/Library/Application Support/Google/Chrome')
    expect(defaultChromeProfileDir('linux', {}, '/home/x')).toBe('/home/x/.config/google-chrome')
  })
  it('meldet fehlendes Chrome', () => {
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
  it('startet mit eigenem Profil, Pipe und ohne Erststart-Dialoge', () => {
    const args = profileChromeArgs('/tmp/p')
    expect(args).toContain('--user-data-dir=/tmp/p')
    expect(args).toContain('--remote-debugging-pipe')
    expect(args).toContain('--no-first-run')
    expect(args).toContain('--no-default-browser-check')
    expect(args.some((a) => a.startsWith('--remote-debugging-port'))).toBe(false)
  })
})

describe('Downloads im Chrome des Nutzers', () => {
  const h = (o: Record<string, string>) => Object.entries(o).map(([name, value]) => ({ name, value }))
  it('erkennt Anhänge und nicht anzeigbare Typen', () => {
    expect(isDownloadResponse(h({ 'Content-Disposition': 'attachment; filename=a.zip' }), 200)).toBe(true)
    expect(isDownloadResponse(h({ 'content-type': 'application/zip' }), 200)).toBe(true)
    expect(isDownloadResponse(h({ 'content-type': 'application/octet-stream' }), 200)).toBe(true)
  })
  it('lässt Seiten, Bilder, JSON, PDF und Weiterleitungen durch', () => {
    expect(isDownloadResponse(h({ 'content-type': 'text/html; charset=utf-8' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-type': 'image/png' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-type': 'application/json' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-type': 'application/pdf' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-type': 'application/xhtml+xml' }), 200)).toBe(false)
    expect(isDownloadResponse(h({ 'content-disposition': 'attachment' }), 302)).toBe(false)
    expect(isDownloadResponse([], 200)).toBe(false)
  })
})
