// Chrome-Erweiterung: Protokoll, Kopplung (Token), Host-Programm, Rechte im Manifest, Live-Sitzungen.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ALRAUNE_EXTENSION_ID, BRIDGE_MAX_MESSAGE, BRIDGE_PROTOCOL_VERSION, NATIVE_HOST_NAME, extensionIdFromKey, parseFromExtension, sessionsForProtocol, type LiveBrowserSession } from '../src/shared/extension-bridge'
import {
  BRIDGE_CONFIG_FILE,
  assertOwnPrivateDir,
  bridgeSocketPath,
  createBridgeHandlers,
  ensureBridgeConfig,
  hostInstalled,
  installNativeHost,
  launcherScript,
  nativeHostManifest,
  startBridgeServer,
  type BridgeServer
} from '../src/main/browser/extension-bridge'
import { clearLive, endLive, listLive, updateLive } from '../src/main/browser/live'
// @ts-expect-error reines JS der Erweiterung
import { HOST_NAME, PROTOCOL, badgeFor, groupPlan, hostErrorReason, metaLine, orderSessions, relTime, statusPill, tabMarkerFromUrl } from '../extensions/chrome/lib.js'
// @ts-expect-error reines CommonJS des Hosts
import hostLib from '../extensions/native-host/alraune-bridge-host.cjs'
import { stubChromeI18n } from './extension-i18n'

// Texte der Erweiterung wie in einem deutschen Chrome (_locales/de)
stubChromeI18n('de')

const ROOT = join(__dirname, '..')
const HOST = join(ROOT, 'extensions/native-host/alraune-bridge-host.cjs')
const manifest = JSON.parse(readFileSync(join(ROOT, 'extensions/chrome/manifest.json'), 'utf8'))

function session(p: Partial<LiveBrowserSession> = {}): LiveBrowserSession {
  return {
    key: 'thr_1',
    threadId: 'thr_1',
    projectId: 'prj_1',
    threadTitle: 'Login testen',
    projectName: 'shop',
    harness: 'Claude Code',
    running: true,
    engine: 'chrome-profile',
    chromeWindowId: 7,
    step: 'Klickt auf „Weiter“',
    url: 'http://localhost:5173/login',
    title: 'Login',
    steps: [],
    thumbnails: [],
    updatedAt: new Date().toISOString(),
    ...p
  }
}

describe('Manifest und Erweiterungs-ID', () => {
  it('ID ergibt sich aus dem öffentlichen Schlüssel (wie Chrome sie bildet)', async () => {
    const id = await extensionIdFromKey(manifest.key, (d) => createHash('sha256').update(d).digest())
    expect(id).toBe(ALRAUNE_EXTENSION_ID)
  })

  it('verlangt nur die vier nötigen Rechte – keine Seitenzugriffe, keine Inhaltsskripte', () => {
    expect(manifest.manifest_version).toBe(3)
    expect([...manifest.permissions].sort()).toEqual(['nativeMessaging', 'sidePanel', 'tabGroups', 'tabs'])
    for (const k of ['host_permissions', 'optional_permissions', 'optional_host_permissions', 'content_scripts', 'externally_connectable', 'web_accessible_resources'])
      expect(manifest[k], k).toBeUndefined()
    expect(manifest.content_security_policy).toBeUndefined() // Standard-CSP: nur eigene Skripte
  })

  it('alle im Manifest genannten Dateien gibt es', () => {
    const files = [manifest.background.service_worker, manifest.side_panel.default_path, manifest.action.default_popup, ...Object.values(manifest.icons ?? {}), ...Object.values(manifest.action.default_icon)]
    for (const f of files) expect(existsSync(join(ROOT, 'extensions/chrome', String(f))), String(f)).toBe(true)
  })

  it('Konstanten in Erweiterung, Host und Alraune stimmen überein', () => {
    expect(HOST_NAME).toBe(NATIVE_HOST_NAME)
    expect(PROTOCOL).toBe(BRIDGE_PROTOCOL_VERSION)
    expect(readFileSync(HOST, 'utf8')).toContain(`const MAX = ${BRIDGE_MAX_MESSAGE.toLocaleString('en').replace(/,/g, '_')}`)
  })

  it('Host-Manifest erlaubt genau diese Erweiterung', () => {
    const m = nativeHostManifest('/x/launcher')
    expect(m.name).toBe(NATIVE_HOST_NAME)
    expect(m.type).toBe('stdio')
    expect(m.allowed_origins).toEqual([`chrome-extension://${ALRAUNE_EXTENSION_ID}/`])
  })
})

describe('Protokoll', () => {
  it('nimmt nur bekannte, gültige Nachrichten an', () => {
    expect(parseFromExtension({ type: 'stop', id: '1', key: 'thr_1' })).toEqual({ type: 'stop', id: '1', key: 'thr_1' })
    expect(parseFromExtension({ type: 'message', id: '1', threadId: 't', text: 'hallo' })).toMatchObject({ type: 'message', text: 'hallo' })
    expect(parseFromExtension({ type: 'message', id: '1', threadId: 't', text: '' })).toBeNull()
    expect(parseFromExtension({ type: 'message', id: '1', threadId: 't', text: 'x'.repeat(5000) })).toBeNull()
    expect(parseFromExtension({ type: 'stop', key: 'thr_1' })).toBeNull() // ohne id
    expect(parseFromExtension({ type: 'evaluate', id: '1', code: 'x' })).toBeNull()
    expect(parseFromExtension({ type: 'open', id: '1', url: 'https://x' })).toBeNull()
    expect(parseFromExtension(null)).toBeNull()
    expect(parseFromExtension('stop')).toBeNull()
  })

  it('Host verpackt und entpackt Native-Messaging-Nachrichten (4 Byte Länge, little endian)', () => {
    const buf = hostLib.encodeNative({ type: 'x', n: 'ä' })
    expect(buf.readUInt32LE(0)).toBe(buf.length - 4)
    const got: unknown[] = []
    const feed = hostLib.nativeDecoder((m: unknown) => got.push(m), () => {})
    feed(buf.subarray(0, 3))
    feed(Buffer.concat([buf.subarray(3), hostLib.encodeNative({ type: 'y' })]))
    expect(got).toEqual([{ type: 'x', n: 'ä' }, { type: 'y' }])
  })

  it('Host verwirft zu große Nachrichten', () => {
    const errs: unknown[] = []
    const feed = hostLib.nativeDecoder(() => {}, (e: unknown) => errs.push(e))
    const head = Buffer.alloc(4)
    head.writeUInt32LE(50_000_000, 0)
    feed(head)
    expect(errs).toHaveLength(1)
  })
})

describe('Kopplung und Socket', () => {
  let dir: string
  let server: BridgeServer | null = null
  const calls: string[] = []
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'alr-bridge-'))
    calls.length = 0
  })
  afterEach(async () => {
    await server?.close()
    server = null
    rmSync(dir, { recursive: true, force: true })
  })

  const start = async () => {
    const config = ensureBridgeConfig(dir)
    server = await startBridgeServer({
      config,
      appName: 'Alraune',
      appVersion: '9.9.9',
      handlers: {
        list: () => [session()],
        stop: (k) => void calls.push(`stop:${k}`),
        focus: (k) => (calls.push(`focus:${k}`), true),
        message: (t, x) => {
          if (t !== 'thr_1') throw new Error('Kein Browser-Lauf zu diesem Thread')
          calls.push(`message:${t}:${x}`)
        }
      }
    })
    return config
  }

  /** Verbindet sich, schickt Zeilen, sammelt Antworten bis zum Schluss oder Zeitablauf. */
  const talk = (socket: string, lines: unknown[], wait = 300) =>
    new Promise<{ msgs: Record<string, unknown>[]; closed: boolean }>((resolve) => {
      const msgs: Record<string, unknown>[] = []
      let closed = false
      let buf = ''
      const s = createConnection(socket)
      s.setEncoding('utf8')
      s.on('connect', () => {
        for (const l of lines) s.write(JSON.stringify(l) + '\n')
      })
      s.on('data', (d: string) => {
        buf += d
        let i
        while ((i = buf.indexOf('\n')) >= 0) {
          msgs.push(JSON.parse(buf.slice(0, i)))
          buf = buf.slice(i + 1)
        }
      })
      s.on('close', () => (closed = true))
      s.on('error', () => (closed = true))
      setTimeout(() => {
        s.destroy()
        resolve({ msgs, closed })
      }, wait)
    })

  it('Kopplungsdatei, Ordner und Socket sind nur für den Nutzer zugänglich', async () => {
    const c = await start()
    expect(statSync(join(dir, BRIDGE_CONFIG_FILE)).mode & 0o777).toBe(0o600)
    expect(statSync(c.socket).mode & 0o777).toBe(0o600)
    expect(statSync(join(c.socket, '..')).mode & 0o777).toBe(0o700)
    expect(c.token).toMatch(/^[0-9a-f]{64}$/)
    // dasselbe Token beim nächsten Start
    expect(ensureBridgeConfig(dir).token).toBe(c.token)
  })

  it('falsches oder fehlendes Token: Verbindung wird getrennt, keine Daten', async () => {
    const c = await start()
    const wrong = await talk(c.socket, [{ type: 'hello', token: 'a'.repeat(64), extensionVersion: '1', protocol: 1 }])
    expect(wrong.msgs).toEqual([])
    expect(wrong.closed).toBe(true)
    const none = await talk(c.socket, [{ type: 'stop', id: '1', key: 'thr_1' }])
    expect(none.msgs).toEqual([])
    expect(none.closed).toBe(true)
    expect(calls).toEqual([])
    expect(server!.clients()).toBe(0)
  })

  it('richtiges Token: welcome und Sitzungen, dann Stopp/Fokus/Nachricht', async () => {
    const c = await start()
    const r = await talk(c.socket, [
      { type: 'hello', token: c.token, extensionVersion: '0.1.0', protocol: 1 },
      { type: 'stop', id: 'a', key: 'thr_1' },
      { type: 'focus', id: 'b', key: 'thr_1' },
      { type: 'message', id: 'c', threadId: 'thr_1', text: 'Nimm den zweiten Button' },
      { type: 'message', id: 'd', threadId: 'thr_x', text: 'hallo' },
      { type: 'evaluate', id: 'e', code: 'alert(1)' }
    ])
    expect(r.msgs[0]).toMatchObject({ type: 'welcome', app: 'Alraune', appVersion: '9.9.9', protocol: BRIDGE_PROTOCOL_VERSION })
    expect(r.msgs[1]).toMatchObject({ type: 'sessions', sessions: [{ key: 'thr_1', threadTitle: 'Login testen' }] })
    const results = Object.fromEntries(r.msgs.filter((m) => m.type === 'result').map((m) => [m.id, m]))
    expect(results.a).toMatchObject({ ok: true })
    expect(results.b).toMatchObject({ ok: true })
    expect(results.c).toMatchObject({ ok: true })
    expect(results.d).toMatchObject({ ok: false, error: 'Kein Browser-Lauf zu diesem Thread' })
    expect(results.e).toBeUndefined()
    expect(calls).toEqual(['stop:thr_1', 'focus:thr_1', 'message:thr_1:Nimm den zweiten Button'])
  })

  it('zu lange Socket-Pfade weichen in einen eigenen Ordner im Temp-Ordner aus', () => {
    expect(bridgeSocketPath('/kurz')).toBe('/kurz/run/bridge.sock')
    const long = bridgeSocketPath('/' + 'x'.repeat(120))
    expect(long.startsWith(join(tmpdir(), 'alraune-'))).toBe(true)
    expect(Buffer.byteLength(long)).toBeLessThan(100)
  })

  it('Host-Programm: setzt das Token selbst ein, ignoriert das der Erweiterung, meldet den Status', async () => {
    const c = await start()
    const child = spawn(process.execPath, [HOST], { env: { ...process.env, ALRAUNE_BRIDGE_CONFIG: join(dir, BRIDGE_CONFIG_FILE) }, stdio: ['pipe', 'pipe', 'ignore'] })
    const got: Record<string, unknown>[] = []
    child.stdout.on('data', hostLib.nativeDecoder((m: Record<string, unknown>) => got.push(m), () => {}))
    // die Erweiterung schickt ein falsches Token mit – der Host ersetzt es durch das aus der Kopplungsdatei
    child.stdin.write(hostLib.encodeNative({ type: 'hello', token: 'gefaelscht', extensionVersion: '0.1.0', protocol: 1 }))
    child.stdin.write(hostLib.encodeNative({ type: 'focus', id: 'f', key: 'thr_1' }))
    await new Promise((r) => setTimeout(r, 600))
    child.stdin.end()
    await new Promise((r) => child.on('exit', r))
    expect(got.find((m) => m.type === 'status')).toMatchObject({ app: true })
    expect(got.find((m) => m.type === 'welcome')).toBeTruthy()
    expect(got.find((m) => m.type === 'result')).toMatchObject({ id: 'f', ok: true })
    expect(calls).toEqual(['focus:thr_1'])
  })

  it('Host-Programm ohne Kopplung oder ohne laufende App meldet das, statt abzustürzen', async () => {
    const child = spawn(process.execPath, [HOST], { env: { ...process.env, ALRAUNE_BRIDGE_CONFIG: join(dir, 'fehlt.json') }, stdio: ['pipe', 'pipe', 'ignore'] })
    const got: Record<string, unknown>[] = []
    child.stdout.on('data', hostLib.nativeDecoder((m: Record<string, unknown>) => got.push(m), () => {}))
    await new Promise((r) => setTimeout(r, 300))
    child.stdin.end()
    await new Promise((r) => child.on('exit', r))
    expect(got[0]).toEqual({ type: 'status', app: false, reason: 'not-configured' })

    ensureBridgeConfig(dir) // gekoppelt, App läuft aber nicht
    const c2 = spawn(process.execPath, [HOST], { env: { ...process.env, ALRAUNE_BRIDGE_CONFIG: join(dir, BRIDGE_CONFIG_FILE) }, stdio: ['pipe', 'pipe', 'ignore'] })
    const got2: Record<string, unknown>[] = []
    c2.stdout.on('data', hostLib.nativeDecoder((m: Record<string, unknown>) => got2.push(m), () => {}))
    await new Promise((r) => setTimeout(r, 300))
    c2.stdin.end()
    await new Promise((r) => c2.on('exit', r))
    expect(got2[0]).toEqual({ type: 'status', app: false, reason: 'not-running' })
  })

  it('Einrichten legt Start-Skript, Host-Manifeste und die Erweiterungs-Kopie an', () => {
    const hostDirs = [join(dir, 'chrome-a', 'NativeMessagingHosts'), join(dir, 'chrome-b', 'NativeMessagingHosts')]
    expect(hostInstalled(dir, hostDirs)).toBe(false)
    const r = installNativeHost({ dataDir: dir, execPath: process.execPath, hostSource: HOST, extensionSource: join(ROOT, 'extensions/chrome'), hostDirs })
    expect(r.manifests).toHaveLength(2)
    const m = JSON.parse(readFileSync(r.manifests[0], 'utf8'))
    expect(m.path).toBe(join(dir, 'native-host', 'alraune-bridge-host'))
    expect(m.allowed_origins).toEqual([`chrome-extension://${ALRAUNE_EXTENSION_ID}/`])
    expect(statSync(m.path).mode & 0o777).toBe(0o700)
    expect(readFileSync(m.path, 'utf8')).toContain('ELECTRON_RUN_AS_NODE=1 exec')
    expect(existsSync(join(r.extensionDir, 'manifest.json'))).toBe(true)
    expect(hostInstalled(dir, hostDirs)).toBe(true)
  })

  it('fremder oder verlinkter Socket-Ordner wird abgelehnt', () => {
    const real = join(dir, 'echt')
    mkdirSync(real)
    symlinkSync(real, join(dir, 'link'))
    expect(() => assertOwnPrivateDir(real)).not.toThrow()
    expect(() => assertOwnPrivateDir(join(dir, 'link'))).toThrow(/kein eigener Ordner/)
  })

  it('Start-Skript quotet Pfade mit Leerzeichen und Hochkommas', () => {
    const s = launcherScript("/Applications/Al raune.app/x", "/a/b's/host.cjs", '/c/cfg.json')
    expect(s).toContain("exec '/Applications/Al raune.app/x' '/a/b'\\''s/host.cjs'")
  })
})

describe('Handler der Brücke', () => {
  const make = (over: Partial<Parameters<typeof createBridgeHandlers>[0]> = {}) => {
    const log: string[] = []
    const h = createBridgeHandlers({
      listLive: () => [session()],
      getThread: () => ({ status: 'stopped', title: 'Neuer Titel' }),
      stopThread: async (id) => void log.push(`stopThread:${id}`),
      sendToThread: async (id, t) => void log.push(`send:${id}:${t}`),
      closeWindow: (k) => void log.push(`close:${k}`),
      focusWindow: () => true,
      ...over
    })
    return { h, log }
  }

  it('Liste nimmt Zustand und Titel aus dem Thread', () => {
    expect(make().h.list()[0]).toMatchObject({ running: false, threadTitle: 'Neuer Titel' })
  })

  it('Nachricht nur an Threads mit Browser-Lauf', async () => {
    const { h, log } = make()
    await h.message('thr_1', 'hallo')
    await expect(h.message('thr_anders', 'hallo')).rejects.toThrow('Kein Browser-Lauf zu diesem Thread')
    expect(log).toEqual(['send:thr_1:hallo'])
  })

  it('Stopp hält den Thread an und schließt das Fenster; ein Fehler kommt bei der Erweiterung an', async () => {
    const ok = make()
    await ok.h.stop('thr_1')
    expect(ok.log).toEqual(['stopThread:thr_1', 'close:thr_1'])
    const bad = make({ stopThread: async () => Promise.reject(new Error('Thread gesperrt')) })
    await expect(bad.h.stop('thr_1')).rejects.toThrow('Thread gesperrt')
    expect(bad.log).toEqual(['close:thr_1'])
  })
})

describe('Live-Sitzungen', () => {
  beforeEach(() => clearLive())
  const base = () => {
    const { key: _k, steps: _s, thumbnails: _t, updatedAt: _u, ...rest } = session()
    return rest
  }

  it('hängt Schritte an (höchstens 20) und behält 4 Vorschaubilder', () => {
    for (let i = 0; i < 25; i++) updateLive('k', base, { addStep: { action: 'click', text: `Schritt ${i}` } })
    for (let i = 0; i < 6; i++) updateLive('k', base, { addThumbnail: `data:image/jpeg;base64,${i}` })
    const [s] = listLive()
    expect(s.steps).toHaveLength(20)
    expect(s.steps.at(-1)!.text).toBe('Schritt 24')
    expect(s.step).toBe('Schritt 24')
    expect(s.thumbnails).toEqual(['2', '3', '4', '5'].map((n) => `data:image/jpeg;base64,${n}`))
    endLive('k')
    expect(listLive()).toEqual([])
  })
})

describe('Erweiterung: Hilfsfunktionen', () => {
  it('Tab-Gruppe: nur Tabs, die noch nicht in unserer Gruppe sind', () => {
    expect(groupPlan([{ id: 1, groupId: -1 }, { id: 2, groupId: -1 }], null)).toEqual({ tabIds: [1, 2], groupId: null })
    expect(groupPlan([{ id: 1, groupId: 5 }, { id: 2, groupId: -1 }], 5)).toEqual({ tabIds: [2], groupId: 5 })
    expect(groupPlan([{ id: 1, groupId: 5 }], 5)).toBeNull()
    // Tab-Modus: nur eigene Tabs, nie fremde Tabs im selben Fenster
    expect(groupPlan([{ id: 1, groupId: -1 }, { id: 2, groupId: -1 }, { id: 3, groupId: -1 }], null, new Set([2]))).toEqual({ tabIds: [2], groupId: null })
    expect(groupPlan([{ id: 1, groupId: -1 }], null, new Set())).toBeNull()
    expect(tabMarkerFromUrl('about:blank#alraune-0123456789abcdef01')).toBe('alraune-0123456789abcdef01')
    expect(tabMarkerFromUrl('https://x.test/#alraune-0123456789abcdef01')).toBeNull()
    expect(tabMarkerFromUrl(undefined)).toBeNull()
  })
  it('alte Erweiterung (Protokoll 1) bekommt im Tab-Modus keine Fenster-ID – sie würde das ganze Fenster gruppieren', () => {
    const tab = session({ key: 'a', chromeWindowId: 3, chromeTabMarker: 'alraune-00112233445566778899' })
    const own = session({ key: 'b', chromeWindowId: 4, chromeOwnWindow: true })
    expect(sessionsForProtocol([tab, own], 1).map((s) => s.chromeWindowId)).toEqual([null, 4])
    expect(sessionsForProtocol([tab, own], 2).map((s) => s.chromeWindowId)).toEqual([3, 4])
  })

  it('Abzeichen zählt arbeitende Agenten, leer ohne Verbindung', () => {
    expect(badgeFor([session(), session({ key: 'b', running: false })], true).text).toBe('1')
    expect(badgeFor([session(), session({ key: 'b' })], true).title).toBe('Alraune – 2 Agenten arbeiten')
    expect(badgeFor([session()], false).text).toBe('')
  })

  it('Status und Fehlertexte', () => {
    expect(hostErrorReason('Specified native messaging host not found.')).toBe('host-missing')
    expect(hostErrorReason('Access to the specified native messaging host is forbidden.')).toBe('host-missing')
    expect(hostErrorReason('Native host has exited.')).toBe('host-exited')
    expect(statusPill({ app: true })).toEqual({ state: 'connected', text: 'Verbunden' })
    expect(statusPill({ app: false, reason: 'host-missing' }).state).toBe('setup')
    expect(statusPill({ app: false, reason: 'not-running' })).toEqual({ state: 'off', text: 'Alraune ist zu' })
  })

  it('Zeile, Zeit, Reihenfolge', () => {
    expect(metaLine(session())).toBe('Claude Code · shop · Chrome-Profil')
    const now = Date.parse('2026-12-21T12:00:00Z')
    expect(relTime('2026-12-21T11:59:58Z', now)).toBe('jetzt')
    expect(relTime('2026-12-21T11:59:30Z', now)).toBe('vor 30 s')
    expect(relTime('2026-12-21T11:50:00Z', now)).toBe('vor 10 min')
    const a = session({ key: 'a', chromeWindowId: 1, running: false })
    const b = session({ key: 'b', chromeWindowId: 2 })
    expect(orderSessions([b, a], 1).map((s: LiveBrowserSession) => s.key)).toEqual(['a', 'b'])
    expect(orderSessions([a, b], 9).map((s: LiveBrowserSession) => s.key)).toEqual(['b', 'a'])
  })
})
