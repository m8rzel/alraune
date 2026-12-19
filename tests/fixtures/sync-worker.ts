// Eigenständiger Prozess mit einer SyncEngine auf einem Testgerät (Datenordner aus WORKER_DATA_DIR): gleicht ab, bis
// nichts mehr wartet, und meldet laufend den Stand auf stdout. Die Robustheits-Tests beenden ihn mittendrin hart
// (SIGKILL) – wie eine App, die abstürzt oder zwangsbeendet wird – und starten ihn neu.
// Gebaut wird er im Test (tests/robust-fixture.ts, bundleWorker); Zeilen: „P {…}“ Fortschritt, „S {…}“ nach jedem
// Abgleich, „DONE“ am Ende.
import { join } from 'node:path'
import { openDatabase } from '../../src/main/db/db'
import { Repo } from '../../src/main/db/repo'
import { SyncEngine } from '../../src/main/sync/engine'
import { setVaultCipher, testVaultCipher } from '../../src/main/sync/vault'

const dataDir = process.env.WORKER_DATA_DIR
if (!dataDir) throw new Error('WORKER_DATA_DIR fehlt')
setVaultCipher(testVaultCipher)
const repo = new Repo(openDatabase(join(dataDir, 'leitstand.db')))
const engine = new SyncEngine({ repo, dataDir, deviceName: `Worker ${process.env.WORKER_NAME ?? ''}`, emitStatus: () => undefined, emitApplied: () => undefined })

function progress(): { msgs: number; up: number; down: number; pending: number } {
  const n = (sql: string): number => (repo.db.prepare(sql).get() as { n: number | null }).n ?? 0
  return {
    msgs: n('SELECT COUNT(*) AS n FROM messages'),
    up: n("SELECT SUM(done_parts) AS n FROM sync_files WHERE direction = 'up'"),
    down: n("SELECT SUM(done_parts) AS n FROM sync_files WHERE direction = 'down'"),
    pending: n("SELECT COUNT(*) AS n FROM sync_files WHERE state = 'pending'")
  }
}

const tick = setInterval(() => process.stdout.write(`P ${JSON.stringify(progress())}\n`), 15)

async function main(): Promise<void> {
  let stable = 0
  let last = ''
  for (let i = 0; i < 40 && stable < 2; i++) {
    const st = await engine.syncNow()
    const p = progress()
    process.stdout.write(`S ${JSON.stringify({ error: st.error, ...p })}\n`)
    const key = JSON.stringify(p)
    stable = !st.error && p.pending === 0 && key === last ? stable + 1 : 0
    last = key
  }
  clearInterval(tick)
  engine.stop()
  repo.db.close()
  process.stdout.write('DONE\n')
  process.exit(0)
}

void main().catch((e) => {
  process.stdout.write(`FAIL ${e instanceof Error ? e.stack : String(e)}\n`)
  process.exit(1)
})
