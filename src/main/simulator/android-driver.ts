// Android emulators: devices and runs from the file system (android-sdk.ts), everything on the device through the running adb
// server (adb.ts), picture and input through the scrcpy server (scrcpy.ts), elements from uiautomator. The emulator runs without
// a window of its own. Phones on the cable never appear: only virtual devices are listed, and every command names one of them.
//
// Verified with emulator 37.3 / Android 17:
// - `adb shell` hands one line to the shell of the device, also when called with separate arguments → every value is quoted.
// - uiautomator gives up while the screen keeps moving ("could not get idle state") → error, never an older tree.
// - `-no-snapshot`: a full start each time (about 30 s), but the quick-start state of Android Studio is neither used nor changed.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { PRODUCT_NAME } from '@shared/brand'
import type { SimFrame, SimSetupAndroid } from '@shared/api/simulator'
import { t } from '@shared/i18n'
import { shq } from '../locations/remote'
import { Adb } from './adb'
import { findAapt, findSdk, listAvds, listRuns, runOf, type AndroidSdk, type Avd, type AvdRun } from './android-sdk'
import { MovingScreenError, SimError, type DriverDevice, type PlatformDriver, type StreamHandle } from './driver'
import { SCRCPY_FILE, SCRCPY_SHA256, ScrcpyLink, type Viewer } from './scrcpy'
import { INPUT_TYPE, ORIENTATIONS, parseMetrics, pointsOf, secretInput, treeOf, type Metrics } from './uiautomator'

/** What needs Electron */
export interface AndroidTools {
  /** scrcpy server as shipped with the app */
  serverFile(): string
  /** PNG of the device: turned back into its natural position by quarters, reduced to the given size */
  picture(png: Buffer, opts: { turns: number; points?: { width: number; height: number }; format: 'png' | 'jpg' }): Buffer
  /** H.264 → JPEGs for the iPhone app */
  jpegs(onImage: (jpg: Buffer) => void, onEnd: () => void): { push(tag: number, data: Buffer): void; stop(): void }
}

const PACKAGE = /^[A-Za-z]\w*(\.\w+)+$/
const BOOT_MS = 60_000
const READY_MS = 240_000
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47])
const POSTURE = 'settings get system accelerometer_rotation; settings get system user_rotation'
/** The old file goes first: a failed reading must not show an earlier screen */
const DUMP = 'F=/data/local/tmp/alraune-ui.xml; rm -f $F; uiautomator dump $F >&2; cat $F; rm -f $F'
/** On a computer screen a phone does not need more; a picture this size stays sharp also on Retina displays */
const TAB_VIDEO = { max_fps: 60, video_bit_rate: 8_000_000 }
const PHONE_VIDEO = { max_fps: 12, max_size: 1200, video_bit_rate: 4_000_000 }

/** `aapt2 dump badging` */
export function parseBadging(text: string): { bundleId: string; name: string } | null {
  const bundleId = text.match(/^package: name='([^']+)'/m)?.[1]
  if (!bundleId || !PACKAGE.test(bundleId)) return null
  return { bundleId, name: text.match(/^application-label:'([^']*)'/m)?.[1] || bundleId }
}

export function installError(output: string): string {
  const code = output.match(/INSTALL_\w+/)?.[0] ?? ''
  if (code === 'INSTALL_FAILED_NO_MATCHING_ABIS') return `The app contains no native code for this emulator (${code}). Build it for its architecture, e.g. -PreactNativeArchitectures=arm64-v8a.`
  if (code === 'INSTALL_FAILED_UPDATE_INCOMPATIBLE') return `An app with the same package name but another signature is installed (${code}). Uninstalling it would delete its data: ask the user to do that on the device.`
  return `The app could not be installed: ${output.split('\n').slice(-3).join(' ').slice(0, 400) || 'no answer from the device'}`
}

/** Plain frame, drawn here: nothing of a manufacturer is shipped. Sizes in points. */
export function drawnFrame(screen: { width: number; height: number }): SimFrame {
  const tablet = Math.min(screen.width, screen.height) >= 600
  const edge = tablet ? 18 : 11
  const side = 4
  const r = tablet ? 20 : 38
  const width = screen.width + 2 * (edge + side)
  const height = screen.height + 2 * edge
  const w = width - 2 * side
  const power = Math.round(height * 0.24)
  const volume = Math.round(height * 0.33)
  const bar = (y: number, h: number) => `<rect x="${width - side - 2}" y="${y - h / 2}" width="${side + 1}" height="${h}" rx="2" fill="#3a3d42"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bar(power, 44)}${bar(volume - 24, 46)}${bar(volume + 24, 46)}<rect x="${side}" width="${w}" height="${height}" rx="${r + edge}" fill="#4a4e54"/><rect x="${side + 1.5}" y="1.5" width="${w - 3}" height="${height - 3}" rx="${r + edge - 1.5}" fill="#0b0c0e"/></svg>`
  return {
    width,
    height,
    screen: { x: edge + side, y: edge, ...screen },
    cornerRadius: r,
    image: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
    buttons: [
      { name: 'power', side: 'right', y: power - 22, length: 44 },
      { name: 'volume-up', side: 'right', y: volume - 47, length: 46 },
      { name: 'volume-down', side: 'right', y: volume + 1, length: 46 }
    ]
  }
}

export function createAndroidDriver(tools: AndroidTools): PlatformDriver<SimSetupAndroid> {
  const adb = new Adb(() => findSdk()?.adb ?? null)
  /** Runs that were ready once: need not be asked again */
  const awake = new Set<string>()
  const ending = new Set<string>()
  /** Launched, but not announced yet: nobody else knows them */
  const launching = new Set<ChildProcess>()
  const links = new Map<string, ScrcpyLink>()
  const phoneLinks = new Map<string, ScrcpyLink>()
  const jars = new Map<string, Promise<string>>()
  /** uiautomator cannot run twice at the same time */
  const reading = new Map<string, Promise<unknown>>()
  const metrics = new Map<string, Metrics>()
  const previews = new Map<string, Set<StreamHandle>>()

  const sdkOrThrow = (): AndroidSdk => {
    const sdk = findSdk()
    if (!sdk) throw new SimError(t('The Android SDK was not found.'))
    return sdk
  }
  const avdOf = (udid: string): Avd => {
    const a = listAvds(sdkOrThrow()).find((x) => x.udid === udid)
    if (!a) throw new SimError(t('This simulator no longer exists.'))
    return a
  }
  const runNow = (udid: string): AvdRun | null => runOf(listRuns(), avdOf(udid).id)
  const run = (udid: string): AvdRun => {
    const r = runNow(udid)
    if (!r) throw new SimError(t('{device} is not running anymore. Open it again.', { device: avdOf(udid).name }))
    return r
  }
  const sh = async (udid: string, command: string, timeout?: number) => (await adb.run(run(udid).serial, command, { timeout })).toString('utf8')

  /** Brings the server to the device once per run, checked before and after */
  const jarFor = (r: AvdRun): Promise<string> => {
    const known = jars.get(r.boot)
    if (known) return known
    const job = (async () => {
      const data = readFileSync(tools.serverFile())
      if (createHash('sha256').update(data).digest('hex') !== SCRCPY_SHA256) throw new SimError(t('The helper file for the picture is damaged. Install {product} again.', { product: PRODUCT_NAME }))
      const path = `/data/local/tmp/${SCRCPY_FILE}.jar`
      const answer = await adb.feed(r.serial, `head -c ${data.length} > ${path} && sha256sum ${path}`, data, 60_000)
      if (!answer.startsWith(SCRCPY_SHA256)) throw new SimError(t('The helper file did not arrive on the device.'))
      return path
    })()
    jars.set(r.boot, job)
    job.catch(() => jars.delete(r.boot))
    return job
  }
  const linkIn = (all: Map<string, ScrcpyLink>, udid: string, options: Record<string, number>): ScrcpyLink => {
    const cur = all.get(udid)
    if (cur && !cur.closed) return cur
    const r = run(udid)
    const link = new ScrcpyLink(adb, r.serial, jarFor(r), options, (l) => void (all.get(udid) === l && all.delete(udid)))
    all.set(udid, link)
    return link
  }
  const link = (udid: string) => linkIn(links, udid, TAB_VIDEO)

  const measure = async (udid: string): Promise<Metrics> => {
    const m = parseMetrics(await sh(udid, 'wm size; wm density', 8000))
    if (!m) throw new SimError(t('The size of the screen is unknown.'))
    metrics.set(udid, m)
    return m
  }
  /** `emu kill` only talks to the console of this one emulator, not to the adb server */
  const kill = (serial: string) => [sdkOrThrow().adb ?? '', ['-s', serial, 'emu', 'kill']] as const

  return {
    async setup() {
      const sdk = findSdk()
      return { sdk: sdk?.root ?? null, adb: !!sdk?.adb, emulator: !!sdk?.emulator, device: !!sdk && listAvds(sdk).length > 0 }
    },

    async list() {
      const sdk = findSdk()
      if (!sdk?.adb || !sdk.emulator) return []
      const runs = listRuns()
      for (const boot of awake) if (!runs.some((r) => r.boot === boot)) awake.delete(boot)
      for (const boot of ending) if (!runs.some((r) => r.boot === boot)) ending.delete(boot)
      for (const boot of jars.keys()) if (!runs.some((r) => r.boot === boot)) jars.delete(boot)
      const devices = await Promise.all(
        listAvds(sdk).map(async (a): Promise<DriverDevice> => {
          const r = runOf(runs, a.id)
          const known = runs.some((x) => x.avd === a.id)
          if (r && !awake.has(r.boot)) {
            const up = await adb.shell(r.serial, 'getprop sys.boot_completed', { timeout: 4000 }).catch(() => null)
            if (up?.out.toString('latin1').trim() === '1') awake.add(r.boot)
          }
          const state = !known ? 'shutdown' : r && ending.has(r.boot) ? 'shutting-down' : !r || awake.has(r.boot) ? 'booted' : 'booting'
          return { udid: a.udid, name: a.name, runtime: a.runtime, state, family: 'android', boot: r?.boot ?? null }
        })
      )
      const rank = (d: DriverDevice) => (d.state === 'booted' ? 0 : 1)
      return devices.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }))
    },

    liveRuns: () => listRuns().map((r) => r.boot),

    async bootId(udid) {
      return runNow(udid)?.boot ?? null
    },

    async boot(udid) {
      const { id } = avdOf(udid)
      const { emulator } = sdkOrThrow()
      if (!emulator) throw new SimError(t('The Android emulator is missing in the SDK.'))
      if (listRuns().some((r) => r.avd === id)) return false
      // Without pipes and in a group of its own: the run survives a crash of this app and is taken over at its next start
      const child = spawn(emulator, ['-avd', id, '-no-window', '-no-audio', '-no-boot-anim', '-no-snapshot'], { detached: true, stdio: 'ignore', windowsHide: true })
      let ended: string | null = null
      child.on('error', (e) => (ended = e.message))
      child.on('exit', (code) => (ended = `exit code ${code}`))
      child.unref()
      launching.add(child)
      try {
        for (const until = Date.now() + BOOT_MS; Date.now() < until; await wait(250)) {
          const r = runOf(listRuns(), id)
          // macOS and Linux: the launcher becomes the emulator, so the process number is proof
          if (r && r.pid === child.pid) return true
          if (r && process.platform !== 'win32') return false
          // Windows: the emulator is a child of the launcher. If somebody else was first, ours gives up at the lock of the device.
          if (r) {
            await wait(4000)
            return !ended && runOf(listRuns(), id)?.boot === r.boot
          }
          if (ended) break
        }
      } finally {
        launching.delete(child)
      }
      if (!ended) child.kill()
      throw new SimError(t('The Android emulator could not be started ({reason}). Start it once in Android Studio to see why.', { reason: ended ?? t('no sign of life') }))
    },

    async ready(udid) {
      const { boot, serial } = run(udid)
      for (const until = Date.now() + READY_MS; ; await wait(700)) {
        if (runNow(udid)?.boot !== boot) throw new SimError(t('{device} is not running anymore. Open it again.', { device: avdOf(udid).name }))
        const up = await adb.shell(serial, 'getprop sys.boot_completed', { timeout: 5000 }).catch(() => null)
        if (up?.out.toString('latin1').trim() === '1') break
        if (Date.now() > until) throw new SimError(t('The simulator is still starting or shutting down. Try again in a moment.'))
      }
      awake.add(boot)
      await adb.shell(serial, 'input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard', { timeout: 10_000 }).catch(() => undefined)
    },

    async shutdown(udid, boot) {
      const r = runNow(udid)
      if (!r || r.boot !== boot) return false
      // The device itself has the last word on who it is; one that no longer answers is judged by its announcement alone
      const said = await adb.shell(r.serial, 'getprop ro.boot.qemu.avd_name', { timeout: 5000 }).then((x) => x.out.toString('utf8').trim(), () => '')
      if ((said && said !== r.avd) || runNow(udid)?.boot !== boot) return false
      this.release(udid)
      ending.add(boot)
      const [cmd, args] = kill(r.serial)
      await new Promise<void>((resolve, reject) => execFile(cmd, args, { timeout: 15_000, windowsHide: true }, (err) => (err ? reject(new SimError(err.message)) : resolve()))).catch((err) => {
        ending.delete(boot)
        throw err
      })
      for (let i = 0; i < 100; i++) {
        if (!listRuns().some((x) => x.boot === boot)) return true
        await wait(250)
      }
      // Still there: stays ours and is tried again later
      ending.delete(boot)
      throw new SimError(t('The simulator is still starting or shutting down. Try again in a moment.'))
    },

    shutdownDetached(runs) {
      for (const child of launching) child.kill()
      if (!runs.length) return
      const now = listRuns()
      for (const { udid, boot } of runs) {
        this.release(udid)
        const r = now.find((x) => x.boot === boot)
        if (!boot || !r) continue
        const [cmd, args] = kill(r.serial)
        spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref()
      }
    },

    async frame(udid) {
      const m = await measure(udid).catch(() => null)
      return m && drawnFrame(pointsOf(m))
    },

    tree(udid) {
      const { serial } = run(udid)
      const job = (reading.get(udid) ?? Promise.resolve()).then(async () => {
        let said = ''
        for (let i = 0; i < 2; i++) {
          const r = await adb.shell(serial, `wm size; wm density; ${POSTURE}; ${DUMP}; ${INPUT_TYPE}`, { timeout: 30_000 })
          const out = r.out.toString('utf8')
          const m = parseMetrics(out)
          const [locked, turns] = (out.slice(0, out.indexOf('<')).match(/^\d$/gm) ?? []).map(Number)
          const tree = m && treeOf(out, m, locked === 0 && ORIENTATIONS[turns] ? turns : null, secretInput(out.slice(out.lastIndexOf('</hierarchy>'))) === true)
          if (tree) return tree
          said = r.err || out.slice(-300)
          // Has already waited ten seconds for a still moment
          if (/idle state/.test(said)) break
        }
        if (/idle state/.test(said)) throw new MovingScreenError('The elements cannot be read because something on the screen keeps moving (animation, video). Try again, or use sim_screenshot and points.')
        throw new SimError(`The elements of the screen could not be read: ${said.trim().slice(-200)}`)
      })
      reading.set(udid, job.catch(() => undefined))
      return job
    },

    async secretFocus(udid) {
      return secretInput((await adb.shell(run(udid).serial, INPUT_TYPE, { timeout: 8000 })).out.toString('utf8'))
    },

    async size(udid) {
      return measure(udid).then(pointsOf, () => null)
    },

    inputBlocked: async () => false,
    async repairInput(udid) {
      links.get(udid)?.close()
    },
    async input(udid, screen, input) {
      await link(udid).input(screen, input)
    },
    async paste(udid, text) {
      await link(udid).paste(text)
    },

    async rotate(udid, orientation) {
      await sh(udid, `settings put system accelerometer_rotation 0; settings put system user_rotation ${ORIENTATIONS.indexOf(orientation)}`)
    },
    async appearance(udid, mode) {
      await sh(udid, `cmd uimode night ${mode === 'dark' ? 'yes' : 'no'}`)
    },

    async screenshot(udid, { points, format }) {
      const { serial } = run(udid)
      const out = await adb.run(serial, 'screencap -p')
      const png = out.subarray(Math.max(0, out.indexOf(PNG)))
      const m = metrics.get(udid) ?? (await measure(udid))
      // The picture shows the screen as it is turned right now; its rotation is only asked for when that can matter
      const turns = Number((await adb.run(serial, "dumpsys window displays | grep -m1 -o 'mCurrentRotation=ROTATION_[0-9]*' | grep -o '[0-9]*$' || true")).toString('latin1').trim() || 0) / 90
      return tools.picture(png, { turns, points: points && pointsOf(m), format })
    },

    stream(udid, onFrame, onEnd) {
      const l = link(udid)
      const v: Viewer = { frame: onFrame, end: onEnd }
      l.watch(v)
      return { keyframe: () => l.keyframe(), stop: () => l.unwatch(v) }
    },

    preview(udid, onImage, onEnd) {
      let over = false
      const l = linkIn(phoneLinks, udid, PHONE_VIDEO)
      const end = () => {
        if (over) return
        handle.stop()
        onEnd()
      }
      const jpegs = tools.jpegs((jpg) => void (!over && onImage(jpg)), end)
      const v: Viewer = { frame: (tag, data) => jpegs.push(tag, data), end }
      const handle: StreamHandle = {
        keyframe: () => l.keyframe(),
        stop: () => {
          if (over) return
          over = true
          previews.get(udid)?.delete(handle)
          l.unwatch(v)
          jpegs.stop()
        }
      }
      if (!previews.has(udid)) previews.set(udid, new Set())
      previews.get(udid)!.add(handle)
      l.watch(v)
      return handle
    },

    record(udid, path) {
      const { serial } = run(udid)
      const file = `/data/local/tmp/alraune-${process.pid}-${Date.now()}.mp4`
      // Before Android 14 the device ends a recording after three minutes by itself
      const running = adb.shell(serial, `L=0; [ $(getprop ro.build.version.sdk) -lt 34 ] && L=180; screenrecord --bit-rate 8000000 --time-limit $L ${file}`, { timeout: 6 * 3_600_000 }).catch(() => null)
      return {
        async stop() {
          // SIGINT closes the file properly
          await adb.shell(serial, `pkill -INT -f ${file}`).catch(() => undefined)
          await Promise.race([running, wait(10_000)])
          const video = await adb.run(serial, `cat ${file}`, { timeout: 60_000 }).catch(() => null)
          if (video?.length) await writeFile(path, video)
          await adb.shell(serial, `rm -f ${file}`).catch(() => undefined)
        }
      }
    },

    async appInfo(appPath) {
      const aapt = findAapt(sdkOrThrow())
      if (!aapt) throw new SimError('The Android build tools are missing (Android Studio › SDK Manager › SDK Build-Tools), so the app cannot be read.')
      const text = await new Promise<string>((resolve, reject) => execFile(aapt, ['dump', 'badging', appPath], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, out) => (err && !out ? reject(new SimError('This is not a complete Android app (.apk).')) : resolve(out))))
      const info = parseBadging(text)
      if (!info) throw new SimError('The app has no valid package name.')
      return { ...info, executable: info.bundleId, simulator: true }
    },

    async install(udid, appPath) {
      const { size } = statSync(appPath)
      // Streamed, nothing is left behind on the device. -t: builds for development are often marked as test builds
      const answer = await adb.feed(run(udid).serial, `cmd package install -r -t -S ${size} 2>&1`, () => createReadStream(appPath), 300_000)
      if (!/\bSuccess\b/.test(answer)) throw new SimError(installError(answer))
    },

    async launch(udid, bundleId) {
      if (!PACKAGE.test(bundleId)) throw new SimError('Invalid package name')
      const found = await sh(udid, `cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${bundleId}`)
      const activity = found.trim().split('\n').pop()?.trim() ?? ''
      if (!activity.startsWith(`${bundleId}/`)) throw new SimError('The app has no start screen (launcher activity).')
      const said = await sh(udid, `am force-stop ${bundleId}; am start -W -n ${shq(activity)} 2>&1`, 60_000)
      if (/^Error/m.test(said)) throw new SimError(said.trim().slice(0, 300))
    },

    async openUrl(udid, url) {
      if (/^(content|intent|android-app|file|javascript):/i.test(url)) throw new SimError('Addresses of this kind are not opened.')
      const said = await sh(udid, `am start -a android.intent.action.VIEW -d ${shq(url)} 2>&1 || true`, 30_000)
      if (/^Error/m.test(said)) throw new SimError(/unable to resolve/i.test(said) ? 'No app on the device opens this address.' : said.trim().slice(0, 300))
    },

    async logs(udid, { process: pkg, seconds }) {
      const since = `-T "$(($(date +%s) - ${Math.round(seconds)})).000"`
      if (!pkg) return sh(udid, `logcat -d -v time ${since} '*:E'`, 45_000)
      if (!PACKAGE.test(pkg)) throw new SimError('Invalid package name')
      // By user id instead of process: after a crash there is no process anymore, and exactly then the log is needed
      const uid = (await sh(udid, `pm list packages -U ${pkg}`)).split('\n').map((l) => l.trim().match(/^package:(\S+) uid:(\d+)/)).find((x) => x?.[1] === pkg)?.[2]
      return uid ? sh(udid, `logcat -d -v time ${since} --uid=${uid}`, 45_000) : ''
    },

    release(udid) {
      links.get(udid)?.close()
      for (const p of [...(previews.get(udid) ?? [])]) p.stop()
      phoneLinks.get(udid)?.close()
      metrics.delete(udid)
    }
  }
}
