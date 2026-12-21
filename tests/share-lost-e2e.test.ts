// Entferntes Mitglied (echter Server aus server/dist/server.js, zwei Personen): Die lokale Kopie bleibt, das Projekt
// wird gekennzeichnet („nicht mehr geteilt“), auch wenn die Entfernung erst beim Senden auffällt (404). „Als eigenes
// Projekt behalten“ löst die Zuordnung; erneut aufgenommen gleicht es wieder ab. Ohne gebauten Server wird übersprungen.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SyncEngine } from '../src/main/sync/engine'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 50000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const ALICE = 'alice@example.invalid'
const BOB = 'bob@example.invalid'

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()

async function codeFor(email: string, after: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Kein Anmeldecode im Server-Log')
}

interface Person {
  d: Device
  e: SyncEngine
  share: ShareService
  /** Gemeldete Abgleichs-Ergebnisse: Projekt, Threads, Projekt-Chat betroffen */
  applied: { projectId: string; threads: string[]; chat: boolean }[]
}

function person(d: Device): Person {
  const applied: Person['applied'] = []
  const e = new SyncEngine({
    repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined,
    emitApplied: (projectId, threads, _created, chat) => void applied.push({ projectId, threads, chat: !!chat })
  })
  return { d, e, share: new ShareService(e, { repo: d.repo, emit: () => undefined }), applied }
}

async function setup(p: Person, email: string): Promise<void> {
  await p.e.setStorage({ mode: 'server', url: URL_ })
  const at = log.length
  await p.e.requestCode(email)
  await p.e.verifyCode(await codeFor(email, at))
  const { words } = await p.e.createKey()
  await p.e.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
  expect(p.e.status().phase).toBe('ready')
}

async function settle(...ps: Person[]): Promise<void> {
  for (let i = 0; i < 3; i++)
    for (const p of ps) {
      await p.e.syncNow()
      await p.share.maintain(true)
    }
}

const msgs = (p: Person, projectId: string): string[] =>
  (p.d.repo.db.prepare('SELECT content FROM messages WHERE project_id = ? ORDER BY created_at').all(projectId) as { content: string }[]).map((r) => r.content)

const activeRow = (p: Person, projectId: string): number | null => p.e.objectRow(projectId)?.active ?? null

describe.skipIf(!existsSync(SERVER))('Entferntes Mitglied behält seine Kopie (echter Server)', () => {
  const people: Person[] = []
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    proc = spawn(process.execPath, [SERVER], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(PORT), HOST: '127.0.0.1', SQLITE_PATH: join(root, 'server.db'), BLOB_DIR: join(root, 'blobs'), MAIL_MODE: 'log', RATE_LIMITS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    proc.stdout!.on('data', (b) => (log += b))
    proc.stderr!.on('data', (b) => (log += b))
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${URL_}/v1/info`).then((r) => r.ok).catch(() => false)) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Server startet nicht:\n' + log)
  })
  afterAll(() => {
    for (const p of people) p.e.stop()
    proc?.kill()
  })

  it('Entfernen erkennen (Bereichsliste und 404 beim Senden), behalten, wieder aufnehmen', async () => {
    const a = person(makeDevice(root, 'alice'))
    const b = person(makeDevice(root, 'bob'))
    people.push(a, b)
    await setup(a, ALICE)
    await setup(b, BOB)

    // Zwei geteilte Projekte von Alice mit Bob
    const p1 = a.d.repo.createProject({ name: 'Eins', path: join(root, 'a-eins') })
    const t1 = a.d.repo.createThread({ projectId: p1.id, title: 'T1', harness: 'claude-code' })
    a.d.repo.addMessage({ projectId: p1.id, threadId: t1.id, role: 'user', content: 'Hallo aus Eins' })
    const p2 = a.d.repo.createProject({ name: 'Zwei', path: join(root, 'a-zwei') })
    const t2 = a.d.repo.createThread({ projectId: p2.id, title: 'T2', harness: 'claude-code' })
    a.d.repo.addMessage({ projectId: p2.id, threadId: t2.id, role: 'user', content: 'Hallo aus Zwei' })
    const code = (await a.share.lookup(BOB))!.safetyCode
    await a.share.add(p1.id, BOB, 'editor', code)
    await a.share.add(p2.id, BOB, 'editor', code)
    await settle(a, b)
    expect(msgs(b, p1.id)).toContain('Hallo aus Eins')
    expect(msgs(b, p2.id)).toContain('Hallo aus Zwei')
    expect(b.e.lostAccess(p1.id)).toBeNull()
    // Eigenes Projekt von Bob bleibt unberührt
    const own = b.d.repo.createProject({ name: 'Bobs eigenes', path: join(root, 'b-eigen') })
    await b.e.setProject(own.id, true)

    // 1) Entfernt, Bob gleicht danach ab: Bereich fehlt in /v1/spaces → gekennzeichnet, Kopie bleibt
    const bobAcc = (await a.share.get(p1.id)).members.find((m) => m.email === BOB)!.account
    await a.share.remove(p1.id, bobAcc)
    await settle(a)
    await b.e.syncNow()
    expect(b.e.lostAccess(p1.id)).toBeTruthy()
    expect(activeRow(b, p1.id)).toBe(0)
    expect(msgs(b, p1.id)).toContain('Hallo aus Eins')
    expect(b.e.status().error).toBeNull()
    expect(b.e.lostAccess(own.id)).toBeNull()
    expect(b.e.lostAccess(p2.id)).toBeNull()
    // Alice ist nicht betroffen
    expect(a.e.lostAccess(p1.id)).toBeNull()

    // 2) Entfernung fällt erst beim Senden auf (Bereiche noch vom Stand davor): 404 → gekennzeichnet, kein Abgleichsfehler
    // Live-Verbindung zu: sonst stößt die Meldung des Servers sofort einen Abgleich samt Bereichsliste an
    b.e.stop()
    await new Promise((r) => setTimeout(r, 50))
    const bobAcc2 = (await a.share.get(p2.id)).members.find((m) => m.email === BOB)!.account
    await a.share.remove(p2.id, bobAcc2)
    b.d.repo.addMessage({ projectId: p2.id, threadId: t2.id, role: 'user', content: 'Bob schreibt noch' })
    const priv = b.e as unknown as { serial<T>(fn: () => Promise<T>): Promise<T>; push(): Promise<void> }
    await priv.serial(() => priv.push())
    expect(b.e.lostAccess(p2.id)).toBeTruthy()
    expect(activeRow(b, p2.id)).toBe(0)
    expect(msgs(b, p2.id)).toContain('Bob schreibt noch')
    await b.e.syncNow()
    expect(b.e.status().error).toBeNull()

    // 3) „Als eigenes Projekt behalten“: Kennzeichnung und Zuordnung weg, Projekt und Nachrichten bleiben
    expect(await b.e.keepLocal(p2.id)).toBe(true)
    expect(b.e.lostAccess(p2.id)).toBeNull()
    expect(b.e.objectRow(p2.id)).toBeNull()
    expect(msgs(b, p2.id)).toContain('Bob schreibt noch')
    expect(await b.e.keepLocal(p2.id)).toBe(false)

    // 4) Wieder aufgenommen: gleicht wieder ab, Kennzeichnung verschwindet
    await a.share.add(p1.id, BOB, 'editor', code)
    a.d.repo.addMessage({ projectId: p1.id, threadId: t1.id, role: 'user', content: 'Wieder dabei' })
    await settle(a, b)
    expect(b.e.lostAccess(p1.id)).toBeNull()
    expect(activeRow(b, p1.id)).toBe(1)
    expect(msgs(b, p1.id)).toContain('Wieder dabei')
    // Nur Thread-Nachrichten: der Projekt-Chat gilt nicht als geändert; eine Projekt-Chat-Nachricht meldet ihn (chat.changed)
    expect(b.applied.some((x) => x.projectId === p1.id && x.threads.includes(t1.id))).toBe(true)
    b.applied.length = 0
    a.d.repo.addMessage({ projectId: p1.id, threadId: t1.id, role: 'user', content: 'Nur im Thread' })
    await settle(a, b)
    expect(b.applied.filter((x) => x.projectId === p1.id).every((x) => !x.chat)).toBe(true)
    a.d.repo.addMessage({ projectId: p1.id, threadId: null, role: 'user', content: 'Im Projekt-Chat' })
    await settle(a, b)
    expect(msgs(b, p1.id)).toContain('Im Projekt-Chat')
    expect(b.applied.some((x) => x.projectId === p1.id && x.chat)).toBe(true)
    expect(a.e.status().error).toBeNull()
    expect(b.e.status().error).toBeNull()
  }, 120_000)
})
