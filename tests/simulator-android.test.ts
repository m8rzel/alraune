// Android part of the simulator without a device: finding SDK, devices and runs on every system, the protocols, the element tree
// and the way from a tool of the agent to the command line on the device (against a stand-in for the adb server).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Duplex } from 'node:stream'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { androidReady, codecOf, iosReady, SIM_TAG, simPlatform } from '@shared/api/simulator'
import { type Adb, adbRequest, ShellOutput } from '../src/main/simulator/adb'
import { createAndroidDriver, drawnFrame, installError, parseBadging } from '../src/main/simulator/android-driver'
import { androidVersion, findSdk, listAvds, listRuns, runFolders, runOf, sdkFolders, type Host } from '../src/main/simulator/android-sdk'
import { combineDrivers } from '../src/main/simulator/combined-driver'
import type { PlatformDriver } from '../src/main/simulator/driver'
import { listElements } from '../src/main/simulator/elements'
import { turnedBack } from '../src/main/simulator/pixels'
import { avcConfig, avcPicture, keycodeOf, keyMessages, metaOf, nalUnits, pasteMessage, ScrcpyLink, touchMessage, VideoSplitter } from '../src/main/simulator/scrcpy'
import { loginEnv, LOGIN_ENV_COMMAND } from '../src/main/login-env'
import { parseMetrics, pointsOf, secretInput, treeOf, unturned } from '../src/main/simulator/uiautomator'

const root = mkdtempSync(join(tmpdir(), 'leitstand-android-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const put = (path: string, text = '') => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}
let n = 0
const host = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}): Host => ({ platform, env, home: join(root, `home${++n}`), uid: 501 })
const IMAGE = 'system-images/android-37.0/google_apis/arm64-v8a/'
const avd = (h: Host, id: string, extra = '', dir = join(h.home, '.android/avd')) => {
  put(join(dir, `${id}.ini`), `avd.ini.encoding=UTF-8\npath=${join(dir, `${id}.avd`)}\n`)
  put(join(dir, `${id}.avd/config.ini`), `image.sysdir.1=${IMAGE}\ntag.id=google_apis\nhw.lcd.width = 1080\nhw.lcd.height=2424\nhw.lcd.density=420\n${extra}`)
}
const sdkIn = (dir: string, exe = '') => {
  put(join(dir, `platform-tools/adb${exe}`))
  put(join(dir, `emulator/emulator${exe}`))
  mkdirSync(join(dir, IMAGE), { recursive: true })
  return dir
}
const announce = (h: Host, dir: string, pid: number, id: string, port: number, token: string) => put(join(dir, `pid_${pid}.ini`), `avd.id=${id}\nport.serial=${port}\ngrpc.token=${token}\n`)

describe('SDK and virtual devices', () => {
  it('finds the SDK in the usual folder of each system, and first where the user says', () => {
    const mac = host('darwin')
    const win = host('win32')
    win.env = { LOCALAPPDATA: join(win.home, 'AppData/Local') }
    const linux = host('linux')
    expect(findSdk(mac)).toBeNull()
    for (const [h, dir, exe] of [[mac, 'Library/Android/sdk', ''], [win, 'AppData/Local/Android/Sdk', '.exe'], [linux, 'Android/Sdk', '']] as const) {
      sdkIn(join(h.home, dir), exe)
      const sdk = findSdk(h)!
      expect(sdk.root).toBe(join(h.home, dir))
      expect(sdk.adb).toBe(join(sdk.root, `platform-tools/adb${exe}`))
      expect(sdk.emulator).toBe(join(sdk.root, `emulator/emulator${exe}`))
    }
    const own = sdkIn(join(root, 'own-sdk'))
    expect(findSdk({ ...mac, env: { ANDROID_HOME: own } })?.root).toBe(own)
    expect(findSdk({ ...mac, env: { ANDROID_SDK_ROOT: own } })?.root).toBe(own)
    // A stale variable does not hide the SDK that is there
    expect(findSdk({ ...mac, env: { ANDROID_HOME: join(root, 'gone') } })?.root).toBe(join(mac.home, 'Library/Android/sdk'))
    expect(sdkFolders(linux)).toEqual([join(linux.home, 'Android/Sdk')])
  })
  it('lists phones with an installed image, nothing else', () => {
    const h = host('linux')
    const sdk = { root: sdkIn(join(h.home, 'Android/Sdk')), adb: null, emulator: null }
    avd(h, 'Pixel_9', 'avd.ini.displayname=Pixel 9 Pro\n')
    avd(h, 'Medium_Phone')
    avd(h, 'Watch', 'tag.id=android-wear\n')
    avd(h, 'Old', 'image.sysdir.1=system-images/android-21/x/\n')
    avd(h, 'bad name; rm')
    const list = listAvds(sdk, h).sort((a, b) => a.id.localeCompare(b.id))
    expect(list.map((a) => [a.id, a.name, a.runtime])).toEqual([['Medium_Phone', 'Medium Phone', 'Android 17'], ['Pixel_9', 'Pixel 9 Pro', 'Android 17']])
    expect(list.every((a) => simPlatform(a.udid) === 'android')).toBe(true)
    expect(androidVersion('system-images/android-34/x')).toBe('Android 14')
    expect(androidVersion('system-images/android-32/x')).toBe('Android 12L')
  })
  it('a device deleted and created again under the same name gets another id, so no permission is inherited', async () => {
    const h = host('linux')
    const sdk = { root: sdkIn(join(h.home, 'Android/Sdk')), adb: null, emulator: null }
    avd(h, 'Pixel')
    const first = listAvds(sdk, h)[0].udid
    // Later, never earlier: macOS moves the creation back along with an older change
    const later = new Date(Date.now() + 5000)
    utimesSync(join(h.home, '.android/avd/Pixel.avd'), later, later)
    expect(listAvds(sdk, h)[0].udid).toBe(first)
    renameSync(join(h.home, '.android/avd/Pixel.avd'), join(h.home, 'old'))
    await new Promise((r) => setTimeout(r, 20))
    avd(h, 'Pixel')
    expect(listAvds(sdk, h)[0].udid).not.toBe(first)
  })
  it('finds runs where each system announces them; every start is another run, dead and ambiguous ones do not count', () => {
    const mac = host('darwin')
    const linux = host('linux', { XDG_RUNTIME_DIR: join(root, 'run') })
    const win = host('win32')
    expect(runFolders(mac)[0]).toBe(join(mac.home, 'Library/Caches/TemporaryItems/avd/running'))
    expect(runFolders(linux).slice(0, 2)).toEqual([join(root, 'run/avd/running'), '/run/user/501/avd/running'])
    expect(runFolders(win)[0]).toBe(join(win.home, 'AppData/Local/Temp/avd/running'))
    for (const h of [mac, linux, win]) {
      const dir = runFolders(h)[0]
      announce(h, dir, 100, 'Pixel', 5554, 'aaa')
      announce(h, dir, 200, 'Dead', 5556, 'bbb')
      const alive = (pid: number) => pid !== 200
      const [r] = listRuns(h, alive)
      expect(listRuns(h, alive)).toHaveLength(1)
      expect(r).toMatchObject({ avd: 'Pixel', pid: 100, serial: 'emulator-5554' })
      expect(r.boot).not.toContain('aaa')
      announce(h, dir, 100, 'Pixel', 5554, 'ccc')
      expect(listRuns(h, alive)[0].boot).not.toBe(r.boot)
      announce(h, dir, 300, 'Pixel', 5558, 'ddd')
      expect(runOf(listRuns(h, alive), 'Pixel')).toBeNull()
    }
  })
  it('does not take a leftover for the emulator that runs on the same port now', () => {
    const h = host('darwin')
    const dir = runFolders(h)[0]
    announce(h, dir, 100, 'Mine', 5554, 'aaa')
    announce(h, dir, 300, 'Theirs', 5554, 'bbb')
    utimesSync(join(dir, 'pid_100.ini'), 1000, 1000)
    expect(listRuns(h, () => true).map((r) => r.avd)).toEqual(['Theirs'])
  })
  it('learns the place of the SDK from the login shell, but changes nothing that is set', () => {
    const say = (env: NodeJS.ProcessEnv) => 'Welcome!\n' + execFileSync('/bin/sh', ['-c', LOGIN_ENV_COMMAND], { env }).toString()
    expect(loginEnv(say({ PATH: '/a:/b', ANDROID_HOME: '/x y/sdk' }), { PATH: '/b:/c' })).toEqual({ PATH: '/a:/b:/c', ANDROID_HOME: '/x y/sdk' })
    expect(loginEnv(say({ PATH: '/a', ANDROID_HOME: '/new' }), { ANDROID_HOME: '/old' })).toEqual({ PATH: '/a' })
    expect(loginEnv('broken', {})).toEqual({})
  })
})

describe('picture and input', () => {
  const sps = Buffer.from([0x67, 0x42, 0xc0, 0x32, 1, 2])
  const pps = Buffer.from([0x68, 0xce, 1])
  const start = Buffer.from([0, 0, 0, 1])
  const config = Buffer.concat([start, sps, start, pps])
  const packet = (flags: number, data: Buffer) => {
    const head = Buffer.alloc(12)
    head[0] = flags
    head.writeUInt32BE(data.length, 8)
    return Buffer.concat([head, data])
  }
  it('turns the stream of the device into what the decoder of the tab reads', () => {
    expect(nalUnits(config)).toEqual([sps, pps])
    const c = avcConfig(config)!
    expect(codecOf(c)).toBe('avc1.42c032')
    expect(c.subarray(8, 8 + sps.length)).toEqual(sps)
    expect(avcConfig(Buffer.concat([start, sps]))).toBeNull()
    const slice = Buffer.from([0x65, 9, 9])
    expect(avcPicture(Buffer.concat([config, Buffer.from([0, 0, 1]), slice]))).toEqual(Buffer.concat([Buffer.from([0, 0, 0, 3]), slice]))
  })
  it('puts packets together however the connection cuts them, and notices another codec', () => {
    const session = Buffer.alloc(12)
    session[0] = 0x80
    session.writeUInt32BE(1080, 4)
    session.writeUInt32BE(2424, 8)
    const data = Buffer.concat([Buffer.from('h264'), session, packet(0x40, config), packet(0x20, Buffer.concat([start, Buffer.from([0x65, 1])])), packet(0, Buffer.concat([start, Buffer.from([0x41, 2, 3])]))])
    for (const size of [1, 7, data.length]) {
      const got: number[] = []
      let picture = ''
      const s = new VideoSplitter((tag) => got.push(tag), (w, h) => (picture = `${w}x${h}`))
      for (let i = 0; i < data.length; i += size) expect(s.push(data.subarray(i, i + size))).toBe(true)
      expect(got).toEqual([SIM_TAG.config, SIM_TAG.key, SIM_TAG.delta])
      expect(picture).toBe('1080x2424')
    }
    expect(new VideoSplitter(() => {}, () => {}).push(Buffer.from('h265'))).toBe(false)
  })
  it('writes fingers, keys and texts as the server expects them', () => {
    const down = touchMessage('down', 1, { x: 10.4, y: 20 }, { width: 1080, height: 2424 })
    expect(down).toHaveLength(32)
    expect([down[0], down[1], down.readInt32BE(10), down.readInt32BE(14), down.readUInt16BE(18), down.readUInt16BE(20), down.readUInt16BE(22)]).toEqual([2, 0, 10, 20, 1080, 2424, 0xffff])
    expect(touchMessage('up', 1, { x: 0, y: 0 }, { width: 1, height: 1 }).readUInt16BE(22)).toBe(0)
    expect([keycodeOf('KeyA'), keycodeOf('KeyZ'), keycodeOf('Digit0'), keycodeOf('Enter'), keycodeOf('F13')]).toEqual([29, 54, 7, 66, null])
    const keys = keyMessages(29, metaOf(['command']))
    expect([keys.length, keys[1], keys[15], keys.readInt32BE(10)]).toEqual([28, 0, 1, 0x3000])
    const paste = pasteMessage(7, 'Zoß')
    expect([paste[0], Number(paste.readBigInt64BE(1)), paste[9], paste.readUInt32BE(10), paste.subarray(14).toString()]).toEqual([9, 7, 1, 4, 'Zoß'])
  })
  it('turns a picture back into its natural position', () => {
    // Device 2 wide, 3 high: A B / C D / E F
    const px = (s: string) => Buffer.from([...s].flatMap((c) => [c.charCodeAt(0), 0, 0, 0]))
    const read = (b: Buffer) => [...b].filter((_x, i) => i % 4 === 0).map((c) => String.fromCharCode(c)).join('')
    // Turned counter-clockwise the right edge of the device is on top
    for (const [turns, seen, w, h] of [[0, 'ABCDEF', 2, 3], [1, 'BDFACE', 3, 2], [2, 'FEDCBA', 2, 3], [3, 'ECAFDB', 3, 2]] as const) {
      const r = turnedBack(px(seen), { width: w, height: h }, turns)
      expect([read(r.data), r.width, r.height]).toEqual(['ABCDEF', 2, 3])
    }
  })
  it('everybody who joins gets a whole picture, also right after somebody else on a still screen', async () => {
    const written: Buffer[] = []
    const socket = () => new Duplex({ read: () => undefined, write: (d: Buffer, _e, done) => (written.push(d), done()) })
    const video = socket()
    const sockets = [socket(), video, socket()]
    const link = new ScrcpyLink({ open: async () => sockets.shift()! } as unknown as Adb, 'emulator-1', Promise.resolve('/x'), {}, () => undefined)
    const session = Buffer.alloc(12)
    session[0] = 0x80
    session[7] = 10
    session[11] = 20
    video.push(Buffer.concat([Buffer.from([0]), Buffer.from('h264'), session, packet(0x40, config)]))
    const watch = () => {
      const tags: number[] = []
      link.watch({ frame: (tag) => tags.push(tag), end: () => undefined })
      return tags
    }
    await new Promise((r) => setTimeout(r, 50))
    const wishes = () => written.filter((d) => d.length === 1).length
    expect(watch()).toEqual([SIM_TAG.config])
    await new Promise((r) => setTimeout(r, 50))
    expect(wishes()).toBe(1)
    expect(watch()).toEqual([SIM_TAG.config])
    watch()
    await new Promise((r) => setTimeout(r, 600))
    expect(wishes()).toBe(2)
    link.close()
  })
  it('draws a frame of its own around the screen', () => {
    const f = drawnFrame({ width: 411, height: 923 })
    expect(f.screen).toMatchObject({ width: 411, height: 923 })
    expect(f.buttons.map((b) => b.name)).toEqual(['power', 'volume-up', 'volume-down'])
    expect(f.image).toMatch(/^data:image\/svg\+xml;base64,/)
  })
})

describe('elements', () => {
  const m = { width: 1080, height: 2424, density: 420 }
  const node = (a: Record<string, string>, inner = '') => `<node ${Object.entries({ class: 'android.view.View', package: 'demo.app', text: '', 'content-desc': '', clickable: 'false', password: 'false', enabled: 'true', focused: 'false', hint: '', bounds: '[0,0][1080,2424]', ...a }).map(([k, v]) => `${k}="${v}"`).join(' ')}${inner ? `>${inner}</node>` : ' />'}`
  const dump = (inner: string, rotation = 0) => `Physical size: 1080x2424\n<?xml version='1.0'?><hierarchy rotation="${rotation}">${node({}, inner)}</hierarchy>\n`
  it('reads size and density, an override counts', () => {
    expect(parseMetrics('Physical size: 1080x2424\nPhysical density: 420\n')).toEqual(m)
    expect(parseMetrics('Physical size: 1080x2424\nOverride size: 720x1600\nPhysical density: 420\nOverride density: 320')).toEqual({ width: 720, height: 1600, density: 320 })
    expect(parseMetrics('error')).toBeNull()
    expect(pointsOf(m)).toEqual({ width: 411, height: 923 })
  })
  it('names buttons after the text inside, and gives values, ids and points', () => {
    const t = treeOf(dump(node({ class: 'android.view.ViewGroup', clickable: 'true', bounds: '[0,210][420,315]', 'resource-id': 'demo.app:id/buy' }, node({ class: 'android.widget.TextView', text: 'Tom &amp; &#74;erry &gt; 1' })) + node({ class: 'android.widget.EditText', text: 'Name', hint: 'Name' }) + node({ class: 'android.widget.EditText', text: 'Ada', hint: 'Name' }) + node({ class: 'android.widget.Switch', clickable: 'true', checkable: 'true', checked: 'true', text: 'Dunkel' })), m, null)!
    const list = listElements(t.root, t.screen)
    expect(t.root.label).toBe('demo.app')
    expect(list[0]).toMatchObject({ role: 'button', label: 'Tom & Jerry > 1', identifier: 'buy', frame: { x: 0, y: 80, width: 160, height: 40 } })
    expect(list.filter((e) => e.role === 'text field').map((e) => [e.label, e.value])).toEqual([['Name', ''], ['Name', 'Ada']])
    expect(list.at(-1)).toMatchObject({ role: 'switch', label: 'Dunkel', value: 'on' })
  })
  it('never passes on what is in a password field, wherever it stands', () => {
    const secret = { class: 'android.widget.EditText', password: 'true', text: 'geheim', hint: 'Passwort', focused: 'true' }
    const t = treeOf(dump(node({ class: 'android.view.ViewGroup', clickable: 'true' }, node(secret))), m, null)!
    expect(JSON.stringify(t)).not.toContain('geheim')
    expect(listElements(t.root, t.screen).find((e) => e.secure)).toMatchObject({ label: 'Passwort', value: '', focused: true })
  })
  it('knows a password field also when the password is made visible', () => {
    const says = (type: string) => `x\n        inputType=0x${type} imeOptions=0x6 privateImeOptions=null\n      inputType=0x81 imeOptions=0x0 fieldId=0x0\n`
    expect(['81', '91', 'e1', '12', '80091'].map((x) => secretInput(says(x)))).toEqual([true, true, true, true, true])
    expect(['0', '204001', '21', '2', '3'].map((x) => secretInput(says(x)))).toEqual([false, false, false, false, false])
    expect(secretInput('')).toBeNull()
    const shown = { class: 'android.widget.EditText', password: 'false', text: 'geheim', focused: 'true' }
    const t = treeOf(dump(node({ class: 'android.view.ViewGroup', clickable: 'true' }, node(shown))), m, null, true)!
    expect(JSON.stringify(t)).not.toContain('geheim')
    expect(listElements(t.root, t.screen).some((e) => e.secure && e.focused)).toBe(true)
  })
  it('keeps portrait axes when the screen is turned', () => {
    const natural = { x: 100, y: 200, width: 30, height: 40 }
    const seen = { 1: { x: 200, y: 1080 - 130, width: 40, height: 30 }, 2: { x: 1080 - 130, y: 2424 - 240, width: 30, height: 40 }, 3: { x: 2424 - 240, y: 100, width: 40, height: 30 } }
    for (const turns of [1, 2, 3] as const) expect(unturned(seen[turns], turns, m)).toEqual(natural)
    expect(treeOf(dump('', 1), m, null)?.screen).toEqual({ width: 411, height: 923, orientation: 'landscape-right' })
    // An app that only knows portrait on a device held sideways
    expect(treeOf(dump('', 0), m, 3)?.screen.orientation).toBe('landscape-left')
  })
  it('refuses half a tree', () => {
    expect(treeOf('ERROR: could not get idle state.', m, null)).toBeNull()
    expect(treeOf(dump('').replace('</hierarchy>', ''), m, null)).toBeNull()
  })
})

describe('way to the device', () => {
  let server: Server
  const seen: { serial: string; service: string; data: Buffer }[] = []
  let answer: (command: string) => string = () => ''
  const env = { ...process.env }
  const packetOf = (kind: number, data: Buffer) => {
    const head = Buffer.alloc(5)
    head[0] = kind
    head.writeUInt32LE(data.length, 1)
    return Buffer.concat([head, data])
  }
  const home = join(root, 'driver')
  const driver = createAndroidDriver({ serverFile: () => '', picture: (png) => png, jpegs: () => ({ push: () => undefined, stop: () => undefined }) })
  let udid = ''

  beforeAll(async () => {
    server = createServer((s) => {
      let buf = Buffer.alloc(0)
      let serial = ''
      let open: (typeof seen)[number] | null = null
      s.on('error', () => undefined)
      s.on('data', (d: Buffer) => {
        if (open) {
          open.data = Buffer.concat([open.data, d])
          const size = Number(open.service.match(/-S (\d+)/)?.[1])
          if (open.data.length === size) s.end('Success\n')
          return
        }
        buf = Buffer.concat([buf, d])
        while (buf.length >= 4) {
          const length = parseInt(buf.toString('latin1', 0, 4), 16)
          if (buf.length < 4 + length) return
          const service = buf.toString('utf8', 4, 4 + length)
          buf = buf.subarray(4 + length)
          if (service.startsWith('host:transport:')) {
            serial = service.slice(15)
            s.write('OKAY')
            continue
          }
          const x = { serial, service, data: Buffer.alloc(0) }
          seen.push(x)
          s.write('OKAY')
          if (service.startsWith('exec:')) open = x
          else s.end(Buffer.concat([packetOf(1, Buffer.from(answer(service.replace('shell,v2,raw:', '')))), packetOf(3, Buffer.from([0]))]))
        }
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    process.env.ANDROID_ADB_SERVER_PORT = String((server.address() as AddressInfo).port)
    process.env.ANDROID_HOME = sdkIn(join(home, 'sdk'))
    process.env.ANDROID_AVD_HOME = join(home, 'avd')
    process.env.ANDROID_EMULATOR_HOME = home
    avd({ platform: 'linux', env: {}, home, uid: null }, 'Test_Only_Pixel', '', join(home, 'avd'))
    announce({ platform: 'linux', env: {}, home, uid: null }, join(home, 'avd/running'), process.pid, 'Test_Only_Pixel', 5999, 'x')
    udid = (await driver.list())[0].udid
  })
  afterAll(() => {
    server.close()
    for (const k of ['ANDROID_ADB_SERVER_PORT', 'ANDROID_HOME', 'ANDROID_AVD_HOME', 'ANDROID_EMULATOR_HOME']) if (env[k] === undefined) delete process.env[k]
      else process.env[k] = env[k]
  })
  beforeEach(() => {
    seen.length = 0
    answer = () => ''
  })

  it('takes requests and answers apart', () => {
    expect(adbRequest('host:version').toString()).toBe('000chost:version')
    const o = new ShellOutput()
    for (const b of Buffer.concat([packetOf(1, Buffer.from('ab')), packetOf(2, Buffer.from('!')), packetOf(3, Buffer.from([4]))])) o.push(Buffer.from([b]))
    expect([Buffer.concat(o.out).toString(), Buffer.concat(o.err).toString(), o.code]).toEqual(['ab', '!', 4])
  })
  it('every address reaches the device unchanged and is never executed there', async () => {
    for (const url of ["https://x.de/?a=1&b=$(touch /tmp/x)&c='y'", 'myapp://a;reboot', 'https://x.de/`id`|sh']) {
      seen.length = 0
      await driver.openUrl(udid, url)
      const command = seen[0].service.replace('shell,v2,raw:', '')
      // The shell takes the line apart exactly like the one on the device
      const words = execFileSync('/bin/sh', ['-c', `am() { for a in "$@"; do printf '%s\\n' "$a"; done; }; ${command}`]).toString().trim().split('\n')
      expect(words.at(-1)).toBe(url)
    }
    for (const url of ['content://contacts/people', 'intent://x#Intent;end', 'file:///data/x']) await expect(driver.openUrl(udid, url)).rejects.toThrow('not opened')
  })
  it('names exactly one emulator in every command, so a phone on the cable gets none', async () => {
    answer = (c) => (c.includes('resolve-activity') ? 'priority=0\ndemo.app/.Main\n' : c.includes('pm list') ? 'package:demo.app.extra uid:10300\npackage:demo.app uid:10226\n' : 'zeile\n')
    await driver.launch(udid, 'demo.app')
    await driver.logs(udid, { process: 'demo.app', seconds: 60 })
    expect(new Set(seen.map((x) => x.serial))).toEqual(new Set(['emulator-5999']))
    expect(seen.at(-1)!.service).toContain('--uid=10226')
    await expect(driver.launch(udid, 'a.b; reboot')).rejects.toThrow('Invalid package name')
  })
  it('streams an app without leaving anything behind, and explains a refusal', async () => {
    const apk = join(home, "It's an app.apk")
    writeFileSync(apk, Buffer.alloc(70_000, 7))
    await driver.install(udid, apk)
    expect(seen[0].service).toBe('exec:cmd package install -r -t -S 70000 2>&1')
    expect(seen[0].data).toHaveLength(70_000)
    expect(installError('Failure [INSTALL_FAILED_NO_MATCHING_ABIS: x]')).toContain('architecture')
    expect(installError('Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: x]')).toContain('ask the user')
    expect(parseBadging("package: name='demo.app' versionCode='1'\napplication-label:'Mein Laden'\n")).toEqual({ bundleId: 'demo.app', name: 'Mein Laden' })
    expect(parseBadging("package: name='x;reboot'\n")).toBeNull()
  })
  it('does not shut down another run, and does not start a device that is already on', async () => {
    expect(await driver.shutdown(udid, 'another-run')).toBe(false)
    expect(await driver.boot(udid)).toBe(false)
    await expect(driver.shutdown('avd:Unknown:0', 'x')).rejects.toThrow()
  })
})

describe('both platforms together', () => {
  const part = (p: 'ios' | 'android', log: string[]) =>
    new Proxy({}, { get: (_t, name) => (name === 'list' ? async () => [{ udid: p === 'ios' ? 'AAA' : 'avd:P:1', name: p, runtime: '', state: 'booted', family: 'iphone', boot: 'r' }] : (...a: unknown[]) => (log.push(`${p} ${String(name)} ${JSON.stringify(a[0])}`), Promise.resolve(p))) }) as unknown as PlatformDriver<never>
  it('sends every command to the driver of the device', async () => {
    const log: string[] = []
    const d = combineDrivers({ ios: part('ios', log), android: part('android', log) })
    await d.bootId('AAA')
    await d.bootId('avd:P:1')
    d.shutdownDetached([{ udid: 'AAA', boot: '1' }, { udid: 'avd:P:1', boot: '2' }])
    await d.appInfo('/x/Demo.app')
    await d.appInfo('/x/demo.APK')
    expect(log).toEqual(['ios bootId "AAA"', 'android bootId "avd:P:1"', 'ios shutdownDetached [{"udid":"AAA","boot":"1"}]', 'android shutdownDetached [{"udid":"avd:P:1","boot":"2"}]', 'ios appInfo "/x/Demo.app"', 'android appInfo "/x/demo.APK"'])
  })
  it('one platform that cannot be read does not take the other one away', async () => {
    const ios = part('ios', [])
    const broken = { ...ios, list: () => Promise.reject(new Error('license')) } as PlatformDriver<never>
    expect(await combineDrivers({ ios: broken, android: part('android', []) }).list()).toMatchObject({ devices: [{ udid: 'avd:P:1' }], unread: ['ios'] })
    await expect(combineDrivers({ ios: broken, android: { ...broken } }).list()).rejects.toThrow('license')
    // An emulator that goes on is worth more than the error: otherwise it would be forgotten
    expect(await combineDrivers({ ios: broken, android: { ...broken, list: async () => [], liveRuns: () => ['r'] } }).list()).toEqual({ devices: [], unread: ['ios'], runs: ['r'] })
    // Windows and Linux
    const d = combineDrivers({ ios: null, android: part('android', []) })
    expect((await d.list()).devices.map((x) => x.udid)).toEqual(['avd:P:1'])
    expect((await d.setup()).ios.supported).toBe(false)
    expect(() => d.bootId('AAA')).toThrow()
  })
  it('knows when a platform is ready', () => {
    const none = { ios: { supported: false, xcode: false, runtime: false, helper: false, helperVersion: null }, android: { sdk: '/sdk', adb: true, emulator: true, device: true } }
    expect([iosReady(none), androidReady(none)]).toEqual([false, true])
    expect(androidReady({ ...none, android: { ...none.android, device: false } })).toBe(false)
  })
})
