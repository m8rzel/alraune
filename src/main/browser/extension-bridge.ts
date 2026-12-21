// Verbindung zur optionalen Alraune-Chrome-Erweiterung (extensions/chrome). Ohne Electron, testbar; verdrahtet in ipc.ts.
//
// Alraune lauscht auf einem Unix-Socket im App-Datenordner (Ordner 0700, Socket 0600) – kein TCP-Port. Wer sich
// verbindet, muss als erste Zeile hello mit dem Kopplungs-Token schicken (extension-bridge.json, 0600); sonst wird
// die Verbindung nach kurzer Zeit getrennt. Das Token kennt nur das Host-Programm, das Chrome ausschließlich für die
// Erweiterung mit ALRAUNE_EXTENSION_ID startet (allowed_origins). Die Erweiterung darf nur: Sitzungen lesen, einen Lauf
// stoppen, ein Fenster nach vorn holen, dem Thread eine Nachricht schicken – wie der Nutzer in Alraune selbst.
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  ALRAUNE_EXTENSION_ID,
  BRIDGE_MAX_MESSAGE,
  BRIDGE_PROTOCOL_VERSION,
  sessionsForProtocol,
  NATIVE_HOST_NAME,
  parseFromExtension,
  type BridgeFromExtension,
  type BridgeToExtension,
  type LiveBrowserSession
} from '@shared/extension-bridge'
import { PRODUCT_NAME } from '@shared/brand'

export const BRIDGE_CONFIG_FILE = 'extension-bridge.json'
const HELLO_TIMEOUT_MS = 5_000

export interface BridgeConfig {
  socket: string
  token: string
}

/** Socket-Pfad: im Datenordner, außer der Pfad wird für Unix-Sockets zu lang (macOS: 104 Byte). */
export function bridgeSocketPath(dataDir: string): string {
  const inData = join(dataDir, 'run', 'bridge.sock')
  if (Buffer.byteLength(inData) < 100) return inData
  const h = createHash('sha256').update(dataDir).digest('hex').slice(0, 12)
  return join(tmpdir(), `alraune-${h}`, 'bridge.sock')
}

/** Liest die Kopplung oder legt sie an (Token zufällig, Datei nur für den Nutzer lesbar). */
export function ensureBridgeConfig(dataDir: string): BridgeConfig {
  const file = join(dataDir, BRIDGE_CONFIG_FILE)
  try {
    const c = JSON.parse(readFileSync(file, 'utf8')) as BridgeConfig
    if (typeof c.token === 'string' && c.token.length >= 32 && typeof c.socket === 'string') {
      const socket = bridgeSocketPath(dataDir)
      if (c.socket !== socket) writeConfig(file, { ...c, socket })
      return { token: c.token, socket }
    }
  } catch {
    /* neu anlegen */
  }
  const c: BridgeConfig = { socket: bridgeSocketPath(dataDir), token: randomBytes(32).toString('hex') }
  writeConfig(file, c)
  return c
}

export function readBridgeConfig(dataDir: string): BridgeConfig | null {
  try {
    const c = JSON.parse(readFileSync(join(dataDir, BRIDGE_CONFIG_FILE), 'utf8')) as BridgeConfig
    return typeof c.token === 'string' && typeof c.socket === 'string' ? c : null
  } catch {
    return null
  }
}

function writeConfig(file: string, c: BridgeConfig): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(c, null, 2), { mode: 0o600 })
  chmodSync(file, 0o600)
}

function tokenMatches(expected: string, got: unknown): boolean {
  if (typeof got !== 'string') return false
  const a = Buffer.from(expected)
  const b = Buffer.from(got)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Der Socket-Ordner muss uns gehören und darf kein Symlink sein (sonst könnte ein anderer Nutzer ihn vorbereitet haben). */
export function assertOwnPrivateDir(dir: string): void {
  const st = lstatSync(dir)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('Socket-Ordner ist kein eigener Ordner')
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error('Socket-Ordner gehört einem anderen Nutzer')
}

export interface BridgeHandlers {
  list: () => LiveBrowserSession[]
  stop: (key: string) => Promise<void> | void
  focus: (key: string) => boolean
  message: (threadId: string, text: string) => Promise<void> | void
}

export interface BridgeServer {
  /** Neue Sitzungsliste an alle verbundenen Erweiterungen schicken. */
  broadcast(): void
  clients(): number
  extensionVersion(): string | null
  lastSeenAt(): string | null
  close(): Promise<void>
}

export interface BridgeServerOptions {
  config: BridgeConfig
  handlers: BridgeHandlers
  appName: string
  appVersion: string
}

/** Startet den Socket-Server. Ein alter Socket (abgestürzte App) wird ersetzt. */
export async function startBridgeServer(opts: BridgeServerOptions): Promise<BridgeServer> {
  const { config, handlers } = opts
  const dir = dirname(config.socket)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  assertOwnPrivateDir(dir)
  chmodSync(dir, 0o700)
  rmSync(config.socket, { force: true })
  const authed = new Set<Socket>()
  let version: string | null = null
  let seen: string | null = null

  const write = (s: Socket, msg: BridgeToExtension) => {
    const line = JSON.stringify(msg)
    if (line.length <= BRIDGE_MAX_MESSAGE) s.write(line + '\n')
  }
  /** Protokoll je Verbindung (aus hello) */
  const protocols = new Map<Socket, number>()
  const sessionsMsg = (protocol: number): BridgeToExtension => {
    // Vorschaubilder kürzen, bis die Nachricht in das Native-Messaging-Limit passt
    let sessions = sessionsForProtocol(handlers.list(), protocol)
    let msg: BridgeToExtension = { type: 'sessions', sessions }
    while (JSON.stringify(msg).length > BRIDGE_MAX_MESSAGE && sessions.some((s) => s.thumbnails.length)) {
      sessions = sessions.map((s) => ({ ...s, thumbnails: s.thumbnails.slice(1) }))
      msg = { type: 'sessions', sessions }
    }
    return msg
  }

  const handle = async (s: Socket, m: BridgeFromExtension) => {
    if (m.type === 'hello') return
    const reply = (ok: boolean, error?: string) => write(s, { type: 'result', id: m.id, ok, ...(error ? { error } : {}) })
    try {
      if (m.type === 'stop') {
        await handlers.stop(m.key)
        reply(true)
      } else if (m.type === 'focus') {
        reply(handlers.focus(m.key), undefined)
      } else if (m.type === 'message') {
        await handlers.message(m.threadId, m.text)
        reply(true)
      }
    } catch (err) {
      reply(false, err instanceof Error ? err.message : String(err))
    }
  }

  const server: Server = createServer((s) => {
    s.setEncoding('utf8')
    let buf = ''
    const timer = setTimeout(() => {
      if (!authed.has(s)) s.destroy()
    }, HELLO_TIMEOUT_MS)
    s.on('data', (chunk: string) => {
      buf += chunk
      if (buf.length > BRIDGE_MAX_MESSAGE) return s.destroy()
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        let raw: unknown
        try {
          raw = JSON.parse(line)
        } catch {
          continue
        }
        const m = parseFromExtension(raw)
        if (!authed.has(s)) {
          // Erste Nachricht muss hello mit dem richtigen Token sein
          if (!m || m.type !== 'hello' || !tokenMatches(config.token, m.token)) return s.destroy()
          clearTimeout(timer)
          authed.add(s)
          version = m.extensionVersion
          protocols.set(s, m.protocol)
          seen = new Date().toISOString()
          write(s, { type: 'welcome', app: opts.appName, appVersion: opts.appVersion, protocol: BRIDGE_PROTOCOL_VERSION })
          write(s, sessionsMsg(m.protocol))
          continue
        }
        if (m) {
          seen = new Date().toISOString()
          void handle(s, m)
        }
      }
    })
    const gone = () => {
      clearTimeout(timer)
      authed.delete(s)
      protocols.delete(s)
    }
    s.on('close', gone)
    s.on('error', gone)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.socket, () => {
      server.off('error', reject)
      resolve()
    })
  })
  chmodSync(config.socket, 0o600)

  return {
    broadcast() {
      if (!authed.size) return
      for (const s of authed) write(s, sessionsMsg(protocols.get(s) ?? 1))
    },
    clients: () => authed.size,
    extensionVersion: () => version,
    lastSeenAt: () => seen,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of authed) s.destroy()
        server.close(() => {
          rmSync(config.socket, { force: true })
          resolve()
        })
      })
  }
}

// ---------- Handler (Logik ohne Electron, verdrahtet in ipc.ts) ----------

export interface BridgeDeps {
  listLive: () => LiveBrowserSession[]
  getThread: (id: string) => { status: string; title: string } | null
  stopThread: (threadId: string) => Promise<void>
  sendToThread: (threadId: string, text: string) => Promise<unknown>
  /** Browser-Fenster des Schlüssels schließen (falls offen). */
  closeWindow: (key: string) => void
  focusWindow: (key: string) => boolean
}

export function createBridgeHandlers(d: BridgeDeps): BridgeHandlers {
  const liveFor = (key: string) => d.listLive().find((s) => s.key === key) ?? null
  return {
    list: () =>
      d.listLive().map((s) => {
        const t = s.threadId ? d.getThread(s.threadId) : null
        return t ? { ...s, running: t.status === 'running', threadTitle: t.title || s.threadTitle } : s
      }),
    // Wie der Stopp-Knopf im Thread, dazu das Browser-Fenster schließen. Scheitert das Stoppen, erfährt es die Erweiterung.
    stop: async (key) => {
      const threadId = liveFor(key)?.threadId ?? null
      let error: unknown = null
      if (threadId) await d.stopThread(threadId).catch((e: unknown) => (error = e))
      d.closeWindow(key)
      if (error) throw error
    },
    focus: (key) => d.focusWindow(key),
    // Nur an Threads, die gerade den Browser nutzen – die Erweiterung ist kein allgemeiner Weg in jeden Thread
    message: async (threadId, text) => {
      if (!d.listLive().some((s) => s.threadId === threadId)) throw new Error('Kein Browser-Lauf zu diesem Thread')
      await d.sendToThread(threadId, text)
    }
  }
}

// ---------- Einrichten des Host-Programms ----------

/** Host-Manifest für Chrome: nur die Alraune-Erweiterung darf den Host starten. */
export function nativeHostManifest(launcherPath: string): Record<string, unknown> {
  return {
    name: NATIVE_HOST_NAME,
    description: `${PRODUCT_NAME} – Verbindung der Chrome-Erweiterung zur App`,
    path: launcherPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${ALRAUNE_EXTENSION_ID}/`]
  }
}

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** Start-Skript: führt das Host-Programm mit Alraunes eigener Laufzeit aus (ELECTRON_RUN_AS_NODE). */
export function launcherScript(execPath: string, hostScript: string, configFile: string): string {
  return [
    '#!/bin/sh',
    `# Von ${PRODUCT_NAME} angelegt (Einstellungen → Browser für Tests → Chrome-Erweiterung). Startet die Verbindung zur App.`,
    `ALRAUNE_BRIDGE_CONFIG=${shQuote(configFile)} ELECTRON_RUN_AS_NODE=1 exec ${shQuote(execPath)} ${shQuote(hostScript)}`,
    ''
  ].join('\n')
}

export interface InstallOptions {
  dataDir: string
  /** Programm, das das Host-Skript ausführt (Alraune selbst bzw. Electron/Node). */
  execPath: string
  /** extensions/native-host/alraune-bridge-host.cjs der App */
  hostSource: string
  /** extensions/chrome der App */
  extensionSource: string
  /** NativeMessagingHosts-Ordner, in die das Host-Manifest geschrieben wird. */
  hostDirs: string[]
}

export interface InstallResult {
  extensionDir: string
  manifests: string[]
}

/** Erweiterung in den Datenordner kopieren (stabiler Pfad zum Laden in Chrome, auch nach App-Updates). */
export function copyExtension(dataDir: string, extensionSource: string): string {
  const target = join(dataDir, 'chrome-extension')
  if (!existsSync(join(extensionSource, 'manifest.json'))) throw new Error('Erweiterung fehlt im App-Paket')
  rmSync(target, { recursive: true, force: true })
  cpSync(extensionSource, target, { recursive: true })
  return target
}

/** Host-Programm und Start-Skript (neu) schreiben – beim Einrichten und bei jedem App-Start (Update, App verschoben). */
export function writeHostProgram(o: Pick<InstallOptions, 'dataDir' | 'execPath' | 'hostSource'>): string {
  const hostDir = join(o.dataDir, 'native-host')
  mkdirSync(hostDir, { recursive: true, mode: 0o700 })
  const hostScript = join(hostDir, 'alraune-bridge-host.cjs')
  writeFileSync(hostScript, readFileSync(o.hostSource))
  const launcher = join(hostDir, 'alraune-bridge-host')
  writeFileSync(launcher, launcherScript(o.execPath, hostScript, join(o.dataDir, BRIDGE_CONFIG_FILE)), { mode: 0o700 })
  chmodSync(launcher, 0o700)
  return launcher
}

/** Legt Kopplung, Host-Programm, Start-Skript und Host-Manifeste an. Nur auf Klick des Nutzers. */
export function installNativeHost(o: InstallOptions): InstallResult {
  ensureBridgeConfig(o.dataDir)
  const launcher = writeHostProgram(o)
  const manifests: string[] = []
  for (const dir of o.hostDirs) {
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `${NATIVE_HOST_NAME}.json`)
    writeFileSync(file, JSON.stringify(nativeHostManifest(launcher), null, 2))
    manifests.push(file)
  }
  return { extensionDir: copyExtension(o.dataDir, o.extensionSource), manifests }
}

/**
 * Bei jedem App-Start, wenn die Verbindung einmal eingerichtet wurde: Kopplung (Socket-Pfad), Host-Programm, Start-Skript
 * und Host-Manifeste auf den aktuellen Stand bringen – App verschoben oder umbenannt, Update, neuer Datenordner (Umzug).
 * Manifeste werden nur dort neu geschrieben, wo schon eines von uns liegt oder der Browser-Ordner existiert. Still,
 * ohne Rückfrage. Gibt die geschriebenen Manifeste zurück; null = nicht eingerichtet, nichts getan.
 */
export function refreshNativeHost(o: InstallOptions): string[] | null {
  if (!readBridgeConfig(o.dataDir)) return null
  ensureBridgeConfig(o.dataDir)
  const launcher = writeHostProgram(o)
  copyExtension(o.dataDir, o.extensionSource)
  const want = JSON.stringify(nativeHostManifest(launcher), null, 2)
  const written: string[] = []
  for (const dir of o.hostDirs) {
    const file = join(dir, `${NATIVE_HOST_NAME}.json`)
    if (!existsSync(file) && !existsSync(dirname(dir))) continue
    try {
      if (existsSync(file) && readFileSync(file, 'utf8') === want) continue
      mkdirSync(dir, { recursive: true })
      writeFileSync(file, want)
      written.push(file)
    } catch {
      /* Ordner nicht beschreibbar: beim Klick auf „Verbindung einrichten“ kommt die Meldung */
    }
  }
  return written
}

/** Ist eingerichtet: Kopplung da und mindestens ein Host-Manifest zeigt auf unser Start-Skript. */
export function hostInstalled(dataDir: string, hostDirs: string[]): boolean {
  if (!readBridgeConfig(dataDir)) return false
  const launcher = join(dataDir, 'native-host', 'alraune-bridge-host')
  if (!existsSync(launcher)) return false
  return hostDirs.some((d) => {
    try {
      return (JSON.parse(readFileSync(join(d, `${NATIVE_HOST_NAME}.json`), 'utf8')) as { path?: string }).path === launcher
    } catch {
      return false
    }
  })
}
