// Erweiterung für alle Nutzer: Host-Manifest-Orte je Browser und Betriebssystem, Windows (Registry, .bat, benannte Pipe),
// Store-ID in allowed_origins, und ein echter Durchlauf mit Leerzeichen und Umlauten im Pfad. Nur temporäre Ordner.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ALRAUNE_EXTENSION_ID, NATIVE_HOST_NAME, allowedExtensionIds, compareVersions, extensionReloadNeeded, isExtensionId } from '../src/shared/extension-bridge'
import {
  BRIDGE_CONFIG_FILE,
  EXTENSION_LOCATION_FILE,
  REGISTRY_RECORD_FILE,
  bridgeProof,
  bridgeSocketPath,
  createBridgeHandlers,
  ensureBridgeConfig,
  hostInstalled,
  installNativeHost,
  isPipePath,
  launcherPath,
  launcherScript,
  nativeHostManifest,
  refreshNativeHost,
  startBridgeServer,
  windowsManifestPath,
  type RegRunner
} from '../src/main/browser/extension-bridge'
import { browserHostTargets, regAddArgs } from '../src/main/browser/native-host-targets'
// @ts-expect-error reines CommonJS des Hosts
import hostLib from '../extensions/native-host/alraune-bridge-host.cjs'

const ROOT = join(__dirname, '..')
const HOST = join(ROOT, 'extensions/native-host/alraune-bridge-host.cjs')
const EXT = join(ROOT, 'extensions/chrome')
const STORE_ID = 'abcdefghijklmnopabcdefghijklmnop'

let base = ''
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'alraune-host-'))
})
afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

/** Registry im Speicher, verhält sich wie reg.exe add (failKeys: dieser Schlüssel lässt sich nicht setzen). */
function fakeReg(failKeys: string[] = []): { reg: RegRunner; keys: Map<string, string> } {
  const keys = new Map<string, string>()
  const reg: RegRunner = (args) => {
    const [cmd, key] = args
    if (cmd !== 'add' || failKeys.includes(key)) throw new Error('Zugriff verweigert')
    keys.set(key, args[args.indexOf('/d') + 1])
  }
  return { reg, keys }
}

describe('Host-Manifest-Orte', () => {
  it('macOS: Chrome samt Kanälen, Chromium, Edge, Brave, Vivaldi, Arc', () => {
    const t = browserHostTargets('darwin', '/Users/jörg müller')
    const dir = (id: string) => t.find((x) => x.id === id)?.dir
    const as = '/Users/jörg müller/Library/Application Support'
    expect(dir('chrome')).toBe(`${as}/Google/Chrome/NativeMessagingHosts`)
    expect(dir('chrome-beta')).toBe(`${as}/Google/Chrome Beta/NativeMessagingHosts`)
    expect(dir('chrome-canary')).toBe(`${as}/Google/Chrome Canary/NativeMessagingHosts`)
    expect(dir('chromium')).toBe(`${as}/Chromium/NativeMessagingHosts`)
    expect(dir('edge')).toBe(`${as}/Microsoft Edge/NativeMessagingHosts`)
    expect(dir('brave')).toBe(`${as}/BraveSoftware/Brave-Browser/NativeMessagingHosts`)
    expect(dir('vivaldi')).toBe(`${as}/Vivaldi/NativeMessagingHosts`)
    expect(dir('arc')).toBe(`${as}/Arc/User Data/NativeMessagingHosts`)
    expect(t[0].id).toBe('chrome')
  })

  it('Linux: ~/.config/<browser>/NativeMessagingHosts, ohne Canary und Arc', () => {
    const t = browserHostTargets('linux', '/home/a')
    expect(t.find((x) => x.id === 'chrome')?.dir).toBe('/home/a/.config/google-chrome/NativeMessagingHosts')
    expect(t.find((x) => x.id === 'chrome-dev')?.dir).toBe('/home/a/.config/google-chrome-unstable/NativeMessagingHosts')
    expect(t.find((x) => x.id === 'brave')?.dir).toBe('/home/a/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts')
    expect(t.find((x) => x.id === 'arc')).toBeUndefined()
    expect(t.find((x) => x.id === 'chrome-canary')).toBeUndefined()
  })

  it('Windows: Registry-Schlüssel unter HKCU, kein Ordner', () => {
    const t = browserHostTargets('win32', 'C:\\Users\\a')
    expect(t.map((x) => x.registryKey)).toEqual([
      `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
      `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
      `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`
    ])
    expect(t.every((x) => !x.dir)).toBe(true)
    expect(regAddArgs(t[0].registryKey!, 'C:\\x.json')).toEqual(['add', t[0].registryKey, '/ve', '/t', 'REG_SZ', '/d', 'C:\\x.json', '/f'])
  })

})

describe('Store-ID', () => {
  it('allowed_origins: entpackte Erweiterung immer, Store-ID nur wenn gültig', () => {
    expect(allowedExtensionIds(null)).toEqual([ALRAUNE_EXTENSION_ID])
    expect(allowedExtensionIds('kaputt')).toEqual([ALRAUNE_EXTENSION_ID])
    expect(allowedExtensionIds(ALRAUNE_EXTENSION_ID)).toEqual([ALRAUNE_EXTENSION_ID])
    expect(nativeHostManifest('/x', STORE_ID).allowed_origins).toEqual([`chrome-extension://${ALRAUNE_EXTENSION_ID}/`, `chrome-extension://${STORE_ID}/`])
    expect(isExtensionId(STORE_ID)).toBe(true)
    expect(isExtensionId('ABCDEFGHIJKLMNOPABCDEFGHIJKLMNOP')).toBe(false)
  })
})

describe('Windows', () => {
  it('benannte Pipe je Datenordner statt Unix-Socket', () => {
    const p = bridgeSocketPath('C:\\Users\\Jörg Müller\\AppData\\Roaming\\Alraune', 'win32')
    expect(p).toMatch(/^\\\\\.\\pipe\\alraune-[0-9a-f]{16}$/)
    expect(isPipePath(p)).toBe(true)
    expect(bridgeSocketPath('c:\\users\\jörg müller\\appdata\\roaming\\alraune', 'win32')).toBe(p)
    expect(bridgeSocketPath('C:\\Users\\b\\AppData\\Roaming\\Alraune', 'win32')).not.toBe(p)
    expect(isPipePath('/tmp/x.sock')).toBe(false)
  })

  it('.bat-Start-Skript: CRLF, UTF-8, Datenpfade über %~dp0 (Umlaute im Nutzerordner), % verdoppelt', () => {
    const s = launcherScript('C:\\Users\\Jörg Müller\\AppData\\Local\\Programs\\100% Alraune\\Alraune.exe', 'C:\\Users\\Jörg Müller\\x\\native-host\\alraune-bridge-host.cjs', 'C:\\Users\\Jörg Müller\\x\\extension-bridge.json', 'win32')
    expect(s.split('\r\n')).toEqual([
      '@echo off',
      'chcp 65001 >nul',
      expect.stringMatching(/^rem [\x20-\x7e]+$/),
      'set "ALRAUNE_BRIDGE_CONFIG=%~dp0..\\extension-bridge.json"',
      'set "ELECTRON_RUN_AS_NODE=1"',
      '"C:\\Users\\Jörg Müller\\AppData\\Local\\Programs\\100%% Alraune\\Alraune.exe" "%~dp0alraune-bridge-host.cjs" %*',
      ''
    ])
  })

  it('Einrichten setzt die Schlüssel und merkt sie sich; nach dem Umzug biegt das Auffrischen genau diese um', () => {
    const keys = browserHostTargets('win32', 'C:\\Users\\a').map((t) => t.registryKey!)
    const { reg, keys: regKeys } = fakeReg()
    const oldData = join(base, 'leitstand')
    const o = { execPath: 'C:\\Alraune\\Alraune.exe', hostSource: HOST, extensionSource: EXT, hostDirs: [], registryKeys: keys, platform: 'win32' as const, reg }
    expect(hostInstalled(oldData, [], o)).toBe(false)
    const r = installNativeHost({ ...o, dataDir: oldData })
    expect(r.manifests).toEqual([windowsManifestPath(oldData), ...keys])
    for (const k of keys) expect(regKeys.get(k)).toBe(windowsManifestPath(oldData))
    const m = JSON.parse(readFileSync(windowsManifestPath(oldData), 'utf8'))
    expect(m.path).toBe(launcherPath(oldData, 'win32'))
    expect(m.path.endsWith('.bat')).toBe(true)
    expect(readFileSync(m.path, 'utf8')).toContain('\r\n')
    expect(JSON.parse(readFileSync(join(oldData, 'native-host', REGISTRY_RECORD_FILE), 'utf8'))).toEqual({ manifest: windowsManifestPath(oldData), keys })
    expect(hostInstalled(oldData, [], o)).toBe(true)

    // Umzug: der Datenordner wird kopiert (samt Kopplung und Aufzeichnung); ein Schlüssel lässt sich gerade nicht setzen
    const newData = join(base, 'Alraune')
    mkdirSync(join(newData, 'native-host'), { recursive: true })
    writeFileSync(join(newData, BRIDGE_CONFIG_FILE), readFileSync(join(oldData, BRIDGE_CONFIG_FILE)))
    writeFileSync(join(newData, 'native-host', REGISTRY_RECORD_FILE), readFileSync(join(oldData, 'native-host', REGISTRY_RECORD_FILE)))
    const flaky = fakeReg([keys[1]])
    const written = refreshNativeHost({ ...o, reg: flaky.reg, dataDir: newData })
    expect(written).toEqual([windowsManifestPath(newData), keys[0], keys[2]])
    expect(flaky.keys.get(keys[0])).toBe(windowsManifestPath(newData))
    expect(hostInstalled(newData, [], o)).toBe(true)
    // zweiter Start: nichts mehr zu tun
    expect(refreshNativeHost({ ...o, reg: flaky.reg, dataDir: newData })).toEqual([])
    // Kopplung zeigt auf eine Pipe des neuen Ordners
    expect(JSON.parse(readFileSync(join(newData, BRIDGE_CONFIG_FILE), 'utf8')).socket).toBe(bridgeSocketPath(newData))
  })

  it('Einrichten bricht ab, wenn kein Schlüssel gesetzt werden kann (Meldung beim Klick)', () => {
    const keys = browserHostTargets('win32', 'C:\\Users\\a').map((t) => t.registryKey!)
    const { reg } = fakeReg(keys)
    expect(() => installNativeHost({ dataDir: join(base, 'x'), execPath: 'C:\\A.exe', hostSource: HOST, extensionSource: EXT, hostDirs: [], registryKeys: keys, platform: 'win32', reg })).toThrow(/Zugriff verweigert/)
  })
})

describe('Kopie der Erweiterung', () => {
  it('merkt sich ihren Datenordner; Alraune erkennt alte Ordner und alte Versionen', () => {
    const dataDir = join(base, 'Alraune')
    installNativeHost({ dataDir, execPath: process.execPath, hostSource: HOST, extensionSource: EXT, hostDirs: [] })
    expect(JSON.parse(readFileSync(join(dataDir, 'chrome-extension', EXTENSION_LOCATION_FILE), 'utf8'))).toEqual({ dataDir })
    const base0 = { connected: true, dataDir, shippedVersion: '0.3.0' }
    expect(extensionReloadNeeded({ ...base0, location: dataDir, version: '0.3.0' })).toBe(null)
    expect(extensionReloadNeeded({ ...base0, location: join(base, 'leitstand'), version: '0.3.0' })).toEqual({ reason: 'other-folder', from: join(base, 'leitstand') })
    // Kopie von vor dem Umzug: ohne Herkunftsdatei, aber ältere Version
    expect(extensionReloadNeeded({ ...base0, location: null, version: '0.2.0' })).toEqual({ reason: 'outdated', from: null })
    expect(extensionReloadNeeded({ ...base0, connected: false, location: null, version: '0.2.0' })).toBe(null)
    expect(compareVersions('0.10.0', '0.9.1')).toBeGreaterThan(0)
  })
})

describe('Echter Durchlauf mit Leerzeichen, Umlauten und Hochkomma im Pfad', () => {
  it.skipIf(process.platform === 'win32')('Start-Skript startet den Host, der sich mit dem Token bei Alraune anmeldet', async () => {
    const dataDir = join(base, "Jörg Müller's Daten", 'Alraune')
    const hostDirs = [join(base, 'Programme', 'Google', 'Chrome Beta', 'NativeMessagingHosts')]
    const r = installNativeHost({ dataDir, execPath: process.execPath, hostSource: HOST, extensionSource: EXT, hostDirs })
    const launcher = JSON.parse(readFileSync(r.manifests[0], 'utf8')).path as string
    expect(launcher).toBe(join(dataDir, 'native-host', 'alraune-bridge-host'))
    const config = ensureBridgeConfig(dataDir)
    const calls: string[] = []
    const server = await startBridgeServer({
      config,
      appName: 'Alraune',
      appVersion: '9.9.9',
      handlers: createBridgeHandlers({
        listLive: () => [],
        getThread: () => null,
        stopThread: async () => undefined,
        sendToThread: async () => undefined,
        closeWindow: () => undefined,
        focusWindow: (k) => (calls.push(k), true)
      })
    })
    try {
      // so startet Chrome den Host: das Programm aus „path“, Ursprung als Argument
      const child = spawn(launcher, [`chrome-extension://${ALRAUNE_EXTENSION_ID}/`], { stdio: ['pipe', 'pipe', 'pipe'] })
      const got: Record<string, unknown>[] = []
      child.stdout.on('data', hostLib.nativeDecoder((m: Record<string, unknown>) => got.push(m), () => {}))
      // Nachricht vor hello (die Erweiterung liest erst ihre Herkunftsdatei): muss warten, bis hello raus ist
      child.stdin.write(hostLib.encodeNative({ type: 'focus', id: 'f', key: 'thr_ü' }))
      await new Promise((res) => setTimeout(res, 300))
      child.stdin.write(hostLib.encodeNative({ type: 'hello', extensionVersion: '0.3.0', protocol: 2, location: dataDir }))
      const until = Date.now() + 8000
      while (!got.some((m) => m.type === 'result') && Date.now() < until) await new Promise((res) => setTimeout(res, 50))
      child.stdin.end()
      await new Promise((res) => child.on('exit', res))
      expect(got.find((m) => m.type === 'welcome')).toMatchObject({ app: 'Alraune' })
      expect(got.find((m) => m.type === 'result')).toMatchObject({ id: 'f', ok: true })
      expect(calls).toEqual(['thr_ü'])
    } finally {
      await server.close()
    }
  })

  it.skipIf(process.platform === 'win32')('fremder Server am Socket (Pipe vorher angelegt) bekommt das Token nie', async () => {
    const dataDir = join(base, 'Alraune')
    const config = ensureBridgeConfig(dataDir)
    mkdirSync(join(dataDir, 'run'), { recursive: true, mode: 0o700 })
    const seen: string[] = []
    // gibt sich als Alraune aus, kennt das Token aber nicht
    const fake = createServer((sock) => {
      sock.setEncoding('utf8')
      sock.on('data', (d: string) => {
        seen.push(d)
        if (d.includes('"auth"')) sock.write(JSON.stringify({ type: 'auth', nonce: 'ab'.repeat(32), proof: 'cd'.repeat(32) }) + '\n')
      })
    })
    await new Promise<void>((res) => fake.listen(config.socket, res))
    try {
      const child = spawn(process.execPath, [HOST], { env: { ...process.env, ALRAUNE_BRIDGE_CONFIG: join(dataDir, BRIDGE_CONFIG_FILE) }, stdio: ['pipe', 'pipe', 'ignore'] })
      const got: Record<string, unknown>[] = []
      child.stdout.on('data', hostLib.nativeDecoder((m: Record<string, unknown>) => got.push(m), () => {}))
      child.stdin.write(hostLib.encodeNative({ type: 'hello', extensionVersion: '0.3.0', protocol: 2 }))
      child.stdin.write(hostLib.encodeNative({ type: 'message', id: 'm', threadId: 'thr_1', text: 'geheim' }))
      await new Promise((res) => setTimeout(res, 800))
      child.stdin.end()
      await new Promise((res) => child.on('exit', res))
      const all = seen.join('')
      expect(all).toContain('"auth"')
      expect(all).not.toContain(config.token)
      expect(all).not.toContain('hello')
      expect(all).not.toContain('geheim')
      expect(got.some((m) => m.type === 'status' && m.app === true)).toBe(false)
      expect(got.some((m) => m.type === 'auth')).toBe(false)
    } finally {
      await new Promise((res) => fake.close(res))
    }
  })

  it('Server: nach auth zählt nur der richtige Nachweis', async () => {
    const dataDir = join(base, 'Alraune')
    const config = ensureBridgeConfig(dataDir)
    const server = await startBridgeServer({
      config,
      appName: 'Alraune',
      appVersion: '9.9.9',
      handlers: createBridgeHandlers({ listLive: () => [], getThread: () => null, stopThread: async () => undefined, sendToThread: async () => undefined, closeWindow: () => undefined, focusWindow: () => true })
    })
    const attempt = (withProof: (appNonce: string) => string) =>
      new Promise<string[]>((resolve) => {
        const { createConnection } = require('node:net') as typeof import('node:net')
        const c = createConnection(config.socket)
        const lines: string[] = []
        const hostNonce = '12'.repeat(32)
        c.setEncoding('utf8')
        c.on('connect', () => c.write(JSON.stringify({ type: 'auth', nonce: hostNonce }) + '\n'))
        c.on('data', (d: string) => {
          for (const l of d.split('\n').filter(Boolean)) {
            lines.push(l)
            const m = JSON.parse(l)
            if (m.type === 'auth') {
              expect(m.proof).toBe(bridgeProof(config.token, 'app', hostNonce))
              c.write(JSON.stringify({ type: 'hello', proof: withProof(m.nonce), extensionVersion: '0.3.0', protocol: 2 }) + '\n')
            }
          }
        })
        c.on('close', () => resolve(lines))
        setTimeout(() => c.end(), 500)
      })
    try {
      const good = await attempt((n) => bridgeProof(config.token, 'host', n))
      expect(good.some((l) => l.includes('"welcome"'))).toBe(true)
      const bad = await attempt((n) => bridgeProof('falsch'.repeat(11), 'host', n))
      expect(bad.some((l) => l.includes('"welcome"'))).toBe(false)
      // Token im Klartext statt Nachweis nach auth: abgelehnt
      const raw = await attempt(() => config.token)
      expect(raw.some((l) => l.includes('"welcome"'))).toBe(false)
    } finally {
      await server.close()
    }
  })
})
