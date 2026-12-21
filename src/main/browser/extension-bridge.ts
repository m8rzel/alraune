// Verbindung zur optionalen Alraune-Chrome-Erweiterung (extensions/chrome). Ohne Electron, testbar; verdrahtet in ipc.ts.
//
// Alraune lauscht auf einem Unix-Socket im App-Datenordner (Ordner 0700, Socket 0600), unter Windows auf einer benannten
// Pipe – kein TCP-Port. Wer sich
// verbindet, muss als erste Zeile hello mit dem Kopplungs-Token schicken (extension-bridge.json, 0600); sonst wird
// die Verbindung nach kurzer Zeit getrennt. Das Token kennt nur das Host-Programm, das Chrome ausschließlich für die
// Erweiterung mit ALRAUNE_EXTENSION_ID startet (allowed_origins). Die Erweiterung darf nur: Sitzungen lesen, einen Lauf
// stoppen, ein Fenster nach vorn holen, dem Thread eine Nachricht schicken – wie der Nutzer in Alraune selbst.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  allowedExtensionIds,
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
import { regAddArgs, type HostPlatform } from './native-host-targets'
import { t } from '@shared/i18n'

export const BRIDGE_CONFIG_FILE = 'extension-bridge.json'
/** In der Kopie der Erweiterung: aus welchem Datenordner sie stammt */
export const EXTENSION_LOCATION_FILE = 'alraune-location.json'
const HELLO_TIMEOUT_MS = 5_000

export interface BridgeConfig {
  socket: string
  token: string
}

/** Windows: benannte Pipe statt Unix-Socket (\\.\pipe\…) – liegt nicht im Dateisystem, Ordner-Prüfungen entfallen. */
export const PIPE_PREFIX = '\\\\.\\pipe\\'
export const isPipePath = (p: string) => p.startsWith(PIPE_PREFIX)

/**
 * Socket-Pfad: im Datenordner, außer der Pfad wird für Unix-Sockets zu lang (macOS: 104 Byte). Windows: benannte Pipe
 * je Datenordner.
 */
export function bridgeSocketPath(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return `${PIPE_PREFIX}alraune-${createHash('sha256').update(dataDir.toLowerCase()).digest('hex').slice(0, 16)}`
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

/** Nachweis ohne Token im Klartext (siehe alraune-bridge-host.cjs): HMAC(token, '<rolle>|<nonce>') */
export function bridgeProof(token: string, role: 'app' | 'host', nonce: string): string {
  return createHmac('sha256', token).update(`${role}|${nonce}`).digest('hex')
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
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(t('Socket folder isn’t a folder of its own'))
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error(t('Socket folder belongs to another user'))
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
  /** Datenordner, aus dem die verbundene Erweiterung geladen ist (null = ältere Erweiterung, unbekannt) */
  extensionLocation(): string | null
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
  const pipe = isPipePath(config.socket)
  if (!pipe) {
    const dir = dirname(config.socket)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    assertOwnPrivateDir(dir)
    chmodSync(dir, 0o700)
    rmSync(config.socket, { force: true })
  }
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

  /** Nonce, die Alraune dem Host je Verbindung geschickt hat (auth) */
  const appNonces = new Map<Socket, string>()
  /** Datenordner, aus dem die verbundene Erweiterung stammt (hello.location) */
  let location: string | null = null

  const handle = async (s: Socket, m: BridgeFromExtension) => {
    if (m.type === 'hello' || m.type === 'auth') return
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
          // Neuer Host: erst auth (beide weisen sich per HMAC aus), dann hello mit proof. Ältere Hosts: hello mit Token.
          if (m?.type === 'auth' && !appNonces.has(s)) {
            const nonce = randomBytes(32).toString('hex')
            appNonces.set(s, nonce)
            write(s, { type: 'auth', nonce, proof: bridgeProof(config.token, 'app', m.nonce) })
            continue
          }
          const nonce = appNonces.get(s)
          const ok = m?.type === 'hello' && (nonce ? tokenMatches(bridgeProof(config.token, 'host', nonce), m.proof) : tokenMatches(config.token, m.token))
          if (!ok || m?.type !== 'hello') return s.destroy()
          clearTimeout(timer)
          authed.add(s)
          location = m.location ?? null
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
      appNonces.delete(s)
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
  if (!pipe) chmodSync(config.socket, 0o600)

  return {
    broadcast() {
      if (!authed.size) return
      for (const s of authed) write(s, sessionsMsg(protocols.get(s) ?? 1))
    },
    clients: () => authed.size,
    extensionVersion: () => version,
    extensionLocation: () => location,
    lastSeenAt: () => seen,
    close: () =>
      new Promise<void>((resolve) => {
        for (const s of authed) s.destroy()
        server.close(() => {
          if (!pipe) rmSync(config.socket, { force: true })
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
      if (!d.listLive().some((s) => s.threadId === threadId)) throw new Error(t('No browser run for this thread'))
      await d.sendToThread(threadId, text)
    }
  }
}

// ---------- Einrichten des Host-Programms ----------

/** Host-Manifest: nur die Alraune-Erweiterung (entpackt und, falls veröffentlicht, aus dem Store) darf den Host starten. */
export function nativeHostManifest(launcherPath: string, storeExtensionId?: string | null): Record<string, unknown> {
  return {
    name: NATIVE_HOST_NAME,
    description: `${PRODUCT_NAME}: connection from the Chrome extension to the app`,
    path: launcherPath,
    type: 'stdio',
    allowed_origins: allowedExtensionIds(storeExtensionId).map((id) => `chrome-extension://${id}/`)
  }
}

const manifestJson = (launcher: string, storeExtensionId?: string | null) => JSON.stringify(nativeHostManifest(launcher, storeExtensionId), null, 2)

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
/** cmd.exe: in Anführungszeichen ist nur % besonders (Anführungszeichen selbst kann ein Windows-Pfad nicht enthalten). */
const batQuote = (s: string) => `"${s.replace(/%/g, '%%')}"`

/**
 * Start-Skript: führt das Host-Programm mit Alraunes eigener Laufzeit aus (ELECTRON_RUN_AS_NODE).
 * Windows (.bat): cmd.exe liest Batch-Dateien in der OEM-Codepage. Host-Skript und Kopplung werden deshalb über %~dp0
 * (Ordner der .bat, vom System in Unicode geliefert) angesprochen, für den Programmpfad schaltet chcp 65001 auf UTF-8.
 * hostScript muss dort neben der .bat liegen, configFile eine Ebene darüber (so legt writeHostProgram sie an).
 */
export function launcherScript(execPath: string, hostScript: string, configFile: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') {
    const host = hostScript.split(/[\\/]/).pop() as string
    const config = configFile.split(/[\\/]/).pop() as string
    return [
      '@echo off',
      'chcp 65001 >nul',
      `rem Created by ${PRODUCT_NAME} (Settings - Permissions - Browser for tests - Chrome extension). Starts the connection to the app.`,
      `set "ALRAUNE_BRIDGE_CONFIG=%~dp0..\\${config.replace(/%/g, '%%')}"`,
      'set "ELECTRON_RUN_AS_NODE=1"',
      `${batQuote(execPath)} "%~dp0${host.replace(/%/g, '%%')}" %*`,
      ''
    ].join('\r\n')
  }
  return [
    '#!/bin/sh',
    `# Created by ${PRODUCT_NAME} (Settings → Permissions → Browser for tests → Chrome extension). Starts the connection to the app.`,
    `ALRAUNE_BRIDGE_CONFIG=${shQuote(configFile)} ELECTRON_RUN_AS_NODE=1 exec ${shQuote(execPath)} ${shQuote(hostScript)}`,
    ''
  ].join('\n')
}

/** Pfad des Start-Skripts im Datenordner (Windows: .bat). */
export function launcherPath(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  return join(dataDir, 'native-host', platform === 'win32' ? 'alraune-bridge-host.bat' : 'alraune-bridge-host')
}

/** Windows: Manifest-Datei im Datenordner, auf die die Registry-Schlüssel zeigen. */
export function windowsManifestPath(dataDir: string): string {
  return join(dataDir, 'native-host', `${NATIVE_HOST_NAME}.json`)
}

/**
 * Windows: welche Registry-Schlüssel Alraune auf welches Manifest gesetzt hat. Gelesen wird die Registry nie (reg query
 * liefert Text in der OEM-Codepage, Umlaute kämen kaputt an; und der Status wird alle paar Sekunden abgefragt).
 * Zieht mit dem Datenordner um, daher weiß das Auffrischen nach dem Umzug, welche Schlüssel umzubiegen sind.
 */
export const REGISTRY_RECORD_FILE = 'registry.json'
interface RegistryRecord {
  manifest: string
  keys: string[]
}

function readRegistryRecord(dataDir: string): RegistryRecord | null {
  try {
    const r = JSON.parse(readFileSync(join(dataDir, 'native-host', REGISTRY_RECORD_FILE), 'utf8')) as RegistryRecord
    return typeof r.manifest === 'string' && Array.isArray(r.keys) ? { manifest: r.manifest, keys: r.keys.filter((k) => typeof k === 'string') } : null
  } catch {
    return null
  }
}

/** reg.exe ausführen (Windows); in Tests ersetzbar. Wirft bei Fehler. Argumente gehen als UTF-16 an den Prozess. */
export type RegRunner = (args: string[]) => void
const defaultReg: RegRunner = (args) => void execFileSync('reg', args, { stdio: 'ignore', windowsHide: true, timeout: 10_000 })

export interface InstallOptions {
  dataDir: string
  /** Programm, das das Host-Skript ausführt (Alraune selbst bzw. Electron/Node). */
  execPath: string
  /** extensions/native-host/alraune-bridge-host.cjs der App */
  hostSource: string
  /** extensions/chrome der App */
  extensionSource: string
  /** macOS/Linux: NativeMessagingHosts-Ordner, in die das Host-Manifest geschrieben wird. */
  hostDirs: string[]
  /** Windows: Registry-Schlüssel (HKCU\…\NativeMessagingHosts\work.alraune.bridge), die auf das Manifest zeigen. */
  registryKeys?: string[]
  /** Standard: process.platform */
  platform?: HostPlatform
  /** Store-ID zusätzlich zur entpackten Erweiterung (allowed_origins) */
  storeExtensionId?: string | null
  reg?: RegRunner
}

export interface InstallResult {
  extensionDir: string
  manifests: string[]
}

const platformOf = (o: Pick<InstallOptions, 'platform'>): HostPlatform => o.platform ?? (process.platform as HostPlatform)

/** Erweiterung in den Datenordner kopieren (stabiler Pfad zum Laden in Chrome, auch nach App-Updates). */
export function copyExtension(dataDir: string, extensionSource: string): string {
  const target = join(dataDir, 'chrome-extension')
  if (!existsSync(join(extensionSource, 'manifest.json'))) throw new Error(t('Extension missing from the app package'))
  rmSync(target, { recursive: true, force: true })
  cpSync(extensionSource, target, { recursive: true })
  // Herkunft der Kopie: die Erweiterung meldet sie im hello, so erkennt Alraune eine Kopie aus einem alten Datenordner
  writeFileSync(join(target, EXTENSION_LOCATION_FILE), JSON.stringify({ dataDir }))
  return target
}

/** Host-Programm und Start-Skript (neu) schreiben – beim Einrichten und bei jedem App-Start (Update, App verschoben). */
export function writeHostProgram(o: Pick<InstallOptions, 'dataDir' | 'execPath' | 'hostSource' | 'platform'>): string {
  const platform = platformOf(o)
  const hostDir = join(o.dataDir, 'native-host')
  mkdirSync(hostDir, { recursive: true, mode: 0o700 })
  const hostScript = join(hostDir, 'alraune-bridge-host.cjs')
  writeFileSync(hostScript, readFileSync(o.hostSource))
  const launcher = launcherPath(o.dataDir, platform)
  writeFileSync(launcher, launcherScript(o.execPath, hostScript, join(o.dataDir, BRIDGE_CONFIG_FILE), platform), { mode: 0o700 })
  chmodSync(launcher, 0o700)
  return launcher
}

/** Windows: Manifest-Datei schreiben (falls geändert). Gibt zurück, ob geschrieben wurde. */
function writeWindowsManifest(o: InstallOptions, launcher: string): boolean {
  const file = windowsManifestPath(o.dataDir)
  const want = manifestJson(launcher, o.storeExtensionId)
  if (existsSync(file) && readFileSync(file, 'utf8') === want) return false
  writeFileSync(file, want)
  return true
}

function setRegistryKeys(o: InstallOptions, keys: string[], strict: boolean): string[] {
  const reg = o.reg ?? defaultReg
  const file = windowsManifestPath(o.dataDir)
  const done: string[] = []
  let failed: unknown = null
  for (const key of keys) {
    try {
      reg(regAddArgs(key, file))
      done.push(key)
    } catch (err) {
      failed ??= err
    }
  }
  // Auch bei Fehlern merken, was gesetzt wurde – sonst biegt das Auffrischen diese Schlüssel nach einem Umzug nicht um
  const record: RegistryRecord = { manifest: file, keys: done }
  writeFileSync(join(o.dataDir, 'native-host', REGISTRY_RECORD_FILE), JSON.stringify(record, null, 2))
  if (strict && failed) throw failed
  return done
}

/** Legt Kopplung, Host-Programm, Start-Skript und Host-Manifeste an. Nur auf Klick des Nutzers. */
export function installNativeHost(o: InstallOptions): InstallResult {
  ensureBridgeConfig(o.dataDir)
  const launcher = writeHostProgram(o)
  let manifests: string[]
  if (platformOf(o) === 'win32') {
    writeWindowsManifest(o, launcher)
    manifests = [windowsManifestPath(o.dataDir), ...setRegistryKeys(o, o.registryKeys ?? [], true)]
  } else {
    manifests = []
    for (const dir of o.hostDirs) {
      mkdirSync(dir, { recursive: true })
      const file = join(dir, `${NATIVE_HOST_NAME}.json`)
      writeFileSync(file, manifestJson(launcher, o.storeExtensionId))
      manifests.push(file)
    }
  }
  return { extensionDir: copyExtension(o.dataDir, o.extensionSource), manifests }
}

/**
 * Bei jedem App-Start, wenn die Verbindung einmal eingerichtet wurde: Kopplung (Socket-Pfad), Host-Programm, Start-Skript
 * und Host-Manifeste auf den aktuellen Stand bringen – App verschoben oder umbenannt, Update, neuer Datenordner (Umzug).
 * Manifeste werden nur dort neu geschrieben, wo schon eines von uns liegt oder der Browser-Ordner existiert. Windows: nur
 * die Schlüssel, die Alraune laut REGISTRY_RECORD_FILE gesetzt hat, und nur wenn sie auf ein anderes Manifest zeigten.
 * Still, ohne Rückfrage. Gibt zurück, was geschrieben wurde; null = nicht eingerichtet, nichts getan.
 */
export function refreshNativeHost(o: InstallOptions): string[] | null {
  if (!readBridgeConfig(o.dataDir)) return null
  ensureBridgeConfig(o.dataDir)
  const launcher = writeHostProgram(o)
  copyExtension(o.dataDir, o.extensionSource)
  if (platformOf(o) === 'win32') {
    const written = writeWindowsManifest(o, launcher) ? [windowsManifestPath(o.dataDir)] : []
    const record = readRegistryRecord(o.dataDir)
    if (record && record.keys.length && record.manifest !== windowsManifestPath(o.dataDir)) written.push(...setRegistryKeys(o, record.keys, false))
    return written
  }
  const want = manifestJson(launcher, o.storeExtensionId)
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

/**
 * Ist eingerichtet: Kopplung da und mindestens ein Host-Manifest zeigt auf unser Start-Skript. Windows: das Manifest im
 * Datenordner zeigt darauf und laut REGISTRY_RECORD_FILE zeigt mindestens ein Schlüssel auf dieses Manifest.
 */
export function hostInstalled(dataDir: string, hostDirs: string[], o: Pick<InstallOptions, 'platform'> = {}): boolean {
  if (!readBridgeConfig(dataDir)) return false
  const platform = platformOf(o)
  const launcher = launcherPath(dataDir, platform)
  if (!existsSync(launcher)) return false
  const pointsToLauncher = (file: string) => {
    try {
      return (JSON.parse(readFileSync(file, 'utf8')) as { path?: string }).path === launcher
    } catch {
      return false
    }
  }
  if (platform === 'win32') {
    const record = readRegistryRecord(dataDir)
    return pointsToLauncher(windowsManifestPath(dataDir)) && !!record && record.manifest === windowsManifestPath(dataDir) && record.keys.length > 0
  }
  return hostDirs.some((d) => pointsToLauncher(join(d, `${NATIVE_HOST_NAME}.json`)))
}
