// Pictures of the demo without a window: node buddy/sim/pictures.mjs <out.png> <scene,scene,…> [--small]. For the docs and for looking
// at a change before it goes onto a device.
import { createHmac } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { demoHost, DEMO, PROJECTS } from './demo.mjs'
import { SimDevice, toPng } from './device.mjs'

const [out, names, small] = process.argv.slice(2)
const device = new SimDevice({ target: small ? 'sim240' : 'sim' })
const more = device.size.units - 320
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const host = demoHost(device)
/** The device program needs a moment to start, longer on a busy computer. */
const until = async (ok, again = () => {}) => {
  for (let i = 0; !ok(); i++) {
    if (i > 100) throw new Error('The device does not answer')
    if (i % 10 === 0) again()
    await wait(50)
  }
}
await until(() => host.device, () => host.hello())
await until(() => host.pairing, () => host.startPairing())
let code = ''
for (let i = 0; !code; i++) {
  const c = String(i).padStart(6, '0')
  if (createHmac('sha256', c).update(`code|${host.nh}|${host.device.nd}`).digest('hex') === host.pairing.commit) code = c
}
host.enterCode(code)
await until(() => host.state === 'connected')
host.send(DEMO.state)
host.send(DEMO.limits)

const tab = (i) => device.tap(30 + i * 60, 295 + more)
const slide = async (dx) => {
  await device.frame()
  device.touch('down', 200, 58)
  for (let i = 1; i <= 8; i++) device.touch('move', 200 + (dx * i) / 8, 58)
  device.touch('up', 200 + dx, 58)
}
const icons = () => wait(700)
const SCENES = {
  limits: () => tab(2),
  talk: async () => (host.showProjects(), await tab(3), await icons()),
  few: async () => (host.showProjects(PROJECTS.slice(0, 3)), await tab(3), await icons()),
  chosen: async () => (host.showProjects(), await tab(3), await icons(), await slide(-160), await device.tap(120, 58)),
  end: async () => (host.showProjects(), await tab(3), await icons(), await slide(-190), await slide(-190), await slide(-190), await device.tap(210, 58)),
  letters: async () => (host.send({ t: 'projects', list: PROJECTS.map((p, i) => ({ k: `p${i + 1}`, n: p.n })) }), await tab(3)),
  listen: async () => (host.showProjects(), await tab(3), await icons(), await device.tap(120, 158 + more / 2), host.send({ t: 'voice', phase: 'listen' }), await wait(300))
}
// The settings: gear on the start page, then the rows (44 high, 6 apart, from 44)
const row = (i, x = 120) => device.tap(x, 66 + i * 50)
const settings = async (page) => {
  host.send({ t: 'host', n: 'Mac im Arbeitszimmer' })
  await tab(0)
  await device.tap(220, 18)
  if (page !== undefined) await row(page)
}
const scroll = async () => {
  device.touch('down', 60, 250)
  for (let y = 240; y >= 20; y -= 20) device.touch('move', 60, y)
  device.touch('up', 60, 20)
}
Object.assign(SCENES, {
  home: () => (device.power(3890, false), tab(0)),
  settings: () => (device.power(3890, false), settings()),
  sound: () => settings(0),
  sound2: async () => (await settings(0), await scroll()),
  display: () => settings(1),
  device: () => (device.power(4120, true), settings(2)),
  wifi: async () => (host.send({ t: 'net', host: 'Mac', port: 23456, ips: [] }), host.send({ t: 'set', wifi: true }), await settings(3)),
  password: async () => {
    await SCENES.wifi()
    await row(1)
    for (const x of [12, 60, 108]) await device.tap(x, 335 + more - 175)
    device.touch('down', 132, 335 + more - 175)
  },
  network: async () => {
    device.touch('up', 0, 0)
    host.send({ t: 'wifi_add', n: 'Heimnetz', p: 'geheim123' })
    await wait(150)
    await settings(3)
    await row(1)
  },
  joined: () => settings(3),
  reset: async () => (await settings(2), await device.tap(120, 284))
})
const frames = []
for (const n of names.split(',')) {
  // Back to the start from whatever the scene before left open
  for (let i = 0; i < 3; i++) await device.tap(20, 18)
  await SCENES[n]()
  await wait(60)
  frames.push(await device.frame())
}
writeFileSync(out, toPng(frames, device.size, small ? 2 : 1.5, 14))
device.close()
