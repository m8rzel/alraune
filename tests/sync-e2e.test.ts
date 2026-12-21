// Ende-zu-Ende: zwei (drei) Geräte mit eigenem Datenordner gleichen über einen echten Sync-Server ab.
// Der Server läuft als eigener Prozess aus server/dist/server.js (SQLite in einem Wegwerf-Ordner, Codes im Log).
// Ohne gebauten Server wird übersprungen: cd server && npm install && npm run build
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SyncEngine } from '../src/main/sync/engine'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 48000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const EMAIL = 'test@example.invalid'

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()

async function codeFor(email: string, after: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace('.', '\\.')}: (\\d{6,10})`, 'g'))].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Kein Anmeldecode im Server-Log')
}

function engine(d: Device): SyncEngine {
  return new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined, emitApplied: () => undefined })
}

async function signIn(e: SyncEngine): Promise<void> {
  await e.setStorage({ mode: 'server', url: URL_ })
  const at = log.length
  await e.requestCode(EMAIL)
  await e.verifyCode(await codeFor(EMAIL, at))
}

describe.skipIf(!existsSync(SERVER))('Sync zwischen zwei Testinstanzen', () => {
  const engines: SyncEngine[] = []
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    proc = spawn(process.execPath, [SERVER], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(PORT), HOST: '127.0.0.1', SQLITE_PATH: join(root, 'server.db'), BLOB_DIR: join(root, 'blobs'), MAIL_MODE: 'log', RATE_LIMITS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    proc.stdout!.on('data', (b) => (log += b))
    proc.stderr!.on('data', (b) => (log += b))
    for (let i = 0; i < 100; i++) {
      const ok = await fetch(`${URL_}/v1/info`).then((r) => r.ok).catch(() => false)
      if (ok) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Server startet nicht:\n' + log)
  })
  afterAll(() => {
    for (const e of engines) e.stop()
    proc?.kill()
  })

  it('Einrichten, Koppeln, Abgleich in beide Richtungen, Wiederherstellen, zurück auf Nur lokal', async () => {
    const A = makeDevice(root, 'a')
    const B = makeDevice(root, 'b')
    const C = makeDevice(root, 'c')
    const a = engine(A)
    const b = engine(B)
    const c = engine(C)
    engines.push(a, b, c)

    // Standard: nur lokal, kein Netz
    expect(a.status().phase).toBe('off')

    // Gerät A: anmelden, Schlüssel einrichten
    await signIn(a)
    expect(a.status().phase).toBe('needs_setup')
    const { words } = await a.createKey()
    expect(words).toHaveLength(24)
    await expect(a.confirmKey({ 0: words[0], 5: 'falsch', 9: words[9] })).rejects.toThrow(/stimmen nicht/)
    await a.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
    expect(a.status().phase).toBe('ready')
    expect(a.recoveryWords()).toBeNull()

    // Projekt mit Thread und Nachrichten auf A, abgleichen
    const p = A.repo.createProject({ name: 'Projekt Geheimtitel', path: join(root, 'a-ordner-privat') })
    const t = A.repo.createThread({ projectId: p.id, title: 'Thread Vertraulich', harness: 'claude-code' })
    A.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Inhalt nur für mich' })
    await a.setProject(p.id, true)
    expect(a.status().error).toBeNull()

    // Gerät B: anmelden, per Kopplung den Schlüssel holen
    await signIn(b)
    expect(b.status().phase).toBe('needs_key')
    const offer = await b.pairStart()
    // Ohne Code-Vergleich keine Freigabe; Code erst nach Zufallszahl (altes Gerät) und Aufdecken (neues Gerät)
    await expect(a.pairApprove(offer.text)).rejects.toThrow(/vergleichen/)
    expect((await a.pairInspect(offer.text)).code).toBeNull()
    const nb = await b.pairPoll()
    expect(nb.done).toBe(false)
    expect(nb.code).toMatch(/^\d{3} \d{3}$/)
    expect((await a.pairInspect(offer.text)).code).toBe(nb.code)
    await a.pairApprove(offer.text)
    // Ohne Bestätigung am neuen Gerät wird die Antwort nicht übernommen
    expect((await b.pairPoll()).done).toBe(false)
    expect(b.pairConfirm()).toBe(true)
    expect((await b.pairPoll()).done).toBe(true)
    expect(b.status().phase).toBe('ready')
    expect(b.status().identityId).toBe(a.status().identityId)

    await b.syncNow()
    expect(b.status().error).toBeNull()
    const bp = B.repo.db.prepare('SELECT name, path FROM projects WHERE id = ?').get(p.id) as { name: string; path: string }
    expect(bp.name).toBe('Projekt Geheimtitel')
    expect(bp.path.startsWith(B.dataDir)).toBe(true)
    expect(B.repo.db.prepare('SELECT title FROM threads WHERE id = ?').get(t.id)).toEqual({ title: 'Thread Vertraulich' })
    expect(B.repo.db.prepare('SELECT content FROM messages WHERE thread_id = ?').all(t.id)).toEqual([{ content: 'Inhalt nur für mich' }])
    expect(b.status().projects.map((x) => x.id)).toEqual([p.id])

    // Rückweg: B schreibt, A bekommt es
    B.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Antwort von B' })
    await b.syncNow()
    await a.syncNow()
    expect((A.repo.db.prepare('SELECT content FROM messages WHERE thread_id = ? ORDER BY created_at').all(t.id) as { content: string }[]).map((m) => m.content)).toEqual([
      'Inhalt nur für mich',
      'Antwort von B'
    ])
    // Laufende Antwort geht erst fertig mit; Umbenennen ohne neuen Zeitstempel kommt auch an
    const live = A.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', kind: 'text', content: '', meta: { streaming: true } })
    await a.syncNow()
    await b.syncNow()
    expect(B.repo.db.prepare('SELECT 1 FROM messages WHERE id = ?').get(live.id)).toBeUndefined()
    A.repo.updateMessage(live.id, { content: 'Fertige Antwort', meta: { streaming: false } })
    A.repo.updateThread(t.id, { title: 'Thread umbenannt' })
    await a.syncNow()
    await b.syncNow()
    expect(B.repo.db.prepare('SELECT content FROM messages WHERE id = ?').get(live.id)).toEqual({ content: 'Fertige Antwort' })
    expect(B.repo.db.prepare('SELECT title FROM threads WHERE id = ?').get(t.id)).toEqual({ title: 'Thread umbenannt' })

    // Umbenennen auf B, gleichzeitig neue Aktivität auf A: die Umbenennung bleibt überall; Laufstatus wandert nicht mit
    B.repo.updateThread(t.id, { title: 'Titel von B' })
    A.repo.updateThread(t.id, { status: 'running' })
    await b.syncNow()
    await a.syncNow()
    await b.syncNow()
    expect(A.repo.db.prepare('SELECT title, status FROM threads WHERE id = ?').get(t.id)).toEqual({ title: 'Titel von B', status: 'running' })
    expect((B.repo.db.prepare('SELECT title, status FROM threads WHERE id = ?').get(t.id) as { title: string; status: string }).title).toBe('Titel von B')
    expect((B.repo.db.prepare('SELECT status FROM threads WHERE id = ?').get(t.id) as { status: string }).status).not.toBe('running')

    // Umgekehrte Reihenfolge: A ist aktiv und gleicht zuerst ab, B hat noch nicht hochgeladen – B's Titel bleibt trotzdem
    B.repo.updateThread(t.id, { title: 'Zweiter Titel von B' })
    A.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Weiter auf A' })
    await a.syncNow()
    await b.syncNow()
    await a.syncNow()
    expect((A.repo.db.prepare('SELECT title FROM threads WHERE id = ?').get(t.id) as { title: string }).title).toBe('Zweiter Titel von B')
    expect((B.repo.db.prepare('SELECT title FROM threads WHERE id = ?').get(t.id) as { title: string }).title).toBe('Zweiter Titel von B')
    expect(B.repo.db.prepare("SELECT COUNT(*) c FROM messages WHERE thread_id = ? AND content = 'Weiter auf A'").get(t.id)).toEqual({ c: 1 })

    // Doppelt abgleichen erzeugt keine Doppel
    await a.syncNow()
    await b.syncNow()
    expect(B.repo.db.prepare('SELECT COUNT(*) c FROM messages WHERE thread_id = ?').get(t.id)).toEqual({ c: 4 })

    // Server sieht keine Inhalte, Titel oder Pfade
    const raw = readFileSync(join(root, 'server.db')).toString('latin1') + (existsSync(join(root, 'server.db-wal')) ? readFileSync(join(root, 'server.db-wal')).toString('latin1') : '')
    for (const secret of ['Geheimtitel', 'Vertraulich', 'umbenannt', 'Fertige Antwort', 'Inhalt nur', 'Antwort von B', 'a-ordner-privat']) expect(raw).not.toContain(secret)

    // Die Wörter liegen auf keinem Gerät
    for (const d of [A, B]) {
      const db = readFileSync(join(d.dataDir, 'leitstand.db')).toString('utf8')
      expect(db).not.toContain(words.slice(0, 4).join(' '))
    }

    // Gerät C: mit den Wörtern wiederherstellen; falsche Wörter werden abgelehnt
    await signIn(c)
    expect(c.status().phase).toBe('needs_key')
    await expect(c.restore(words.slice(1).concat(words[0]).join(' '))).rejects.toThrow()
    await c.restore(words.join(' '))
    expect(c.status().phase).toBe('ready')
    await c.syncNow()
    expect(C.repo.db.prepare('SELECT COUNT(*) c FROM messages WHERE thread_id = ?').get(t.id)).toEqual({ c: 4 })
    expect((await a.devices()).length).toBe(3)

    // Neue Anmeldung auf A: das Gerät bindet sich per Gerätenachweis wieder (kein neues Gerät, Abgleich geht weiter)
    const at = log.length
    await a.requestCode(EMAIL)
    await a.verifyCode(await codeFor(EMAIL, at))
    expect(a.status().phase).toBe('ready')
    await a.syncNow()
    expect(a.status().error).toBeNull()
    expect((await a.devices()).length).toBe(3)

    // Zurück auf „Nur lokal“: alles bleibt, keine Verbindung mehr
    await a.setStorage({ mode: 'local', url: null })
    expect(a.status().phase).toBe('off')
    expect(A.repo.db.prepare('SELECT COUNT(*) c FROM messages WHERE thread_id = ?').get(t.id)).toEqual({ c: 4 })
    expect(A.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id)).toEqual({ name: 'Projekt Geheimtitel' })
    expect(A.repo.getSetting('sync.vault.identity', null)).toBeNull()
  })
})
