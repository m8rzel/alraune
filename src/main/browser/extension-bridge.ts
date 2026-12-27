// Connection to the optional Alraune Chrome extension (extensions/chrome). Without Electron, testable; wired up in ipc.ts.
//
// Alraune listens on a Unix socket in the app data folder (folder 0700, socket 0600), on Windows on a named
// pipe – no TCP port. Whoever
// connects must send hello with the pairing token as the first line (extension-bridge.json, 0600); otherwise
// the connection is dropped after a short time. Only the host program knows the token, and Chrome starts it exclusively for the
// extension with ALRAUNE_EXTENSION_ID (allowed_origins). The extension may only: read sessions, stop a run,
// bring a window to the front, send the thread a message – like the user in Alraune itself. In the other direction
// openControl() lets the Chrome driver control Alraune's own tabs through the extension ("My Chrome").
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  allowedExtensionIds,
  BRIDGE_CONTROL_PROTOCOL,
  BRIDGE_MAX_MESSAGE,
  BRIDGE_PROTOCOL_VERSION,
  cdpParts,
  sessionsForProtocol,
  NATIVE_HOST_NAME,
  parseFromExtension,
  type BridgeFromExtension,
  type BridgeToExtension,
  type LiveBrowserSession
} from '@shared/extension-bridge'
import type { CdpTransport } from './cdp'
import { PRODUCT_NAME } from '@shared/brand'
import { regAddArgs, type HostPlatform } from './native-host-targets'
import { t } from '@shared/i18n'

export const BRIDGE_CONFIG_FILE = 'extension-bridge.json'
/** In the extension's copy: which data folder it comes from */
export const EXTENSION_LOCATION_FILE = 'alraune-location.json'
const HELLO_TIMEOUT_MS = 5_000

export interface BridgeConfig {
  socket: string
  token: string
}

/** Windows: named pipe instead of a Unix socket (\\.\pipe\…) – not in the file system, folder checks are skipped. */
export const PIPE_PREFIX = '\\\\.\\pipe\\'
export const isPipePath = (p: string) => p.startsWith(PIPE_PREFIX)

/**
 * Socket path: in the data folder, unless the path gets too long for Unix sockets (macOS: 104 bytes). Windows: named pipe
 * per data folder.
 */
export function bridgeSocketPath(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return `${PIPE_PREFIX}alraune-${createHash('sha256').update(dataDir.toLowerCase()).digest('hex').slice(0, 16)}`
  const inData = join(dataDir, 'run', 'bridge.sock')
  if (Buffer.byteLength(inData) < 100) return inData
  const h = createHash('sha256').update(dataDir).digest('hex').slice(0, 12)
  return join(tmpdir(), `alraune-${h}`, 'bridge.sock')
}

/** Reads the pairing or creates it (random token, file readable only by the user). */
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

/** Proof without the token in plain text (see alraune-bridge-host.cjs): HMAC(token, '<role>|<nonce>') */
export function bridgeProof(token: string, role: 'app' | 'host', nonce: string): string {
  return createHmac('sha256', token).update(`${role}|${nonce}`).digest('hex')
}

function tokenMatches(expected: string, got: unknown): boolean {
  if (typeof got !== 'string') return false
  const a = Buffer.from(expected)
  const b = Buffer.from(got)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The socket folder must belong to us and must not be a symlink (otherwise another user could have prepared it). */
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
  /** Send the new session list to all connected extensions. */
  broadcast(): void
  clients(): number
  extensionVersion(): string | null
  /** Data folder the connected extension is loaded from (null = older extension, unknown) */
  extensionLocation(): string | null
  lastSeenAt(): string | null
  /** Can a connected extension control the user's Chrome? */
  canControl(): boolean
  /** CDP connection through the extension, without Chrome asking. null = no suitable extension connected. */
  openControl(): CdpTransport | null
  close(): Promise<void>
}

export interface BridgeServerOptions {
  config: BridgeConfig
  handlers: BridgeHandlers
  appName: string
  appVersion: string
  /** Tests only: also control Chrome for Testing (otherwise never, that is not the user's Chrome). */
  controlTestChrome?: boolean
}

/** Starts the socket server. An old socket (crashed app) is replaced. */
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
  /** Protocol per connection (from hello) */
  const protocols = new Map<Socket, number>()
  const sessionsMsg = (protocol: number): BridgeToExtension => {
    // Trim preview images until the message fits into the native messaging limit
    let sessions = sessionsForProtocol(handlers.list(), protocol)
    let msg: BridgeToExtension = { type: 'sessions', sessions }
    while (JSON.stringify(msg).length > BRIDGE_MAX_MESSAGE && sessions.some((s) => s.thumbnails.length)) {
      sessions = sessions.map((s) => ({ ...s, thumbnails: s.thumbnails.slice(1) }))
      msg = { type: 'sessions', sessions }
    }
    return msg
  }

  /** Browser per connection (from hello), in the order of connecting */
  const browsers = new Map<Socket, string | null>()
  const controls = new Map<Socket, { channel: string; buf: string; transport: CdpTransport }>()

  /** The user's Google Chrome, the latest connection first. Other browsers and the test Chrome (reports "Chromium") never. */
  const controlSocket = (): Socket | null => {
    const able = (s: Socket) => (protocols.get(s) ?? 1) >= BRIDGE_CONTROL_PROTOCOL && (opts.controlTestChrome || browsers.get(s) === 'Google Chrome')
    return [...authed].reverse().find(able) ?? null
  }
  const endControl = (s: Socket, reason: string) => {
    const c = controls.get(s)
    if (!c) return
    controls.delete(s)
    c.transport.onClose?.(reason)
  }

  /** Nonce Alraune sent to the host per connection (auth) */
  const appNonces = new Map<Socket, string>()
  /** Data folder the connected extension comes from (hello.location) */
  let location: string | null = null

  const handle = async (s: Socket, m: BridgeFromExtension) => {
    if (m.type === 'hello' || m.type === 'auth') return
    if (m.type === 'cdp') {
      const c = controls.get(s)
      if (!c || c.channel !== m.channel) return
      c.buf += m.data
      if (m.more) return
      const raw = c.buf
      c.buf = ''
      c.transport.onMessage?.(raw)
      return
    }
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
          // New host: first auth (both identify themselves via HMAC), then hello with proof. Older hosts: hello with token.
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
          browsers.set(s, m.browser ?? null)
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
      browsers.delete(s)
      endControl(s, 'Extension disconnected')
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
    canControl: () => controlSocket() !== null,
    openControl() {
      const s = controlSocket()
      if (!s) return null
      endControl(s, 'replaced')
      const channel = randomBytes(12).toString('hex')
      const transport: CdpTransport = {
        onMessage: null,
        onClose: null,
        send(message) {
          if (controls.get(s)?.transport !== transport) throw new Error('Extension disconnected')
          const parts = cdpParts(message)
          parts.forEach((data, i) => write(s, { type: 'cdp', channel, data, more: i < parts.length - 1 }))
        },
        close() {
          if (controls.get(s)?.transport !== transport) return
          controls.delete(s)
          write(s, { type: 'control', channel: null })
        }
      }
      controls.set(s, { channel, buf: '', transport })
      write(s, { type: 'control', channel })
      return transport
    },
    close: () =>
      new Promise<void>((resolve) => {
        // end instead of destroy: commands to close our own tabs still have to go out
        for (const s of authed) s.end()
        server.close(() => {
          if (!pipe) rmSync(config.socket, { force: true })
          resolve()
        })
      })
  }
}

// ---------- Handlers (logic without Electron, wired up in ipc.ts) ----------

export interface BridgeDeps {
  listLive: () => LiveBrowserSession[]
  getThread: (id: string) => { status: string; title: string } | null
  stopThread: (threadId: string) => Promise<void>
  sendToThread: (threadId: string, text: string) => Promise<unknown>
  /** Close the key's browser window (if open). */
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
    // Like the stop button in the thread, plus closing the browser window. If stopping fails, the extension learns about it.
    stop: async (key) => {
      const threadId = liveFor(key)?.threadId ?? null
      let error: unknown = null
      if (threadId) await d.stopThread(threadId).catch((e: unknown) => (error = e))
      d.closeWindow(key)
      if (error) throw error
    },
    focus: (key) => d.focusWindow(key),
    // Only to threads currently using the browser – the extension is not a general way into every thread
    message: async (threadId, text) => {
      if (!d.listLive().some((s) => s.threadId === threadId)) throw new Error(t('No browser run for this thread'))
      await d.sendToThread(threadId, text)
    }
  }
}

// ---------- Setting up the host program ----------

/** Host manifest: only the Alraune extension (unpacked and, if published, from the store) may start the host. */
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
/** cmd.exe: inside quotes only % is special (a Windows path cannot contain quotes itself). */
const batQuote = (s: string) => `"${s.replace(/%/g, '%%')}"`

/**
 * Start script: runs the host program with Alraune's own runtime (ELECTRON_RUN_AS_NODE).
 * Windows (.bat): cmd.exe reads batch files in the OEM code page. Host script and pairing are therefore addressed via %~dp0
 * (folder of the .bat, delivered by the system in Unicode); for the program path chcp 65001 switches to UTF-8.
 * hostScript must sit next to the .bat there, configFile one level above (that's how writeHostProgram creates them).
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

/** Path of the start script in the data folder (Windows: .bat). */
export function launcherPath(dataDir: string, platform: NodeJS.Platform = process.platform): string {
  return join(dataDir, 'native-host', platform === 'win32' ? 'alraune-bridge-host.bat' : 'alraune-bridge-host')
}

/** Windows: manifest file in the data folder that the registry keys point to. */
export function windowsManifestPath(dataDir: string): string {
  return join(dataDir, 'native-host', `${NATIVE_HOST_NAME}.json`)
}

/**
 * Windows: which registry keys Alraune pointed at which manifest. The registry is never read (reg query
 * returns text in the OEM code page, umlauts would arrive broken; and the status is polled every few seconds).
 * Moves along with the data folder, so after the move the refresh knows which keys to repoint.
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

/** Run reg.exe (Windows); replaceable in tests. Throws on error. Arguments go to the process as UTF-16. */
export type RegRunner = (args: string[]) => void
const defaultReg: RegRunner = (args) => void execFileSync('reg', args, { stdio: 'ignore', windowsHide: true, timeout: 10_000 })

export interface InstallOptions {
  dataDir: string
  /** Program that runs the host script (Alraune itself or Electron/Node). */
  execPath: string
  /** extensions/native-host/alraune-bridge-host.cjs of the app */
  hostSource: string
  /** extensions/chrome of the app */
  extensionSource: string
  /** macOS/Linux: NativeMessagingHosts folders the host manifest is written to. */
  hostDirs: string[]
  /** Windows: registry keys (HKCU\…\NativeMessagingHosts\work.alraune.bridge) that point to the manifest. */
  registryKeys?: string[]
  /** Standard: process.platform */
  platform?: HostPlatform
  /** Store ID in addition to the unpacked extension (allowed_origins) */
  storeExtensionId?: string | null
  reg?: RegRunner
}

export interface InstallResult {
  extensionDir: string
  manifests: string[]
}

const platformOf = (o: Pick<InstallOptions, 'platform'>): HostPlatform => o.platform ?? (process.platform as HostPlatform)

/** Copy the extension into the data folder (stable path for loading in Chrome, also after app updates). */
export function copyExtension(dataDir: string, extensionSource: string): string {
  const target = join(dataDir, 'chrome-extension')
  if (!existsSync(join(extensionSource, 'manifest.json'))) throw new Error(t('Extension missing from the app package'))
  rmSync(target, { recursive: true, force: true })
  cpSync(extensionSource, target, { recursive: true })
  // Origin of the copy: the extension reports it in hello, so Alraune detects a copy from an old data folder
  writeFileSync(join(target, EXTENSION_LOCATION_FILE), JSON.stringify({ dataDir }))
  return target
}

/** (Re)write the host program and start script – on setup and on every app start (update, app moved). */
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

/** Windows: write the manifest file (if changed). Returns whether it was written. */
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
  // Remember what was set even on errors – otherwise the refresh won't repoint these keys after a move
  const record: RegistryRecord = { manifest: file, keys: done }
  writeFileSync(join(o.dataDir, 'native-host', REGISTRY_RECORD_FILE), JSON.stringify(record, null, 2))
  if (strict && failed) throw failed
  return done
}

/** Creates pairing, host program, start script and host manifests. Only on the user's click. */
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
 * On every app start, once the connection has been set up: bring pairing (socket path), host program, start script
 * and host manifests up to date – app moved or renamed, update, new data folder (move).
 * Manifests are only rewritten where one of ours already exists or the browser folder exists. Windows: only
 * the keys Alraune set according to REGISTRY_RECORD_FILE, and only if they pointed to a different manifest.
 * Silent, without asking. Returns what was written; null = not set up, nothing done.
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
      /* Folder not writable: the message comes when clicking "Set up connection" */
    }
  }
  return written
}

/**
 * Is set up: pairing present and at least one host manifest points to our start script. Windows: the manifest in the
 * data folder points to it and according to REGISTRY_RECORD_FILE at least one key points to this manifest.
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
