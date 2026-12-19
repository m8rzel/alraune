// Fortschritt beim Abgleich vieler Datensätze: Schwelle (erst ab vielen Einträgen oder längerer Dauer), Drosselung
// (höchstens vier Meldungen je Sekunde), Zählung beim Senden/Holen über einen echten Server-Prozess und über „Nur Speicher“
// (Ordner), dazu der Klartext der Anzeige.
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { SyncProgress } from '@shared/api/sync'
import { countText, progressText, summarize } from '@shared/sync-progress'
import { SyncEngine } from '../src/main/sync/engine'
import { ShareService } from '../src/main/sync/share'
import { SyncProgressTracker } from '../src/main/sync/progress'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'
import { pair, SERVER, setupAccount, TestServer } from './robust-fixture'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Uhr und Zeitgeber von Hand: Zeit läuft nur, wenn der Test sie vorstellt */
function fakeClock() {
  let t = 1_000_000
  const timers: { at: number; fn: () => void; id: number }[] = []
  let next = 1
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      const id = next++
      timers.push({ at: t + ms, fn, id })
      return id
    },
    clearTimer: (id: unknown) => {
      const i = timers.findIndex((x) => x.id === id)
      if (i >= 0) timers.splice(i, 1)
    },
    advance(ms: number) {
      const end = t + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        const due = timers[0]
        if (!due || due.at > end) break
        timers.shift()
        t = due.at
        due.fn()
      }
      t = end
    },
    pending: () => timers.length
  }
}

describe('Fortschritt: Schwelle und Drosselung', () => {
  it('ein kleiner, schneller Abgleich meldet gar nichts', () => {
    const c = fakeClock()
    const emits: SyncProgress[][] = []
    const p = new SyncProgressTracker((x) => emits.push(x), c)
    p.begin('up:o1', 'prj1', 'up', 150)
    for (let i = 0; i < 150; i += 50) {
      c.advance(100)
      p.step('up:o1', 50)
    }
    p.end('up:o1')
    c.advance(5000)
    expect(emits).toEqual([])
    expect(c.pending()).toBe(0)
  })

  it('viele Einträge: sichtbar, höchstens vier Meldungen je Sekunde, am Ende eine leere Meldung', () => {
    const c = fakeClock()
    const emits: { at: number; items: SyncProgress[] }[] = []
    const p = new SyncProgressTracker((items) => emits.push({ at: c.now(), items }), c)
    p.begin('down:feed', null, 'down', 3000)
    // 3 000 Einträge in Stapeln zu 10 über 3 s: 300 Schritte
    for (let i = 0; i < 300; i++) {
      c.advance(10)
      p.step('down:feed', 10)
    }
    p.end('down:feed')
    c.advance(1000)
    // nie zwei Meldungen näher als 250 ms
    for (let i = 1; i < emits.length; i++) expect(emits[i].at - emits[i - 1].at).toBeGreaterThanOrEqual(250)
    // 3 s Lauf: höchstens eine Meldung je 250 ms (12) plus die erste und die leere am Ende
    expect(emits.length).toBeLessThanOrEqual(14)
    expect(emits.length).toBeGreaterThanOrEqual(8)
    // Anzahl steigt, Gesamtzahl steht
    const dones = emits.filter((e) => e.items.length).map((e) => e.items[0].done)
    expect([...dones].sort((a, b) => a - b)).toEqual(dones)
    expect(emits[0].items[0]).toMatchObject({ key: 'down:feed', direction: 'down', total: 3000, projectId: null })
    // fertig: eine leere Meldung, danach nichts mehr
    expect(emits[emits.length - 1].items).toEqual([])
    expect(emits.filter((e) => !e.items.length)).toHaveLength(1)
  })

  it('wenige Einträge, aber langsam: nach 2 s sichtbar, auch ohne weiteren Schritt', () => {
    const c = fakeClock()
    const emits: SyncProgress[][] = []
    const p = new SyncProgressTracker((x) => emits.push(x), c)
    p.begin('up:o1', 'prj1', 'up', 40)
    p.step('up:o1', 10)
    c.advance(1900)
    expect(emits).toEqual([])
    c.advance(200)
    expect(emits).toEqual([[{ key: 'up:o1', projectId: 'prj1', direction: 'up', done: 10, total: 40 }]])
    p.end('up:o1')
    c.advance(300)
    expect(emits[emits.length - 1]).toEqual([])
  })

  it('unbekannte Gesamtzahl: zählt bisherige Einträge gegen die Schwelle; Gesamtzahl nie unter erledigt', () => {
    const c = fakeClock()
    const emits: SyncProgress[][] = []
    const p = new SyncProgressTracker((x) => emits.push(x), c)
    p.begin('down:store:d1', null, 'down', null)
    p.step('down:store:d1', 150)
    expect(emits).toEqual([])
    c.advance(300)
    p.step('down:store:d1', 100)
    expect(emits.at(-1)).toEqual([{ key: 'down:store:d1', projectId: null, direction: 'down', done: 250, total: null }])
    p.setTotal('down:store:d1', 10)
    expect(p.list()[0].total).toBe(250)
    p.step('down:store:d1', 5)
    expect(p.list()[0].done).toBe(250)
    p.clear()
  })
})

describe('Fortschritt: Anzeige', () => {
  it('fasst Läufe je Projekt zusammen und schreibt Klartext ohne Fachwörter', () => {
    const items: SyncProgress[] = [
      { key: 'down:o1', projectId: 'p1', direction: 'down', done: 1200, total: 3000 },
      { key: 'up:o2', projectId: 'p2', direction: 'up', done: 250, total: 400 }
    ]
    const p1 = summarize(items, 'p1')!
    expect(p1).toMatchObject({ direction: 'down', done: 1200, total: 3000, fraction: 0.4 })
    expect(progressText(p1)).toBe('Wird abgeglichen – 1\u202f200 von 3\u202f000 Einträgen')
    expect(progressText(summarize(items, 'p2')!)).toBe('Wird hochgeladen – 250 von 400 Einträgen')
    expect(summarize(items, 'p3')).toBeNull()
    const all = summarize(items)!
    expect(all).toMatchObject({ direction: 'both', done: 1450, total: 3400 })
    expect(progressText(all)).toBe('Wird abgeglichen – 1\u202f450 von 3\u202f400 Einträgen')
    const open = summarize([{ key: 'k', projectId: null, direction: 'down', done: 1, total: null }])!
    expect(open.fraction).toBeNull()
    expect(progressText(open)).toBe('Wird abgeglichen – 1 Eintrag übernommen')
    expect(countText(20003)).toBe('20\u202f003')
    expect(countText(999)).toBe('999')
  })
})

interface CountedRun { key: string; projectId: string | null; total: number | null; done: number }

/** Zählt, was der Abgleich dem Fortschritt meldet: Gesamtzahl beim Beginn und Summe der Schritte je Lauf; Läufe mit Einträgen */
function count(e: SyncEngine): () => CountedRun[] {
  const runs: CountedRun[] = []
  const cur = (key: string) => runs.findLast((r) => r.key === key)
  const begin = e.progress.begin.bind(e.progress)
  const step = e.progress.step.bind(e.progress)
  const grow = e.progress.grow.bind(e.progress)
  vi.spyOn(e.progress, 'begin').mockImplementation((key, projectId, direction, total) => {
    runs.push({ key, projectId, total, done: 0 })
    begin(key, projectId, direction, total)
  })
  vi.spyOn(e.progress, 'step').mockImplementation((key, n = 1) => {
    const r = cur(key)
    if (r) r.done += n
    step(key, n)
  })
  vi.spyOn(e.progress, 'grow').mockImplementation((key, n) => {
    const r = cur(key)
    if (r && r.total !== null) r.total += n
    grow(key, n)
  })
  return () => runs.filter((r) => r.done > 0)
}

function fill(d: Device, root: string, name: string, threads: number, perThread: number) {
  const p = d.repo.createProject({ name, path: join(root, name) })
  d.repo.db.transaction(() => {
    for (let t = 0; t < threads; t++) {
      const th = d.repo.createThread({ projectId: p.id, title: `Faden ${t}`, harness: 'claude-code' })
      for (let m = 0; m < perThread; m++) d.repo.addMessage({ projectId: p.id, threadId: th.id, role: m % 2 ? 'thread' : 'user', content: `Nachricht ${t}/${m}` })
    }
  })()
  return p
}

describe.skipIf(!existsSync(SERVER))('Fortschritt: Zählung gegen einen echten Server', () => {
  const root = tempRoot()
  const server = new TestServer(root)
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    await server.start()
  })
  afterAll(async () => {
    await server.stop()
  })

  it('Senden zählt jeden Datensatz; das neue Gerät bekommt die Gesamtzahl vom Server und zählt bis dahin', { timeout: 120_000 }, async () => {
    const A = makeDevice(root, 'zaehl-a')
    const B = makeDevice(root, 'zaehl-b')
    const emitsA: SyncProgress[][] = []
    const emitsB: SyncProgress[][] = []
    const a = new SyncEngine({ repo: A.repo, dataDir: A.dataDir, deviceName: 'Gerät A', emitStatus: () => undefined, emitApplied: () => undefined, emitProgress: (x) => void emitsA.push(x) })
    const b = new SyncEngine({ repo: B.repo, dataDir: B.dataDir, deviceName: 'Gerät B', emitStatus: () => undefined, emitApplied: () => undefined, emitProgress: (x) => void emitsB.push(x) })
    await setupAccount(a, server, 'zaehl@example.invalid')
    a.stop()
    const p = fill(A, root, 'Zählprojekt', 12, 100)
    const runsA = count(a)
    await a.setProject(p.id, true)
    expect(a.status().error).toBeNull()
    const up = runsA().filter((r) => r.key.startsWith('up:'))
    expect(up).toHaveLength(1)
    const ua = up[0]
    // 1 Projekt + 12 Fäden + 1 200 Nachrichten (dazu ggf. Projekt-Einträge wie Gedächtnis)
    expect(ua.total).toBeGreaterThanOrEqual(1213)
    expect(ua.done).toBe(ua.total)
    expect(ua.projectId).toBe(p.id)
    // A hat über der Schwelle gemeldet, an der Projektzeile, am Ende leer
    expect(emitsA.some((x) => x.some((i) => i.projectId === p.id && i.direction === 'up'))).toBe(true)
    await sleep(400)
    expect(emitsA.at(-1)).toEqual([])
    const serverEntries = await server.logCount()

    await pair(a, b, server, 'zaehl@example.invalid')
    b.stop()
    const runsB = count(b)
    await b.syncNow()
    expect(b.status().error).toBeNull()
    expect(B.repo.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE project_id = ?').get(p.id)).toEqual({ n: 1200 })
    const feeds = runsB().filter((r) => r.key === 'down:feed')
    expect(feeds).toHaveLength(1)
    const feed = feeds[0]
    expect(feed.total).toBe(serverEntries)
    expect(feed.done).toBe(feed.total)
    // Alles gehörte zu einem Projekt: die Anzeige hing an dessen Zeile
    expect(emitsB.some((x) => x.some((i) => i.key === 'down:feed' && i.projectId === p.id && i.total === serverEntries))).toBe(true)
    await sleep(400)
    expect(emitsB.at(-1)).toEqual([])
    // Nachladen derselben Geschichte beginnt keinen zweiten, wieder bei null startenden Lauf
    expect(emitsB.flat().every((i) => i.key === 'down:feed')).toBe(true)
    // Abgleich ohne Änderung: kein Ereignis
    const before = emitsB.length
    await b.syncNow()
    await sleep(400)
    expect(emitsB.length).toBe(before)
    a.stop()
    b.stop()
  })
})

describe.skipIf(!existsSync(SERVER))('Fortschritt: geteiltes Projekt bei einem Konto mit eigenem Verlauf', () => {
  const root = tempRoot()
  const server = new TestServer(root)
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    await server.start()
  })
  afterAll(async () => {
    await server.stop()
  })

  it('Empfang eines geteilten Projekts: Anzeige an dessen Zeile, auch wenn eigene Einträge im selben Feed stehen', { timeout: 120_000 }, async () => {
    const A = makeDevice(root, 'teil-a')
    const B = makeDevice(root, 'teil-b')
    const emitsB: SyncProgress[][] = []
    const a = new SyncEngine({ repo: A.repo, dataDir: A.dataDir, deviceName: 'Gerät A', emitStatus: () => undefined, emitApplied: () => undefined })
    const b = new SyncEngine({ repo: B.repo, dataDir: B.dataDir, deviceName: 'Gerät B', emitStatus: () => undefined, emitApplied: () => undefined, emitProgress: (x) => void emitsB.push(x) })
    const sa = new ShareService(a, { repo: A.repo, emit: () => undefined })
    const sb = new ShareService(b, { repo: B.repo, emit: () => undefined })
    await setupAccount(a, server, 'teil-a@example.invalid')
    await setupAccount(b, server, 'teil-b@example.invalid')
    a.stop()
    b.stop()
    const p = fill(A, root, 'Geteiltes Zählprojekt', 6, 100)
    await a.setProject(p.id, true)
    // B hat danach eigenen Verlauf: sein Feed-Stand liegt hinter allen Einträgen von A
    const own = B.repo.createProject({ name: 'Eigenes', path: join(root, 'eigenes') })
    await b.setProject(own.id, true)
    expect((await sa.add(p.id, 'teil-b@example.invalid', 'editor')).scope).toBe('shared')
    await sa.maintain(true)
    await a.syncNow()
    const runsB = count(b)
    for (let i = 0; i < 3; i++) {
      await b.syncNow()
      await sb.maintain(true)
    }
    expect(B.repo.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE project_id = ?').get(p.id)).toEqual({ n: 600 })
    // Beim Teilen zieht das Projekt in einen neuen Bereich und kommt über den Feed: ein Lauf, Gesamtzahl vom Server,
    // an der Zeile des geteilten Projekts – obwohl im selben Feed auch die eigenen Einträge von B stehen
    const runs = runsB().filter((r) => r.key.startsWith('down:'))
    expect(runs).toHaveLength(1)
    expect(runs[0].total).toBeGreaterThanOrEqual(607)
    expect(runs[0].done).toBe(runs[0].total)
    expect(emitsB.some((x) => x.some((i) => i.projectId === p.id && i.total === runs[0].total))).toBe(true)
    a.stop()
    b.stop()
  })
})

describe('Fortschritt: „Nur Speicher“ (Ordner)', () => {
  it('Ablegen zählt jeden Eintrag eines Segments; Lesen zählt übernommene Einträge ohne Gesamtzahl', { timeout: 120_000 }, async () => {
    setVaultCipher(testVaultCipher)
    const root = tempRoot()
    const dir = join(root, 'speicher')
    mkdirSync(dir, { recursive: true })
    const A = makeDevice(root, 'sp-a')
    const B = makeDevice(root, 'sp-b')
    const a = new SyncEngine({ repo: A.repo, dataDir: A.dataDir, deviceName: 'Gerät A', emitStatus: () => undefined, emitApplied: () => undefined })
    const b = new SyncEngine({ repo: B.repo, dataDir: B.dataDir, deviceName: 'Gerät B', emitStatus: () => undefined, emitApplied: () => undefined })
    await a.storeConnect({ kind: 'folder', path: dir })
    const words = (await a.createKey()).words
    await a.confirmKey({ 1: words[1], 7: words[7], 20: words[20] })
    a.stop()
    const p = fill(A, root, 'Speicherprojekt', 5, 80)
    const runsA = count(a)
    await a.setProject(p.id, true)
    expect(a.status().error).toBeNull()
    const up = runsA().filter((r) => r.key.startsWith('up:store:'))
    expect(up).toHaveLength(1)
    expect(up[0].total).toBeGreaterThanOrEqual(406)
    expect(up[0].done).toBe(up[0].total)
    expect(up[0].projectId).toBe(p.id)

    await b.storeConnect({ kind: 'folder', path: dir })
    // vor dem Koppeln zählen: das neue Gerät liest gleich nach der Kopplung
    const runsB = count(b)
    const { text } = await b.pairStart()
    await a.pairInspect(text)
    await b.pairPoll()
    await a.pairInspect(text)
    b.pairConfirm()
    expect(await a.pairApprove(text)).toBe(true)
    expect((await b.pairPoll()).done).toBe(true)
    b.stop()
    await b.syncNow()
    expect(b.status().error).toBeNull()
    expect(B.repo.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE project_id = ?').get(p.id)).toEqual({ n: 400 })
    // gelesen wird ggf. in mehreren Durchgängen (Kopplung, Abgleich): zusammen genau, was A abgelegt hat
    const down = runsB().filter((r) => r.key.startsWith('down:store:'))
    expect(down.length).toBeGreaterThanOrEqual(1)
    expect(down.every((r) => r.total === null)).toBe(true)
    expect(down.reduce((n, r) => n + r.done, 0)).toBe(up[0].total)
    a.stop()
    b.stop()
  })
})
