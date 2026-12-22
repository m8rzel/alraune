// iOS simulator: xcrun simctl for devices and apps, Baguette (Homebrew, Apache 2.0) as a child process for picture, input
// and the accessibility tree. No open port, no private Apple API in this app itself.
//
// Verified with Baguette 0.6.0 / Xcode 27.3:
// - `scroll` input restarts SpringBoard → never sent; scrolling is a finger drag.
// - `type` assumes a US keyboard (German layout swaps y/z) → text always goes through the pasteboard.
// - Picture and coordinates stay in portrait axes when the device is rotated.
import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SimFrame, SimInput, SimOrientation, SimSetupIos } from '@shared/api/simulator'
import { searchPath } from '../harness/util'
import { t } from '@shared/i18n'
import { SimError, type DriverDevice, type PlatformDriver, type StreamHandle, type UiTree } from './driver'
import type { UiNode } from './elements'
import { FrameSplitter, JpegSplitter } from './stream'

const XCRUN = '/usr/bin/xcrun'
const UDID = /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i

export function findHelper(): string | null {
  for (const dir of searchPath()) if (existsSync(join(dir, 'baguette'))) return join(dir, 'baguette')
  return null
}

function helper(): string {
  const p = findHelper()
  if (!p) throw new SimError(t('The helper program Baguette is missing (brew install baguette).'))
  return p
}

interface RunOptions {
  timeout?: number
  env?: NodeJS.ProcessEnv
}

function exec(cmd: string, args: string[], opts: RunOptions = {}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { encoding: 'buffer', timeout: opts.timeout ?? 20_000, maxBuffer: 64 * 1024 * 1024, ...(opts.env ? { env: opts.env } : {}) }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout)
      const text = stderr.toString('utf8').trim().split('\n').filter(Boolean).slice(-4).join(' ')
      reject(new SimError(err.killed ? t('The simulator did not answer in time ({command}).', { command: args.slice(0, 2).join(' ') }) : text || err.message))
    })
  })
}

let hasTools = false
/** Asked first, because without the command line tools every call of xcrun opens the installer of macOS */
async function simctl(args: string[], opts?: RunOptions) {
  if (!hasTools) await exec('/usr/bin/xcode-select', ['-p'], { timeout: 8000 })
  hasTools = true
  return exec(XCRUN, ['simctl', ...args], opts)
}

interface SimctlList {
  runtimes: { identifier: string; name: string; isAvailable?: boolean; platform?: string }[]
  devicetypes?: { identifier: string; bundlePath: string }[]
  devices: Record<string, { udid: string; name: string; state: string; isAvailable?: boolean; deviceTypeIdentifier?: string }[]>
}

/** udid → folder of its device type, filled by list() */
const typePaths = new Map<string, string>()

const STATES: Record<string, DriverDevice['state']> = { Booted: 'booted', Booting: 'booting', Shutdown: 'shutdown', 'Shutting Down': 'shutting-down' }

/**
 * Every start of a device runs under its own launchd_sim; pid and start time identify this one run. simctl has nothing of the kind:
 * without it a device restarted in Xcode would look like the one this app had started.
 */
const PS = ['/bin/ps', ['-axo', 'pid=,lstart=,command=']] as const
const PS_ENV = { LC_ALL: 'C', TZ: 'UTC' }
export function parseBootIds(ps: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of ps.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.+?)\s+(?:\S*\/)?launchd_sim\s.*\/Devices\/([0-9A-F-]{36})\//i)
    if (m) out.set(m[3].toUpperCase(), `${m[1]} ${m[2].replace(/\s+/g, ' ')}`)
  }
  return out
}
/** Is exactly this run still going? The only gate in front of `simctl shutdown`. */
export const isRun = (now: Map<string, string>, { udid, boot }: { udid: string; boot: string }): boolean => !!boot && now.get(udid.toUpperCase()) === boot
const bootIds = async () => parseBootIds((await exec(PS[0], [...PS[1]], { timeout: 8000, env: PS_ENV })).toString('utf8'))

/** simctl list -j → devices of all iOS runtimes, booted first, then by name. */
export function parseDeviceList(json: SimctlList, boots = new Map<string, string>()): DriverDevice[] {
  const names = new Map(json.runtimes.map((r) => [r.identifier, r.name]))
  const out: DriverDevice[] = []
  for (const [runtime, list] of Object.entries(json.devices)) {
    if (!/SimRuntime\.iOS-/.test(runtime)) continue
    for (const d of list) {
      if (d.isAvailable === false) continue
      const type = d.deviceTypeIdentifier ?? d.name
      out.push({
        udid: d.udid,
        name: d.name,
        runtime: names.get(runtime) ?? runtime.replace(/^.*iOS-/, 'iOS ').replace(/-/g, '.'),
        state: STATES[d.state] ?? 'shutdown',
        family: /iPhone/i.test(type) ? 'iphone' : /iPad/i.test(type) ? 'ipad' : 'other',
        boot: d.state === 'Shutdown' ? null : (boots.get(d.udid.toUpperCase()) ?? null)
      })
    }
  }
  const rank = (d: DriverDevice) => (d.state === 'booted' ? 0 : 1) * 10 + (d.family === 'iphone' ? 0 : 1)
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }))
}

interface ChromeLayout {
  composite: { width: number; height: number }
  screen: { x: number; y: number; width: number; height: number }
  innerCornerRadius: number
  buttonMargins: { left: number; top: number }
  buttons: { name: string; anchor: string; offset: { x: number; y: number } }[]
}

export function parseFrame(l: ChromeLayout, image: string | null): SimFrame {
  return {
    width: l.composite.width,
    height: l.composite.height,
    screen: l.screen,
    cornerRadius: l.innerCornerRadius,
    image,
    buttons: l.buttons
      .filter((b) => b.anchor === 'left' || b.anchor === 'right')
      .map((b) => ({ name: b.name, side: b.anchor as 'left' | 'right', y: b.offset.y }))
  }
}

/** One JSON line for `baguette input`. */
export function inputLine(screen: { width: number; height: number }, i: SimInput | { type: 'tap'; x: number; y: number; seconds?: number }): string {
  const size = { width: screen.width, height: screen.height }
  const wire = (): Record<string, unknown> => {
    switch (i.type) {
      case 'tap':
        return { type: 'tap', x: i.x, y: i.y, duration: i.seconds ?? 0.05, ...size }
      case 'down':
      case 'move':
      case 'up':
        return { type: `touch1-${i.type}`, x: i.x, y: i.y, ...(i.edge ? { edge: i.edge } : {}), ...size }
      case 'down2':
      case 'move2':
      case 'up2':
        return { type: `touch2-${i.type.slice(0, -1)}`, x1: i.x1, y1: i.y1, x2: i.x2, y2: i.y2, ...size }
      case 'swipe':
        return { type: 'swipe', startX: i.x, startY: i.y, endX: i.x2, endY: i.y2, duration: i.seconds, ...size }
      case 'key':
        return { type: 'key', code: i.code, modifiers: i.modifiers }
      case 'button':
        return { type: 'button', button: i.name, duration: 0 }
      default:
        throw new SimError('Unknown input')
    }
  }
  return JSON.stringify(wire()) + '\n'
}

/** Long-lived `baguette input` per device; every line is acknowledged in order. */
class InputSession {
  private child: ChildProcessWithoutNullStreams
  private waiting: { resolve: () => void; reject: (e: Error) => void }[] = []
  private buf = ''
  closed = false

  constructor(udid: string) {
    this.child = spawn(helper(), ['input', '--udid', udid], { stdio: 'pipe' })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (d: string) => {
      this.buf += d
      let nl: number
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl)
        this.buf = this.buf.slice(nl + 1)
        if (!line.startsWith('{')) continue
        const w = this.waiting.shift()
        try {
          const r = JSON.parse(line) as { ok: boolean; error?: string }
          if (r.ok) w?.resolve()
          else w?.reject(new SimError(r.error ?? t('The device did not accept the input.')))
        } catch {
          w?.reject(new SimError(t('The device did not accept the input.')))
        }
      }
    })
    this.child.stderr.resume()
    this.child.stdin.on('error', () => this.end())
    this.child.on('error', () => this.end())
    this.child.on('exit', () => this.end())
  }

  send(line: string): Promise<void> {
    if (this.closed) return Promise.reject(new SimError(t('The connection to the device was closed.')))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new SimError(t('The device does not respond to input.')))
        this.end()
      }, 15_000)
      const done = <A extends unknown[]>(fn: (...a: A) => void) => (...a: A) => {
        clearTimeout(timer)
        fn(...a)
      }
      this.waiting.push({ resolve: done(resolve), reject: done(reject) })
      this.child.stdin.write(line)
    })
  }

  end(): void {
    if (this.closed) return
    this.closed = true
    this.child.kill()
    for (const w of this.waiting.splice(0)) w.reject(new SimError(t('The connection to the device was closed.')))
  }
}

const inputs = new Map<string, InputSession>()
const streams = new Map<string, Set<StreamHandle>>()

function inputSession(udid: string): InputSession {
  const cur = inputs.get(udid)
  if (cur && !cur.closed) return cur
  const next = new InputSession(udid)
  inputs.set(udid, next)
  return next
}

/** Measured on an iPhone 18 Pro: 250 to 350 KB/s while scrolling, close to nothing while the picture stands still. */
const PREVIEW_ARGS = ['--format', 'mjpeg', '--fps', '12', '--scale', '2', '--quality', '0.5']

/** `baguette stream` until stop(); feed returns false when the data is damaged. */
function follow(udid: string, args: string[], feed: (chunk: Buffer) => boolean, onEnd: () => void): StreamHandle {
  const child = spawn(helper(), ['stream', '--udid', udid, ...args], { stdio: 'pipe' })
  let over = false
  const handle: StreamHandle = {
    keyframe: () => void (!over && child.stdin.write('{"cmd":"force_idr"}\n')),
    stop: () => {
      if (over) return
      over = true
      streams.get(udid)?.delete(handle)
      child.kill()
    }
  }
  const end = () => {
    if (over) return
    handle.stop()
    onEnd()
  }
  child.stdout.on('data', (d: Buffer) => void (!over && !feed(d) && end()))
  child.stderr.resume()
  child.stdin.on('error', () => undefined)
  child.on('error', end)
  child.on('exit', end)
  if (!streams.has(udid)) streams.set(udid, new Set())
  streams.get(udid)!.add(handle)
  return handle
}

const check = (udid: string): string => {
  if (!UDID.test(udid)) throw new SimError('Invalid device id')
  return udid
}

export const iosDriver: PlatformDriver<SimSetupIos> = {
  async setup() {
    const none: SimSetupIos = { supported: process.platform === 'darwin', xcode: false, runtime: false, helper: false, helperVersion: null }
    if (!none.supported) return none
    const bin = findHelper()
    const [list, version] = await Promise.all([
      simctl(['list', '-j', 'runtimes']).then(
        (b) => JSON.parse(b.toString('utf8')) as SimctlList,
        () => null
      ),
      bin ? exec(bin, ['--version'], { timeout: 8000 }).then((b) => b.toString('utf8').trim(), () => null) : null
    ])
    return { ...none, xcode: !!list, runtime: !!list?.runtimes.some((r) => /iOS/.test(r.name) && r.isAvailable !== false), helper: !!bin && !!version, helperVersion: version }
  },
  async list() {
    const [raw, boots] = await Promise.all([simctl(['list', '-j']), bootIds()])
    const json = JSON.parse(raw.toString('utf8')) as SimctlList
    const paths = new Map(json.devicetypes?.map((type) => [type.identifier, type.bundlePath]))
    for (const d of Object.values(json.devices).flat()) {
      const path = paths.get(d.deviceTypeIdentifier ?? '')
      if (path) typePaths.set(d.udid, path)
    }
    return parseDeviceList(json, boots)
  },
  async bootId(udid) {
    return (await bootIds()).get(check(udid).toUpperCase()) ?? null
  },
  async boot(udid) {
    helper()
    try {
      // simctl refuses a device that is already on: only a success means that this app started it
      await simctl(['boot', check(udid)], { timeout: 120_000 })
      return true
    } catch (err) {
      if (/current state: Boot/i.test((err as Error).message)) return false
      throw err
    }
  },
  async ready(udid) {
    // Also takes the input surface back from Xcode's Device Hub if necessary
    await exec(helper(), ['boot', '--udid', check(udid)], { timeout: 180_000 })
  },
  async shutdown(udid, boot) {
    if (!isRun(await bootIds(), { udid: check(udid), boot })) return false
    this.release(udid)
    await simctl(['shutdown', check(udid)], { timeout: 60_000 })
    return true
  },
  shutdownDetached(runs) {
    if (!runs.length) return
    // Synchronously: at quit there is no later. Without a readable process list nothing is shut down.
    const now = parseBootIds(execFileSync(PS[0], [...PS[1]], { encoding: 'utf8', timeout: 3000, env: PS_ENV, maxBuffer: 16 * 1024 * 1024 }))
    for (const run of runs) {
      const { udid } = run
      this.release(udid)
      if (!isRun(now, run)) continue
      spawn(XCRUN, ['simctl', 'shutdown', check(udid)], { detached: true, stdio: 'ignore' }).unref()
    }
  },
  async frame(udid) {
    try {
      const layout = JSON.parse((await exec(helper(), ['chrome', 'layout', '--udid', check(udid)])).toString('utf8')) as ChromeLayout
      const png = await exec(helper(), ['chrome', 'composite', '--udid', udid]).catch(() => null)
      return parseFrame(layout, png ? `data:image/png;base64,${png.toString('base64')}` : null)
    } catch {
      return null // unknown device type: the tab draws a plain frame
    }
  },
  async tree(udid) {
    const j = JSON.parse((await exec(helper(), ['describe-ui', '--udid', check(udid)])).toString('utf8')) as UiNode & { screen: UiTree['screen'] }
    return { screen: { width: j.screen.width, height: j.screen.height, orientation: j.screen.orientation }, root: j }
  },
  async size(udid) {
    const path = typePaths.get(udid)
    if (!path) return null
    try {
      const file = join(path, 'Contents/Resources/capabilities.plist')
      const c = JSON.parse((await exec('/usr/bin/plutil', ['-extract', 'capabilities.ScreenDimensionsCapability', 'json', '-o', '-', file])).toString('utf8')) as Record<string, number>
      const size = { width: Math.round(c['main-screen-width'] / c['main-screen-scale']), height: Math.round(c['main-screen-height'] / c['main-screen-scale']) }
      return size.width > 0 && size.height > 0 ? size : null
    } catch {
      return null
    }
  },
  async inputBlocked(udid) {
    try {
      return /\s1\s*$/.test((await simctl(['spawn', check(udid), 'notifyutil', '-g', 'com.apple.coredevice.dtuhidd.active'], { timeout: 8000 })).toString('utf8'))
    } catch {
      return false
    }
  },
  async repairInput(udid) {
    inputs.get(udid)?.end()
    await exec(helper(), ['heal', '--udid', check(udid)], { timeout: 60_000 })
  },
  async input(udid, screen, input) {
    await inputSession(check(udid)).send(inputLine(screen, input))
  },
  async paste(udid, text) {
    // Sets the device's pasteboard and presses Cmd+V. (`simctl pbcopy` reports success without doing anything here.)
    // Over stdin, so texts do not show up in the process list
    await inputSession(check(udid)).send(JSON.stringify({ type: 'paste', text }) + '\n')
  },
  async rotate(udid, orientation: SimOrientation) {
    await exec(helper(), ['orientation', '--udid', check(udid), orientation])
  },
  async appearance(udid, mode) {
    await simctl(['ui', check(udid), 'appearance', mode])
  },
  async screenshot(udid, { points, format }) {
    // Divisor of the real pixels: about one image point per device point
    const scale = !points ? 1 : points.width >= 600 ? 2 : 3
    return exec(helper(), ['screenshot', '--udid', check(udid), '--scale', String(scale), '--format', format])
  },
  stream(udid, onFrame, onEnd) {
    const splitter = new FrameSplitter(onFrame)
    return follow(check(udid), ['--format', 'avcc', '--fps', '60'], (d) => splitter.push(d), onEnd)
  },
  preview(udid, onImage, onEnd) {
    const splitter = new JpegSplitter(onImage)
    return follow(check(udid), PREVIEW_ARGS, (d) => splitter.push(d), onEnd)
  },
  record(udid, path) {
    const child = spawn(helper(), ['record', '--udid', check(udid), '--output', path], { stdio: 'ignore' })
    const exited = new Promise<void>((resolve) => {
      child.on('exit', () => resolve())
      child.on('error', () => resolve())
    })
    return {
      async stop() {
        // SIGINT closes the file properly
        child.kill('SIGINT')
        const timer = setTimeout(() => child.kill('SIGKILL'), 10_000)
        await exited
        clearTimeout(timer)
      }
    }
  },
  async appInfo(appPath) {
    const plist = join(appPath, 'Info.plist')
    if (!existsSync(plist)) throw new SimError('This is not a built iOS app (no Info.plist). Build for the simulator first (xcodebuild -sdk iphonesimulator) and pass the .app folder.')
    const j = JSON.parse((await exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist])).toString('utf8')) as Record<string, unknown>
    const bundleId = j.CFBundleIdentifier
    if (typeof bundleId !== 'string') throw new SimError('The app has no bundle identifier.')
    const platforms = Array.isArray(j.CFBundleSupportedPlatforms) ? j.CFBundleSupportedPlatforms : []
    return {
      bundleId,
      name: String(j.CFBundleDisplayName ?? j.CFBundleName ?? bundleId),
      executable: String(j.CFBundleExecutable ?? ''),
      simulator: platforms.length === 0 || platforms.includes('iPhoneSimulator')
    }
  },
  async install(udid, appPath) {
    await simctl(['install', check(udid), appPath], { timeout: 120_000 })
  },
  async launch(udid, bundleId) {
    await simctl(['launch', '--terminate-running-process', check(udid), bundleId], { timeout: 60_000 })
  },
  async openUrl(udid, url) {
    await simctl(['openurl', check(udid), url], { timeout: 30_000 })
  },
  async logs(udid, { process: proc, seconds }) {
    const args = ['spawn', check(udid), 'log', 'show', '--style', 'compact', '--last', `${seconds}s`]
    args.push('--predicate', proc ? `process == ${JSON.stringify(proc)}` : 'messageType == error OR messageType == fault')
    return (await simctl(args, { timeout: 45_000 })).toString('utf8')
  },
  release(udid) {
    inputs.get(udid)?.end()
    inputs.delete(udid)
    for (const s of [...(streams.get(udid) ?? [])]) s.stop()
  }
}
