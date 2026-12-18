// Notfall-Zugang einer Organisation in 3 Teilen gegen den echten Server (server/dist/server.js, SQLite im Wegwerf-Ordner):
// einrichten, aufteilen, mit Teil-Kontrolle bestätigen, aus 2 Teilen wiederherstellen; fremde oder falsche Teile werden
// abgelehnt, weil die abgeleitete Identität nicht zur hinterlegten passt. Ohne gebauten Server wird übersprungen.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SyncEngine } from '../src/main/sync/engine'
import { OrgService } from '../src/main/sync/orgs'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 50000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const EMAIL = 'owner@example.invalid'

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()

async function codeFor(email: string, after: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = [...log.slice(after).matchAll(new RegExp(`Anmeldecode für ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Kein Anmeldecode im Server-Log')
}

describe.skipIf(!existsSync(SERVER))('Notfall-Zugang in 3 Teilen (echter Server)', () => {
  let e: SyncEngine | null = null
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
    e?.stop()
    proc?.kill()
  })

  it('aufteilen, bestätigen, mit 2 Teilen wiederherstellen', async () => {
    const d = makeDevice(root, 'A')
    e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: 'Gerät A', emitStatus: () => undefined, emitApplied: () => undefined })
    const share = new ShareService(e, { repo: d.repo, emit: () => undefined })
    const orgs = new OrgService(e, share, d.repo, () => undefined)
    await e.setStorage({ mode: 'server', url: URL_ })
    const at = log.length
    await e.requestCode(EMAIL)
    await e.verifyCode(await codeFor(EMAIL, at))
    const key = await e.createKey()
    await e.confirmKey({ 0: key.words[0], 5: key.words[5], 9: key.words[9] })

    const org = await orgs.create('Notfallfirma')
    const { words } = await orgs.createRecovery(org.id)
    expect(orgs.recoveryWords(org.id)).toEqual(words)
    const { parts } = await orgs.splitRecovery(org.id)
    expect(parts).toHaveLength(3)
    // Zweiter Aufruf liefert dieselben Teile (sonst passten verteilte PDFs nicht zusammen)
    expect((await orgs.splitRecovery(org.id)).parts).toEqual(parts)
    expect(orgs.recoveryPart(org.id, 2)?.tag).toBe(parts[2].tag)
    // Kontrolle gegen Teil 2: Wörter der 24 gelten dort nicht
    await expect(orgs.confirmRecovery(org.id, { 0: words[0], 1: words[1], 2: words[2] }, 1)).rejects.toThrow(/stimmen nicht/)
    const p = parts[1].words
    const detail = await orgs.confirmRecovery(org.id, { 3: p[3], 10: p[10], 20: p[20] }, 1)
    expect(detail.hasRecovery).toBe(true)
    // Nach dem Einrichten liegt nichts mehr im Speicher
    expect(orgs.recoveryWords(org.id)).toBeNull()
    expect(orgs.recoveryPart(org.id, 0)).toBeNull()

    const input = parts.map((x) => ({ tag: x.tag, words: x.words.join(' ') }))
    expect((await orgs.restoreRecovery(org.id, [input[2], input[0]])).words).toEqual(words)
    expect((await orgs.restoreRecovery(org.id, [input[1], input[2]])).words).toEqual(words)
    await expect(orgs.restoreRecovery(org.id, [input[0]])).rejects.toThrow(/mindestens 2/)

    // Teile einer anderen Einrichtung (hier: neu eingerichtet) passen nicht mehr
    await orgs.createRecovery(org.id)
    const fresh = (await orgs.splitRecovery(org.id)).parts
    const f = fresh.map((x) => ({ tag: x.tag, words: x.words.join(' ') }))
    await orgs.confirmRecovery(org.id, { 1: fresh[0].words[1], 2: fresh[0].words[2], 3: fresh[0].words[3] }, 0)
    await expect(orgs.restoreRecovery(org.id, [input[0], input[1]])).rejects.toThrow(/passen nicht zum Notfall-Zugang/)
    const other = f.find((x) => x.tag !== input[0].tag)!
    await expect(orgs.restoreRecovery(org.id, [input[0], other])).rejects.toThrow(/passen nicht zum Notfall-Zugang/)
    expect((await orgs.restoreRecovery(org.id, [f[0], f[2]])).words).toHaveLength(24)
  })
})
