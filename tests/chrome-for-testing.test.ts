// Eigenes Test-Chrome (Chrome for Testing): Plattform, Index-Datei, Prüfsumme und der Installer als Integrationstest
// gegen einen lokalen Server mit einem kleinen Ersatz-Archiv in einem temporären Ordner. Lädt nichts aus dem Netz,
// startet kein Chrome und fasst weder Google Chrome noch dessen Profile an.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cftExecutableRelPath, cftPlatform, md5FromGoogHash, pickCftDownload, TestChromeInstaller, type CftPlatform } from '../src/main/browser/chrome-for-testing'
import { OWN_BROWSER_TEST_RULE } from '../src/main/browser/own-browser-rule'
import { buildClaudeArgs, buildClaudeCoordinatorArgs } from '../src/main/harness/claude-code'
import { normalizeTestChromeIdleMinutes } from '../src/shared/browser-engine'

const index = (url: string, version = '159.0.8154.112') => ({
  channels: { Stable: { version, downloads: { chrome: [{ platform: 'mac-arm64', url }, { platform: 'linux64', url: url + '?l' }] } } }
})

describe('Chrome for Testing: Grundlagen', () => {
  it('kennt die Plattformen', () => {
    expect(cftPlatform('darwin', 'arm64')).toBe('mac-arm64')
    expect(cftPlatform('darwin', 'x64')).toBe('mac-x64')
    expect(cftPlatform('win32', 'x64')).toBe('win64')
    expect(cftPlatform('linux', 'x64')).toBe('linux64')
    expect(cftPlatform('linux', 'arm64')).toBeNull()
  })
  it('Programm ist ein eigenes Paket, nie Google Chrome.app', () => {
    const mac = cftExecutableRelPath('mac-arm64')
    expect(mac).toContain('Google Chrome for Testing.app')
    expect(mac).not.toMatch(/Google Chrome\.app/)
    expect(cftExecutableRelPath('win64')).toMatch(/chrome-win64[\\/]chrome\.exe$/)
  })
  it('liest die stabile Version und lehnt fremde Adressen ab', () => {
    const ok = 'https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/mac-arm64/chrome-mac-arm64.zip'
    expect(pickCftDownload(index(ok), 'mac-arm64')).toEqual({ version: '159.0.8154.112', url: ok })
    expect(() => pickCftDownload(index('https://evil.example/chrome.zip'), 'mac-arm64')).toThrow(/offiziellen Speicher/)
    expect(() => pickCftDownload(index(ok), 'win64')).toThrow(/Plattform/)
    expect(() => pickCftDownload({ channels: {} }, 'mac-arm64')).toThrow(/Format/)
    expect(() => pickCftDownload(index(ok, '1.2; rm -rf'), 'mac-arm64')).toThrow(/Format/)
  })
  it('liest MD5 aus x-goog-hash', () => {
    expect(md5FromGoogHash('crc32c=7UfpzQ==, md5=Y9VfEc3ruqUGjXdEEQlbsw==')).toBe('Y9VfEc3ruqUGjXdEEQlbsw==')
    expect(md5FromGoogHash('crc32c=7UfpzQ==')).toBeNull()
    expect(md5FromGoogHash(null)).toBeNull()
  })
  it('Leerlauf-Minuten: Standard 10, begrenzt', () => {
    expect(normalizeTestChromeIdleMinutes(undefined)).toBe(10)
    expect(normalizeTestChromeIdleMinutes(0)).toBe(1)
    expect(normalizeTestChromeIdleMinutes('30')).toBe(30)
    expect(normalizeTestChromeIdleMinutes(9999)).toBe(240)
  })
  it('Regel für eigene Browser-Tests nennt Google Chrome als verboten und verlangt das Beenden', () => {
    expect(OWN_BROWSER_TEST_RULE).toContain('/Applications/Google Chrome.app')
    expect(OWN_BROWSER_TEST_RULE).toMatch(/Chrome for Testing/)
    expect(OWN_BROWSER_TEST_RULE).toMatch(/quit the browser/)
    expect(OWN_BROWSER_TEST_RULE).toContain('browser_open')
    expect(OWN_BROWSER_TEST_RULE).toMatch(/Claude in Chrome.*not an option/s)
  })
  it('Claude Code startet in Threads und beim Koordinator ohne „Claude in Chrome“', () => {
    const base = { threadId: 't', projectId: 'p', location: { kind: 'local' as const, cwd: '/wt' }, prompt: 'x', systemContext: '', mcp: { url: '', token: '' } }
    expect(buildClaudeArgs(base)).toContain('--no-chrome')
    expect(buildClaudeArgs(base)).not.toContain('--chrome')
    expect(buildClaudeCoordinatorArgs(base)).toContain('--no-chrome')
  })
})

// Ersatz-Archiv im CfT-Aufbau: chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing
const P: CftPlatform = 'mac-arm64'
describe.skipIf(process.platform !== 'darwin')('Chrome for Testing: Installer (lokaler Server, temporärer Ordner)', () => {
  let server: Server
  let base = ''
  let zip: Buffer
  let work = ''
  const mode = { md5: 'ok' as 'ok' | 'wrong' | 'none', requests: 0 }

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'alraune-cft-test-'))
    const src = join(work, 'src')
    const exe = join(src, cftExecutableRelPath(P))
    mkdirSync(dirname(exe), { recursive: true })
    writeFileSync(exe, '#!/bin/sh\necho ersatz\n')
    chmodSync(exe, 0o755)
    execFileSync('ditto', ['-c', '-k', join(src, 'chrome-mac-arm64'), join(work, 'a.zip'), '--keepParent'])
    // ditto -c mit --keepParent nimmt den Ordner selbst mit
    zip = readFileSync(join(work, 'a.zip'))
    server = createServer((req, res) => {
      mode.requests++
      if (req.url === '/index.json') {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(index(`${base}/dl/chrome.zip`)))
      }
      if (req.url === '/dl/chrome.zip') {
        const md5 = createHash('md5').update(mode.md5 === 'wrong' ? Buffer.from('x') : zip).digest('base64')
        const h: Record<string, string> = { 'content-type': 'application/zip', 'content-length': String(zip.length) }
        if (mode.md5 !== 'none') h['x-goog-hash'] = `crc32c=AAAAAA==, md5=${md5}`
        res.writeHead(200, h)
        return res.end(zip)
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise<void>((r) => server?.close(() => r()))
    if (work) rmSync(work, { recursive: true, force: true })
  })

  const make = (root: string, states: string[] = []) =>
    new TestChromeInstaller({ rootDir: root, platform: P, indexUrl: `${base}/index.json`, allowedPrefix: `${base}/dl/`, onChange: (s) => states.push(s.state) })

  it('lädt, prüft, entpackt und merkt sich die Version; gleichzeitige Aufrufe teilen einen Download', async () => {
    mode.md5 = 'ok'
    const root = join(work, 'ok')
    const states: string[] = []
    const inst = make(root, states)
    expect(inst.status().state).toBe('missing')
    expect(inst.installedPath()).toBeNull()
    const before = mode.requests
    const [a, b] = await Promise.all([inst.ensure(), inst.ensure()])
    expect(a).toBe(b)
    expect(mode.requests - before).toBe(2) // Index + Archiv, nur einmal
    expect(a).toBe(join(root, '159.0.8154.112', cftExecutableRelPath(P)))
    expect(existsSync(a)).toBe(true)
    expect(inst.status()).toEqual({ state: 'ready', version: '159.0.8154.112' })
    expect(states[0]).toBe('downloading')
    expect(states.at(-1)).toBe('ready')
    expect(existsSync(join(root, '159.0.8154.112.zip.part'))).toBe(false)
    expect(existsSync(join(root, '159.0.8154.112.tmp'))).toBe(false)
    // neuer Installer (App-Neustart): erkennt die Installation ohne Download
    const again = make(root)
    expect(again.status().state).toBe('ready')
    const n = mode.requests
    expect(await again.ensure()).toBe(a)
    expect(mode.requests).toBe(n)
  })

  it('falsche Prüfsumme: nichts installiert, Fehler im Status', async () => {
    mode.md5 = 'wrong'
    const root = join(work, 'wrong')
    const inst = make(root)
    await expect(inst.ensure()).rejects.toThrow(/Prüfsumme/)
    expect(inst.status().state).toBe('error')
    expect(inst.installedPath()).toBeNull()
    expect(existsSync(join(root, '159.0.8154.112'))).toBe(false)
    expect(existsSync(join(root, 'installed.json'))).toBe(false)
  })

  it('ohne Prüfsumme vom Server: nicht installiert', async () => {
    mode.md5 = 'none'
    const inst = make(join(work, 'none'))
    await expect(inst.ensure()).rejects.toThrow(/keine Prüfsumme/)
    expect(inst.installedPath()).toBeNull()
  })

  it('nicht unterstützte Plattform: klare Meldung, kein Download', async () => {
    const inst = new TestChromeInstaller({ rootDir: join(work, 'none2'), platform: null })
    expect(inst.status().state).toBe('unsupported')
    await expect(inst.ensure()).rejects.toThrow(/Eingebaut/)
  })
})
