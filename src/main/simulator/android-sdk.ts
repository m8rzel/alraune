// Android SDK and virtual devices (AVDs) of this computer, read from the file system: where the SDK is, which AVDs exist and
// which runs are going on. Works without starting anything and is the same on macOS, Windows and Linux.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { ANDROID_PREFIX } from '@shared/api/simulator'

export interface Host {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  home: string
  uid: number | null
}
export const thisHost = (): Host => ({ platform: process.platform, env: process.env, home: homedir(), uid: process.getuid?.() ?? null })

export interface AndroidSdk {
  root: string
  adb: string | null
  emulator: string | null
}

const exe = (h: Host, name: string) => (h.platform === 'win32' ? `${name}.exe` : name)
const file = (path: string): string | null => (existsSync(path) ? path : null)

/** Folders in which the SDK is looked for: what the user has set first, then where Android Studio puts it. */
export function sdkFolders(h: Host): string[] {
  const usual = h.platform === 'darwin' ? join(h.home, 'Library/Android/sdk') : h.platform === 'win32' ? join(h.env.LOCALAPPDATA || join(h.home, 'AppData/Local'), 'Android/Sdk') : join(h.home, 'Android/Sdk')
  return [h.env.ANDROID_HOME, h.env.ANDROID_SDK_ROOT, usual].filter((x): x is string => !!x)
}

/** The first complete SDK, otherwise the first folder with at least one of the tools; null = none. */
export function findSdk(h = thisHost()): AndroidSdk | null {
  const all = sdkFolders(h).map((root) => ({ root, adb: file(join(root, 'platform-tools', exe(h, 'adb'))), emulator: file(join(root, 'emulator', exe(h, 'emulator'))) }))
  return all.find((s) => s.adb && s.emulator) ?? all.find((s) => s.adb || s.emulator) ?? null
}

/** aapt2 of the newest build tools (reads package name and label out of an .apk) */
export function findAapt(sdk: AndroidSdk, h = thisHost()): string | null {
  const dir = join(sdk.root, 'build-tools')
  const versions = list(dir).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  for (const v of versions) {
    const p = file(join(dir, v, exe(h, 'aapt2')))
    if (p) return p
  }
  return null
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export function parseIni(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const eq = line.indexOf('=')
    if (eq > 0 && !/^\s*[#;]/.test(line)) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return out
}
function readIni(path: string): Record<string, string> | null {
  try {
    return parseIni(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

export interface Avd {
  udid: string
  /** Name for `emulator -avd` */
  id: string
  name: string
  runtime: string
  /** Pixels of the main screen, null = not stated */
  size: { width: number; height: number; density: number } | null
}

/** Also what may stand in a command line */
const AVD_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
/** Watches, televisions, cars and glasses look and work differently */
const NOT_A_PHONE = /wear|tv|automotive|desktop|xr|glass/i

function avdFolder(h: Host): string {
  const { ANDROID_AVD_HOME: avd, ANDROID_USER_HOME: user, ANDROID_EMULATOR_HOME: emulator } = h.env
  const all = [avd, user && join(user, 'avd'), emulator && join(emulator, 'avd')].filter((x): x is string => !!x)
  return all.find((d) => existsSync(d)) ?? join(h.home, '.android/avd')
}

export function androidVersion(apiLevel: string): string {
  const n = Number(apiLevel.match(/android-(\d+)/)?.[1])
  if (!n) return 'Android'
  const old: Record<number, string> = { 24: '7.0', 25: '7.1', 26: '8.0', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L' }
  return `Android ${old[n] ?? (n >= 33 ? n - 20 : `API ${n}`)}`
}

/** Phones and tablets whose system image is installed. A device that was deleted and created again under the same name is a different one. */
export function listAvds(sdk: AndroidSdk, h = thisHost()): Avd[] {
  const dir = avdFolder(h)
  const out: Avd[] = []
  for (const f of list(dir)) {
    if (!f.endsWith('.ini')) continue
    const id = f.slice(0, -4)
    const top = readIni(join(dir, f))
    if (!top || !AVD_NAME.test(id)) continue
    const folder = [top.path, top['path.rel'] && join(dir, '..', top['path.rel']), join(dir, `${id}.avd`)].find((p) => p && existsSync(join(p, 'config.ini')))
    const c = folder && readIni(join(folder, 'config.ini'))
    if (!folder || !c || NOT_A_PHONE.test(`${c['tag.id'] ?? ''} ${c['tag.ids'] ?? ''}`)) continue
    const image = c['image.sysdir.1']?.replace(/\\/g, '/')
    if (!image || !existsSync(join(sdk.root, image))) continue
    const st = statSync(folder)
    const made = createHash('sha256').update(st.birthtimeMs ? `t${Math.round(st.birthtimeMs)}` : `i${st.ino}`).digest('hex').slice(0, 8)
    const size = { width: Number(c['hw.lcd.width']), height: Number(c['hw.lcd.height']), density: Number(c['hw.lcd.density']) }
    out.push({ udid: `${ANDROID_PREFIX}${id}:${made}`, id, name: c['avd.ini.displayname'] || id.replace(/_/g, ' '), runtime: androidVersion(image), size: size.width > 0 && size.height > 0 && size.density > 0 ? size : null })
  }
  return out
}

export interface AvdRun {
  avd: string
  pid: number
  serial: string
  /** Identity of this run: derived from a random value every start of an emulator writes anew */
  boot: string
}

/** Where every running emulator announces itself (android::base::getDiscoveryDirectory) */
export function runFolders(h: Host): string[] {
  const usual =
    h.platform === 'darwin'
      ? [join(h.home, 'Library/Caches/TemporaryItems')]
      : h.platform === 'win32'
        ? [join(h.env.LOCALAPPDATA || join(h.home, 'AppData/Local'), 'Temp'), tmpdir()]
        : [h.env.XDG_RUNTIME_DIR, h.uid === null ? undefined : `/run/user/${h.uid}`]
  const other = [h.env.ANDROID_EMULATOR_HOME, h.env.ANDROID_USER_HOME, join(h.home, '.android')]
  return [...new Set([...usual, ...other].filter((x): x is string => !!x).map((d) => join(d, 'avd/running')))]
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Runs of all emulators, also those of Android Studio. The announcement may stay behind after a crash, hence the look at the process. */
export function listRuns(h = thisHost(), alive = isAlive): AvdRun[] {
  const out = new Map<number, AvdRun & { since: number }>()
  for (const dir of runFolders(h))
    for (const f of list(dir)) {
      const pid = Number(f.match(/^pid_(\d+)\.ini$/)?.[1])
      if (!pid || out.has(pid) || !alive(pid)) continue
      const c = readIni(join(dir, f))
      const port = Number(c?.['port.serial'])
      const avd = c?.['avd.id'] || c?.['avd.name']
      if (!c || !avd || !Number.isInteger(port) || port <= 0) continue
      const st = statSync(join(dir, f), { throwIfNoEntry: false })
      const secret = c['grpc.token'] || String(st?.birthtimeMs ?? '')
      if (!secret) continue
      out.set(pid, { avd, pid, serial: `emulator-${port}`, boot: createHash('sha256').update(`${pid}|${secret}`).digest('hex').slice(0, 24), since: st?.mtimeMs ?? 0 })
    }
  // Two emulators never share a port: the older announcement is a leftover whose process number went to another program
  const all = [...out.values()]
  return all.filter((r) => !all.some((o) => o !== r && o.serial === r.serial && o.since >= r.since)).map(({ since: _since, ...r }) => r)
}

/** The one run of an AVD. Several at once (`-read-only`) cannot be told apart: null, just like none. */
export function runOf(runs: AvdRun[], avd: string): AvdRun | null {
  const mine = runs.filter((r) => r.avd === avd)
  return mine.length === 1 ? mine[0] : null
}

/** Is there an SDK with which an emulator could be started? */
export const androidInstalled = (): boolean => {
  const sdk = findSdk()
  return !!sdk?.adb && !!sdk.emulator
}
