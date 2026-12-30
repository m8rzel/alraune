// A Mac without the app: the real host session (src/main/buddy/session.ts) with made-up content, for the viewer and for pictures.
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const bundle = await rolldown({ input: fileURLToPath(new URL('../../src/main/buddy/session.ts', import.meta.url)), platform: 'node' })
const { output } = await bundle.generate({ format: 'esm' })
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
      { a: 'CX', n: 'Codex', w: [{ l: '5 h', left: 7, at: '15:05' }, { l: '7 d', left: 41, at: '04.01.' }] }
    ]
  },
  projects: { t: 'projects', list: [{ k: 'p1', n: 'Webshop' }, { k: 'p2', n: 'Vereinsseite' }] },
  permission: { t: 'card', k: 'c1', perm: true, title: 'Befehl ausführen', text: 'npm test', ro: false, opts: [{ k: 'a', l: 'Einmal erlauben' }, { k: 'b', l: 'Ablehnen' }], more: 1 },
  question: { t: 'card', k: 'c2', perm: false, title: 'Wo soll das Menü auf dem Handy sitzen?', text: '', ro: false, opts: [{ k: 'a', l: 'Unten als Leiste' }, { k: 'b', l: 'Oben links' }, { k: 'c', l: 'Such du aus' }], more: 0 },
  onMac: { t: 'card', k: 'c3', perm: true, title: 'Änderungen hochladen', text: 'Startseite für kleine Bildschirme anpassen', ro: true, opts: [], more: 0 }
}

/** Connects a demo Mac to a device (SimDevice). on(message) gets what the device says. */
export function demoHost(device, on = () => {}) {
  let paired = null
  const session = new BuddySession({ write: (l) => device.write(l), paired: () => paired, savePaired: (b) => (paired = b), lang: () => 'de', onState: () => {}, onMessage: on })
  device.onLine = (l) => session.receive(l)
  return session
}
