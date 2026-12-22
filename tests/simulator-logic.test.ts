import { describe, expect, it } from 'vitest'
import { codecOf, SIM_TAG } from '@shared/api/simulator'
import de from '@shared/i18n/de'
import { mergeSimActivity, SIM_ACTION_LABELS } from '../src/main/simulator/activity'
import { elementAtPoint, formatElements, listElements, tapPoint, type UiNode } from '../src/main/simulator/elements'
import { inputLine, isRun, parseBootIds, parseDeviceList, parseFrame } from '../src/main/simulator/ios-driver'
import { Fingers, InputQueue } from '../mobile/src/lib/simInput'
import type { SimInput } from '../mobile/src/api/contract'
import { FrameSplitter, JpegSplitter } from '../src/main/simulator/stream'
import { edgeAt, fitScale, toDeviceDelta, toDevicePoint, turned, zoomStep } from '../src/renderer/src/components/simulator/geometry'

const screen = { width: 402, height: 874 }
const chunk = (tag: number, body: Buffer) => {
  const head = Buffer.alloc(5)
  head.writeUInt32BE(body.length + 1, 0)
  head[4] = tag
  return Buffer.concat([head, body])
}
const node = (n: Partial<UiNode>): UiNode => ({ role: 'AXGroup', frame: { x: 0, y: 0, width: 402, height: 874 }, children: [], ...n })

describe('picture stream', () => {
  it('puts frames together again however the pipe cuts them', () => {
    const data = Buffer.concat([chunk(SIM_TAG.config, Buffer.from([1, 0x64, 0, 0x33])), chunk(SIM_TAG.key, Buffer.alloc(300, 7)), chunk(SIM_TAG.delta, Buffer.alloc(0))])
    for (const size of [1, 3, 5, 64, data.length]) {
      const got: [number, number][] = []
      const s = new FrameSplitter((tag, d) => got.push([tag, d.length]))
      for (let i = 0; i < data.length; i += size) expect(s.push(data.subarray(i, i + size))).toBe(true)
      expect(got).toEqual([[1, 4], [2, 300], [3, 0]])
    }
  })
  it('takes the small pictures for the iPhone out of the multipart answer', () => {
    const part = (body: string) => `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${body.length}\r\n\r\n${body}\r\n`
    const data = Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n\r\n${part('eins')}${part('a\r\n\r\nb')}`, 'latin1')
    for (const size of [1, 7, data.length]) {
      const got: string[] = []
      const s = new JpegSplitter((d) => got.push(d.toString('latin1')))
      for (let i = 0; i < data.length; i += size) expect(s.push(data.subarray(i, i + size))).toBe(true)
      expect(got).toEqual(['eins', 'a\r\n\r\nb'])
    }
    expect(new JpegSplitter(() => {}).push(Buffer.alloc(20_000, 65))).toBe(false)
  })
  it('reports a damaged stream', () => {
    expect(new FrameSplitter(() => {}).push(Buffer.from([0xff, 0xff, 0xff, 0xff, 1]))).toBe(false)
    expect(new FrameSplitter(() => {}).push(Buffer.from([0, 0, 0, 0, 1]))).toBe(false)
  })
  it('reads the codec from the configuration', () => expect(codecOf(new Uint8Array([1, 0x64, 0x00, 0x33]))).toBe('avc1.640033'))
})

describe('devices and input', () => {
  it('every run of a device has its own identity, taken from the process list', () => {
    const id = '11111111-2222-3333-4444-555555555555'
    const line = (pid: number, time: string) => `${pid} Tue Dec 22 ${time} 2026     launchd_sim /Users/x/Library/Developer/CoreSimulator/Devices/${id}/data/var/run/launchd_bootstrap.plist`
    const first = parseBootIds(`    1 Tue Dec 22 08:00:00 2026     /sbin/launchd\n${line(96945, '10:00:18')}\n`)
    expect([...first]).toEqual([[id, '96945 Tue Dec 22 10:00:18 2026']])
    expect(parseBootIds(line(97326, '10:00:28')).get(id)).not.toBe(first.get(id))
    // The gate in front of every shutdown: only exactly this run, never an unknown one
    const run = { udid: id, boot: first.get(id)! }
    expect(isRun(first, run)).toBe(true)
    expect(isRun(parseBootIds(line(97326, '10:00:28')), run)).toBe(false)
    expect(isRun(new Map(), run)).toBe(false)
    expect(isRun(new Map(), { udid: id, boot: '' })).toBe(false)
    // The same process number again is still a different run
    expect(parseBootIds(line(96945, '11:00:00')).get(id)).not.toBe(first.get(id))
  })
  it('lists available iOS devices, running ones first', () => {
    const list = parseDeviceList({
      runtimes: [{ identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2', name: 'iOS 27.2' }],
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-27-2': [
          { udid: 'A', name: 'iPhone 17', state: 'Shutdown', isAvailable: true },
          { udid: 'B', name: 'iPad Air', state: 'Shutdown', isAvailable: true, deviceTypeIdentifier: 'x.iPad-Air' },
          { udid: 'C', name: 'Mein Gerät', state: 'Booted', isAvailable: true, deviceTypeIdentifier: 'x.iPhone-18' },
          { udid: 'D', name: 'iPhone alt', state: 'Shutdown', isAvailable: false }
        ],
        'com.apple.CoreSimulator.SimRuntime.watchOS-13-0': [{ udid: 'W', name: 'Watch', state: 'Booted', isAvailable: true }]
      }
    })
    expect(list.map((d) => [d.udid, d.family, d.state])).toEqual([['C', 'iphone', 'booted'], ['A', 'iphone', 'shutdown'], ['B', 'ipad', 'shutdown']])
    expect(list[0].runtime).toBe('iOS 27.2')
  })
  it('sends the screen size and, for system gestures, the edge', () => {
    expect(JSON.parse(inputLine(screen, { type: 'down', x: 5, y: 9 }))).toEqual({ type: 'touch1-down', x: 5, y: 9, ...screen })
    expect(JSON.parse(inputLine(screen, { type: 'up', x: 5, y: 870, edge: 'bottom' })).edge).toBe('bottom')
    expect(JSON.parse(inputLine(screen, { type: 'key', code: 'KeyZ', modifiers: ['shift'] }))).toEqual({ type: 'key', code: 'KeyZ', modifiers: ['shift'] })
    expect(inputLine(screen, { type: 'button', name: 'home' }).endsWith('\n')).toBe(true)
  })
  it('keeps only side buttons in the frame', () => {
    const f = parseFrame({ composite: { width: 454, height: 908 }, screen: { x: 27, y: 18, width: 400, height: 872 }, innerCornerRadius: 62, buttonMargins: { left: 0, top: 0 }, buttons: [{ name: 'power', anchor: 'right', offset: { x: 0, y: 262 } }, { name: 'home', anchor: 'bottom', offset: { x: 0, y: 0 } }] }, null)
    expect(f.buttons).toEqual([{ name: 'power', side: 'right', y: 262 }])
  })
})

describe('elements', () => {
  const tree = node({
    children: [
      node({ role: 'AXButton', label: 'Weiter', frame: { x: 20, y: 860, width: 100, height: 40 } }),
      node({ role: 'AXTextField', subrole: 'AXSecureTextField', label: 'Passwort', value: 'geheim', frame: { x: 20, y: 100, width: 300, height: 40 } }),
      node({ role: 'AXStaticText', label: 'Weg', frame: { x: 0, y: 900, width: 10, height: 10 } }),
      node({ role: 'AXButton', label: 'Versteckt', hidden: true })
    ]
  })
  it('lists what is visible and never the content of password fields', () => {
    const list = listElements(tree, screen)
    expect(list.map((e) => e.label)).toEqual(['Weiter', 'Passwort'])
    expect(list[1]).toMatchObject({ secure: true, value: '' })
    expect(formatElements('App', { ...screen, orientation: 'portrait' }, list)).not.toContain('geheim')
  })
  it('hits the visible part and the smallest element', () => {
    expect(tapPoint({ x: 20, y: 860, width: 100, height: 40 }, screen)).toEqual({ x: 70, y: 867 })
    const list = listElements(node({ children: [node({ label: 'Karte', frame: { x: 0, y: 0, width: 200, height: 200 }, children: [node({ role: 'AXButton', label: 'Knopf', frame: { x: 10, y: 10, width: 40, height: 20 } })] })] }), screen)
    expect(elementAtPoint(list, 20, 20)?.label).toBe('Knopf')
    expect(elementAtPoint(list, 150, 150)?.label).toBe('Karte')
    expect(elementAtPoint(list, 390, 800)).toBeNull()
  })
})

describe('geometry of the tab', () => {
  const at = (x: number, y: number, o: Parameters<typeof toDevicePoint>[3]) => {
    const land = o.startsWith('landscape')
    return toDevicePoint({ x, y }, { left: 100, top: 50, width: land ? 874 : 402, height: land ? 402 : 874 }, screen, o)
  }
  it('leads the pointer back to the axes of the device in every rotation', () => {
    expect(at(110, 70, 'portrait')).toEqual({ x: 10, y: 20 })
    // Turned clockwise: the top of the device is on the right, its left edge on top
    expect(at(100 + 874 - 20, 50 + 10, 'landscape-left')).toEqual({ x: 10, y: 20 })
    expect(at(100 + 20, 50 + 402 - 10, 'landscape-right')).toEqual({ x: 10, y: 20 })
    expect(at(100 + 392, 50 + 854, 'portrait-upside-down')).toEqual({ x: 10, y: 20 })
    expect(at(0, 0, 'portrait')).toEqual({ x: 0.5, y: 0.5 })
  })
  it('turns movements, zoom and orientation', () => {
    const d = toDeviceDelta({ x: 0, y: -50 }, 0.5, 'landscape-left')
    expect(d.x).toBeCloseTo(-100)
    expect(d.y).toBeCloseTo(0)
    expect(turned('portrait', true)).toBe('landscape-left')
    expect(turned('portrait', false)).toBe('landscape-right')
    expect([zoomStep(0.7, 1), zoomStep(0.7, -1), zoomStep(2, 1)]).toEqual([0.75, 0.67, 2])
    expect(fitScale({ width: 1000, height: 454 }, { width: 454, height: 908 }, false)).toBe(0.5)
    expect(fitScale({ width: 454, height: 1000 }, { width: 454, height: 908 }, true)).toBe(0.5)
  })
  it('recognises system gestures only right at the edge', () => {
    expect([edgeAt({ x: 200, y: 870 }, screen), edgeAt({ x: 2, y: 400 }, screen), edgeAt({ x: 200, y: 400 }, screen)]).toEqual(['bottom', 'left', undefined])
  })
})

describe('step cards', () => {
  const now = new Date('2026-12-22T10:00:00Z')
  it('collects steps on the same device and keeps the last picture', () => {
    const a = mergeSimActivity(null, 'iPhone', { action: 'screenshot', thumbnail: 'data:x' }, now)
    expect(a.append).toBe(false)
    const last = { kind: 'activity', meta: a.meta } as never
    const b = mergeSimActivity(last, 'iPhone', { action: 'tap', detail: 'Weiter' }, new Date(now.getTime() + 1000))
    expect(b).toMatchObject({ append: true, meta: { action: 'tap', thumbnail: 'data:x' } })
    expect(b.meta.steps).toHaveLength(2)
    expect(mergeSimActivity(last, 'iPad', { action: 'tap' }, now).append).toBe(false)
    expect(mergeSimActivity(last, 'iPhone', { action: 'tap' }, new Date(now.getTime() + 6 * 60_000)).append).toBe(false)
  })
  it('has a German label for every step', () => {
    for (const l of Object.values(SIM_ACTION_LABELS)) expect(de[l], l).toBeTruthy()
  })
})

describe('fingers on the iPhone', () => {
  const run = (steps: ({ x: number; y: number }[] | 'end' | 'hold')[]) => {
    const got: string[] = []
    const f = new Fingers(screen, (i) => got.push('edge' in i && i.edge ? `${i.type}@${i.edge}` : i.type))
    for (const s of steps) s === 'end' ? f.end() : s === 'hold' ? f.hold() : f.update(s)
    return got
  }
  const p = { x: 100, y: 200 }
  it('turns touches into one finger, a pinch and gestures from the edge', () => {
    expect(run([[p], [p], 'hold', 'end'])).toEqual(['down', 'move', 'move', 'up'])
    expect(run([[p], [p, p], [p, p], [p], [p], 'end', [p], 'end'])).toEqual(['down', 'up', 'down2', 'move2', 'up2', 'down', 'up'])
    expect(run([[{ x: 200, y: 870 }], [p], 'end'])).toEqual(['down@bottom', 'move@bottom', 'up@bottom'])
    expect(run(['hold', 'end'])).toEqual([])
  })
  it('sends one request at a time, merges waiting movements and drops the rest after an error', async () => {
    const batches: SimInput[][] = []
    let done: ((err?: Error) => void) | null = null
    const errors: unknown[] = []
    const q = new InputQueue((b) => (batches.push(b), new Promise<void>((res, rej) => (done = (e) => (e ? rej(e) : res())))), (e) => errors.push(e))
    q.push({ type: 'down', ...p })
    q.push({ type: 'move', x: 1, y: 1 })
    q.push({ type: 'move', x: 2, y: 2 })
    q.push({ type: 'up', x: 2, y: 2 })
    done!()
    await new Promise((r) => setTimeout(r))
    expect(batches.map((b) => b.map((i) => i.type))).toEqual([['down'], ['move', 'up']])
    q.push({ type: 'key', code: 'Enter' })
    done!(new Error('weg'))
    await new Promise((r) => setTimeout(r))
    expect(batches).toHaveLength(2)
    expect(errors).toHaveLength(1)
  })
})
