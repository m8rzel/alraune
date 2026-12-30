// A Mac without the app: the real host session (src/main/buddy/session.ts) with made-up content, for the viewer and for pictures.
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const bundle = await rolldown({ input: fileURLToPath(new URL('../../src/main/buddy/session.ts', import.meta.url)), platform: 'node' })
const { output } = await bundle.generate({ format: 'esm' })
// Icons as the app makes them; the images here are drawn, not read from files
const look = await rolldown({ input: fileURLToPath(new URL('../../src/main/buddy/look.ts', import.meta.url)), platform: 'node' })
const { drawIcon, lookOf } = await import('data:text/javascript;base64,' + Buffer.from((await look.generate({ format: 'esm' })).output[0].code).toString('base64'))

const { BuddySession } = await import('data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64'))

export const DEMO = {
  state: {
    t: 'state', lang: 'de', now: '14:32', mood: 'work', run: 2, wait: 0, done: 1,
    threads: [
      { m: 'run', t: 'Rechnungen als PDF exportieren' },
      { m: 'run', t: 'Suche beschleunigen' },
      { m: 'done', t: 'Startseite für kleine Bildschirme anpassen' }
    ]
  },
  limits: {
    t: 'limits',
    rows: [
      { a: 'CC', n: 'Privat', w: [{ l: '5 h', left: 62, at: '16:10' }, { l: '7 d', left: 28, at: 'Fr 09:00' }] },
      { a: 'CC', n: 'Arbeit', w: [{ l: '5 h', left: 91, at: '18:45' }, { l: '7 d', left: 74, at: 'So 11:00' }] },
      { a: 'CX', n: 'Codex', o: 'Di 11:01', w: [{ l: '5 h', left: 100, at: 'Mi 15:05' }, { l: '7 d', left: 7, at: '04.01.' }] }
    ]
  },
  permission: { t: 'card', k: 'c1', perm: true, title: 'Befehl ausführen', text: 'npm test', ro: false, opts: [{ k: 'a', l: 'Einmal erlauben' }, { k: 'b', l: 'Ablehnen' }], more: 1 },
  question: { t: 'card', k: 'c2', perm: false, title: 'Wo soll das Menü auf dem Handy sitzen?', text: '', ro: false, opts: [{ k: 'a', l: 'Unten als Leiste' }, { k: 'b', l: 'Oben links' }, { k: 'c', l: 'Such du aus' }], more: 0 },
  onMac: { t: 'card', k: 'c3', perm: true, title: 'Änderungen hochladen', text: 'Startseite für kleine Bildschirme anpassen', ro: true, opts: [], more: 0 }
}

/** Made-up logo as Electron would hand it out (BGRA, multiplied with alpha): shape(x, y) with 0 … 1 gives [r, g, b] or null = see-through. */
const logo = (shape) => (edge) => {
  const data = Buffer.alloc(edge * edge * 4)
  const n = 4
  for (let i = 0; i < edge * edge; i++) {
    const sum = [0, 0, 0, 0]
    for (let s = 0; s < n * n; s++) {
      const c = shape(((i % edge) + ((s % n) + 0.5) / n) / edge, (Math.floor(i / edge) + (Math.floor(s / n) + 0.5) / n) / edge)
      if (c) [c[2], c[1], c[0], 255].forEach((v, k) => (sum[k] += v))
    }
    sum.forEach((v, k) => (data[i * 4 + k] = v / (n * n)))
  }
  return { width: edge, height: edge, data }
}
const inside = (x, y, r) => Math.hypot(x - 0.5, y - 0.5) < r
const LOGOS = {
  // White and see-through, black and see-through, very light and filled, colourful and filled
  hell: logo((x, y) => (inside(x, y, 0.46) && !inside(x, y, 0.26) ? [255, 255, 255] : null)),
  dunkel: logo((x, y) => (Math.abs(x - 0.5) + Math.abs(y - 0.5) < 0.48 && !(Math.abs(x - 0.5) < 0.1) ? [12, 12, 14] : null)),
  weiss: logo((x, y) => (Math.abs(x - 0.5) < 0.12 && y > 0.2 && y < 0.8 ? [235, 210, 120] : [252, 252, 252])),
  bunt: logo((x, y) => (inside(x, y, 0.3) ? [255, 214, 64] : x + y < 1 ? [226, 60, 92] : [58, 84, 214])),
  welle: logo((x, y) => (y > 0.55 + 0.12 * Math.sin(x * 9) ? [20, 140, 150] : [14, 40, 66]))
}
const project = (n, color, o = {}) => ({ n, color, ...o })
export const PROJECTS = [
  project('Webshop', '#3e63ff', { image: 'bunt' }),
  project('Vereinsseite', '#2f9e5b', { symbol: 'leaf' }),
  project('Kundenportal', '#b8433a'),
  project('Lichtstudio', '#8a63d2', { image: 'hell' }),
  project('Atelier Nord', '#c2701c', { image: 'dunkel' }),
  project('Rakete', '#d2456f', { symbol: 'rocket' }),
  project('Hafenkarte', '#1c8f9e', { image: 'welle' }),
  project('Notenblatt', '#c2a01c', { image: 'weiss' }),
  project('Datenbank Archiv', '#5b6b7f', { symbol: 'database' }),
  project('Übersetzer', '#6d8f1c'),
  project('Werkstatt', '#8f5a1c', { symbol: 'wrench' }),
  project('Labor', '#1c6d8f', { symbol: 'flask' }),
  project('Bot-Baukasten', '#7f1c8f', { symbol: 'bot' }),
  project('Weltkarte', '#1c8f4d', { symbol: 'globe' })
]
/** The list as a device gets it that asked for icons of this size (edge), otherwise as an older one. */
export function projectMessages(list, edge) {
  const icons = {}
  const rows = list.map((p, i) => {
    const source = { symbol: p.symbol, image: p.image && `${p.image}-1`, color: p.color }
    const l = lookOf(source, edge ?? 32)
    if (l.icon) icons[l.icon] = () => drawIcon(source, edge, LOGOS[p.image])
    return { k: `p${i + 1}`, n: p.n, ...(edge ? { c: l.bg, f: l.fg, ...(l.icon ? { i: l.icon } : {}) } : {}) }
  })
  return { message: { t: 'projects', list: rows }, icons }
}

/** Connects a demo Mac to a device (SimDevice). on(message) gets what the device says. */
export function demoHost(device, on = () => {}) {
  let paired = null
  let icons = {}
  const session = new BuddySession({
    write: (l) => device.write(l),
    paired: () => paired,
    savePaired: (b) => (paired = b),
    lang: () => 'de',
    onState: () => {},
    onMessage: (m) => {
      if (m.t === 'icon') session.send({ t: 'icon', i: m.i, d: icons[m.i]?.().toString('base64') })
      on(m)
    }
  })
  session.showProjects = (list = PROJECTS) => {
    const p = projectMessages(list, session.device?.icons)
    icons = p.icons
    session.send(p.message)
  }
  device.onLine = (l) => session.receive(l)
  return session
}
