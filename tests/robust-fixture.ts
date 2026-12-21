// Gerüst für die Robustheits-Tests des Abgleichs: echter Sync-Server als eigener Prozess (SQLite oder – mit
// ALRAUNE_TEST_PG – Postgres in eigenem Schema), der sich hart beenden und auf denselben Daten neu starten lässt, dazu
// Geräte, Kopplung und ein Abgleich-Prozess (tests/fixtures/sync-worker.ts), den die Tests mit SIGKILL abbrechen.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { expect } from 'vitest'
import { SyncEngine } from '../src/main/sync/engine'
import type { Device } from './handoff-fixture'

export const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
export const PG_URL = process.env.ALRAUNE_TEST_PG || ''
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Sync-Server-Prozess auf festem Port und festen Daten: kill() + start() = Neustart mit allem, was er schon hatte */
export class TestServer {
  readonly port = 46000 + Math.floor(Math.random() * 1500)
  readonly url = `http://127.0.0.1:${this.port}`
  log = ''
  proc: ChildProcess | null = null
  private pgUrl: string | null = null
  private schema: string | null = null

  constructor(private root: string, readonly db: 'sqlite' | 'postgres' = 'sqlite', private extraEnv: Record<string, string> = {}) {}

  private pg(): { Client: new (o: { connectionString: string }) => { connect(): Promise<void>; query(q: string): Promise<{ rows: Record<string, unknown>[] }>; end(): Promise<void> } } {
    return createRequire(join(__dirname, '..', 'server', 'package.json'))('pg')
  }

  async start(): Promise<void> {
    const env: Record<string, string> = {
      ELECTRON_RUN_AS_NODE: '1', PORT: String(this.port), HOST: '127.0.0.1', BLOB_STORE: 'dir', BLOB_DIR: join(this.root, 'blobs'),
      MAIL_MODE: 'log', RATE_LIMITS: 'false'
    }
    if (this.db === 'postgres') {
      if (!this.pgUrl) {
        this.schema = `iro_${randomBytes(5).toString('hex')}`
        const c = new (this.pg().Client)({ connectionString: PG_URL })
        await c.connect()
        await c.query(`CREATE SCHEMA ${this.schema}`)
        await c.end()
        const u = new URL(PG_URL)
        u.searchParams.set('options', `-c search_path=${this.schema}`)
        this.pgUrl = u.toString()
      }
      env.DATABASE_URL = this.pgUrl
    } else env.SQLITE_PATH = join(this.root, 'server.db')
    Object.assign(env, this.extraEnv)
    const proc = spawn(process.execPath, [SERVER], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    this.proc = proc
    proc.stdout!.on('data', (b) => (this.log += b))
    proc.stderr!.on('data', (b) => (this.log += b))
    for (let i = 0; i < 150; i++) {
      if (await fetch(`${this.url}/v1/info`).then((r) => r.ok).catch(() => false)) return
      await sleep(100)
    }
    throw new Error('Server startet nicht:\n' + this.log)
  }

  /** Hart beenden (SIGKILL, kein sauberes Herunterfahren) und warten, bis der Port frei ist */
  async kill(signal: NodeJS.Signals = 'SIGKILL'): Promise<void> {
    const p = this.proc
    if (!p) return
    this.proc = null
    const gone = new Promise<void>((r) => p.once('exit', () => r()))
    p.kill(signal)
    await gone
  }

  async restart(): Promise<void> {
    await this.kill()
    await this.start()
  }

  /** Anzahl Einträge im Log des Servers (für „mitten im Hochladen“) */
  async logCount(): Promise<number> {
    if (this.db === 'postgres') {
      const c = new (this.pg().Client)({ connectionString: this.pgUrl! })
      await c.connect()
      try {
        return Number((await c.query('SELECT COUNT(*) AS n FROM log')).rows[0].n)
      } finally {
        await c.end()
      }
    }
    const Database = createRequire(__filename)('better-sqlite3') as new (p: string, o: { readonly: boolean; fileMustExist: boolean }) => { prepare(s: string): { get(): { n: number } }; close(): void }
    const d = new Database(join(this.root, 'server.db'), { readonly: true, fileMustExist: true })
    try {
      return d.prepare('SELECT COUNT(*) AS n FROM log').get().n
    } finally {
      d.close()
    }
  }

  async codeFor(email: string, after: number): Promise<string> {
    for (let i = 0; i < 50; i++) {
      const m = [...this.log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
      if (m) return m[1]
      await sleep(100)
    }
    throw new Error('Kein Anmeldecode im Server-Log')
  }

  async stop(): Promise<void> {
    await this.kill()
    if (this.schema) {
      const c = new (this.pg().Client)({ connectionString: PG_URL })
      await c.connect()
      await c.query(`DROP SCHEMA ${this.schema} CASCADE`).catch(() => undefined)
      await c.end()
    }
  }
}

export function engineFor(d: Device, now?: () => number, extra: Partial<ConstructorParameters<typeof SyncEngine>[0]> = {}): SyncEngine {
  return new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined, emitApplied: () => undefined, now, ...extra })
}

export async function signIn(e: SyncEngine, s: TestServer, email: string): Promise<void> {
  await e.setStorage({ mode: 'server', url: s.url })
  const at = s.log.length
  await e.requestCode(email)
  await e.verifyCode(await s.codeFor(email, at))
}

/** Konto mit neuem Schlüssel einrichten */
export async function setupAccount(e: SyncEngine, s: TestServer, email: string): Promise<void> {
  await signIn(e, s, email)
  const { words } = await e.createKey()
  await e.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
  expect(e.status().phase).toBe('ready')
}

/** Zweites Gerät desselben Kontos koppeln (Code-Vergleich wie in der App) */
export async function pair(oldDev: SyncEngine, newDev: SyncEngine, s: TestServer, email: string): Promise<void> {
  await signIn(newDev, s, email)
  const offer = await newDev.pairStart()
  await oldDev.pairInspect(offer.text)
  const nb = await newDev.pairPoll()
  expect((await oldDev.pairInspect(offer.text)).code).toBe(nb.code)
  await oldDev.pairApprove(offer.text)
  newDev.pairConfirm()
  expect((await newDev.pairPoll()).done).toBe(true)
  expect(newDev.status().phase).toBe('ready')
}

/** Datei als Kopie im Anhang-Ordner ablegen (wie attachments.import) */
export function attach(d: Device, projectId: string, name: string, data: Uint8Array): string {
  const dir = join(d.dataDir, 'attachments', projectId, '2026-12', randomBytes(6).toString('hex'))
  mkdirSync(dir, { recursive: true })
  const p = join(dir, name)
  writeFileSync(p, data)
  return p
}

/** Abgleich-Prozess bauen (rolldown, Abhängigkeiten aus node_modules bleiben draußen) */
export async function bundleWorker(outDir: string): Promise<string> {
  const req = createRequire(__filename)
  const { build } = req('rolldown') as { build(o: unknown): Promise<unknown> }
  const root = resolve(__dirname, '..')
  const file = join(outDir, 'sync-worker.cjs')
  await build({
    input: join(__dirname, 'fixtures', 'sync-worker.ts'),
    platform: 'node',
    resolve: { alias: { '@shared': join(root, 'src', 'shared'), '@protocol': join(root, 'packages', 'protocol', 'src') } },
    external: (id: string) => !id.startsWith('.') && !id.startsWith('/') && !id.startsWith('@shared') && !id.startsWith('@protocol') && !id.startsWith('\0'),
    output: { file, format: 'cjs' },
    logLevel: 'silent'
  })
  return file
}

export interface WorkerRun {
  proc: ChildProcess
  out: string
  last: { msgs: number; up: number; down: number; pending: number } | null
  /** wartet, bis die Bedingung auf einer Fortschrittszeile zutrifft (true) oder der Prozess endet (false) */
  until(pred: (p: { msgs: number; up: number; down: number; pending: number }) => boolean, timeoutMs?: number): Promise<boolean>
  done: Promise<number | null>
  kill(): Promise<void>
}

export function runWorker(bundle: string, d: Device, env: Record<string, string> = {}): WorkerRun {
  const proc = spawn(process.execPath, [bundle], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: join(__dirname, '..', 'node_modules'), WORKER_DATA_DIR: d.dataDir, WORKER_NAME: d.name, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const run: WorkerRun = {
    proc,
    out: '',
    last: null,
    done: new Promise((r) => proc.once('exit', (code) => r(code))),
    async until(pred, timeoutMs = 120_000) {
      const t0 = Date.now()
      while (Date.now() - t0 < timeoutMs) {
        if (run.last && pred(run.last)) return true
        if (proc.exitCode !== null || proc.signalCode !== null) return false
        await sleep(5)
      }
      throw new Error(`Zeitüberschreitung beim Warten auf den Abgleich-Prozess:\n${run.out.slice(-2000)}`)
    },
    async kill() {
      if (proc.exitCode !== null || proc.signalCode !== null) return
      proc.kill('SIGKILL')
      await run.done
    }
  }
  let buf = ''
  proc.stdout!.on('data', (b: Buffer) => {
    buf += b.toString()
    let i: number
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (line.startsWith('P ')) run.last = JSON.parse(line.slice(2))
      else run.out += line + '\n'
    }
  })
  proc.stderr!.on('data', (b) => (run.out += b))
  return run
}
