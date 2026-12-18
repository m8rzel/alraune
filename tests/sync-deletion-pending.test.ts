// Konto zum Löschen vorgemerkt (Karenzzeit beim Server): die App zeigt die Meldung des Servers mit Datum, schließt
// den Live-Kanal, fragt im Hintergrund nicht dauernd nach – und gleicht nach dem Zurücknehmen wieder ab.
// Der Server läuft als eigener Prozess aus server/dist/server.js (SQLite im Wegwerf-Ordner, Mails im Log).
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BillingService } from '../src/main/sync/billing'
import { DELETION_PENDING_RETRY_MS, SyncEngine } from '../src/main/sync/engine'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 49000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const EMAIL = 'loeschen@example.invalid'
const WEB = { 'x-alraune-web': '1', 'content-type': 'application/json' }

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()

async function fromLog(re: RegExp, after: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = [...log.slice(after).matchAll(re)].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Nicht im Server-Log: ${re}`)
}

/** Konto-Seiten wie im Browser: per E-Mail-Link anmelden → Cookie */
async function webLogin(): Promise<string> {
  const at = log.length
  await fetch(`${URL_}/v1/web/auth/email`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL }) })
  const link = await fromLog(/Anmeldelink für [^:]+: (\S+?)["\s]/g, at)
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get('t')!
  const r = await fetch(`${URL_}/v1/web/auth/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) })
  expect(r.status).toBe(200)
  return /(__Host-alraune_web=[A-Za-z0-9_-]{43})/.exec(r.headers.get('set-cookie') ?? '')![1]
}

const until = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 50))
}

describe.skipIf(!existsSync(SERVER))('Konto zum Löschen vorgemerkt – App', () => {
  let e: SyncEngine | null = null
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    proc = spawn(process.execPath, [SERVER], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        PORT: String(PORT),
        HOST: '127.0.0.1',
        SQLITE_PATH: join(root, 'server.db'),
        BLOB_DIR: join(root, 'blobs'),
        MAIL_MODE: 'log',
        RATE_LIMITS: 'false',
        PUBLIC_URL: URL_,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    proc.stdout!.on('data', (b) => (log += b))
    proc.stderr!.on('data', (b) => (log += b))
    for (let i = 0; i < 300; i++) {
      if (await fetch(`${URL_}/v1/info`).then((r) => r.ok).catch(() => false)) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Server startet nicht:\n' + log)
    // Unter voller Testlast braucht der Serverstart länger als die 10 s Standard
  }, 40_000)
  afterAll(() => {
    e?.stop()
    proc?.kill()
  })

  it('Meldung mit Datum, Live-Kanal zu, kein Dauerfeuer; nach dem Zurücknehmen wieder Abgleich', async () => {
    const A = makeDevice(root, 'a')
    const a = (e = new SyncEngine({ repo: A.repo, dataDir: A.dataDir, deviceName: 'Gerät A', emitStatus: () => undefined, emitApplied: () => undefined }))
    await a.setStorage({ mode: 'server', url: URL_ })
    const at = log.length
    await a.requestCode(EMAIL)
    await a.verifyCode(await fromLog(/Anmeldecode für [^:]+: (\d{6,10})/g, at))
    const { words } = await a.createKey()
    await a.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
    const p = A.repo.createProject({ name: 'Projekt Bleibt', path: join(root, 'a-ordner') })
    await a.setProject(p.id, true)
    expect(a.status().error).toBeNull()
    a.start()
    await until(() => a.status().online)

    // auf den Konto-Seiten vormerken → der Server schließt den Live-Kanal (4403), die App holt die Meldung
    const cookie = await webLogin()
    const del = await fetch(`${URL_}/v1/web/account`, { method: 'DELETE', headers: { ...WEB, cookie }, body: JSON.stringify({ confirm: EMAIL }) })
    expect(del.status).toBe(200)
    await until(() => a.status().deletionPending === true && a.status().error !== null)
    const st = a.status()
    expect(st.deletionPending).toBe(true)
    expect(st.online).toBe(false)
    expect(st.error).toMatch(/^Konto zum Löschen vorgemerkt bis \d{1,2}\. \S+ \d{4}, \d{2}:\d{2} Uhr\. Zurücknehmen: auf den Konto-Seiten/)
    expect(st.error).toContain(`${URL_}/konto`)

    // Hintergrund-Abgleich (Takt, lokale Änderungen) fragt in der Sperrfrist nicht nach
    const real = globalThis.fetch
    let calls = 0
    globalThis.fetch = ((...args: Parameters<typeof fetch>) => (calls++, real(...args))) as typeof fetch
    try {
      expect((a as unknown as { backgroundSync(): unknown }).backgroundSync()).toBeUndefined()
      a.touched(p.id)
      await new Promise((r) => setTimeout(r, 1700))
      expect(calls).toBe(0)
    } finally {
      globalThis.fetch = real
    }
    expect(DELETION_PENDING_RETRY_MS).toBeGreaterThanOrEqual(10 * 60_000)

    // „Konto verwalten“: keine Übergabe aus der App (gesperrt) – öffnet die Konto-Seiten zum Anmelden und Zurücknehmen
    const opened: string[] = []
    const billing = new BillingService(a, async (u) => void opened.push(u))
    expect(await billing.account('loeschen')).toEqual({ url: `${URL_}/konto` })
    expect(opened).toEqual([`${URL_}/konto`])

    // zurücknehmen (Konto-Seiten) → „Jetzt abgleichen“ klappt wieder, Live-Kanal geht wieder auf
    const back = await fetch(`${URL_}/v1/web/account/restore`, { method: 'POST', headers: { ...WEB, cookie }, body: '{}' })
    expect(back.status).toBe(200)
    await a.syncNow()
    expect(a.status().error).toBeNull()
    expect(a.status().deletionPending).toBe(false)
    await until(() => a.status().online)
    expect(a.status().online).toBe(true)
    expect(log).toContain('Mail an loeschen@example.invalid: Konto zum Löschen vorgemerkt bis')
    expect(log).toContain('Mail an loeschen@example.invalid: Löschen zurückgenommen')
  }, 30_000)
})
