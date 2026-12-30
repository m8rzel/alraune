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
const frames = []
for (const n of names.split(',')) {
  await SCENES[n]()
  await wait(60)
  frames.push(await device.frame())
}
writeFileSync(out, toPng(frames, device.size, small ? 2 : 1.5, 14))
device.close()
