// SQLite über das eingebaute node:sqlite (keine native Abhängigkeit). Der Treiber ist synchron; damit sich
// Transaktionen nicht mit anderen Anfragen mischen, laufen alle Zugriffe hintereinander (Warteschlange).
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import type { Sql } from './sql'

export function openSqlite(path: string): Sql {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;')
  const cache = new Map<string, StatementSync>()
  const stmt = (q: string): StatementSync => {
    let s = cache.get(q)
    if (!s) {
      s = db.prepare(q)
      cache.set(q, s)
    }
    return s
  }
  // Werte so umwandeln, wie node:sqlite sie annimmt
  const norm = (params: unknown[]): (string | number | null | bigint | Uint8Array)[] =>
    params.map((p) => (p === undefined ? null : typeof p === 'boolean' ? (p ? 1 : 0) : (p as string | number | null)))

  const direct = (): Sql => ({
    dialect: 'sqlite',
    async all<T>(q: string, params: unknown[] = []) {
      return stmt(q).all(...norm(params)) as T[]
    },
    async run(q: string, params: unknown[] = []) {
      return Number(stmt(q).run(...norm(params)).changes)
    },
    async exec(script: string) {
      db.exec(script)
    },
    async tx<T>(fn: (s: Sql) => Promise<T>) {
      return fn(this) // verschachtelt: läuft in der äußeren Transaktion mit
    },
    async close() {},
  })

  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.then(fn, fn)
    queue = p.catch(() => undefined)
    return p
  }
  const inner = direct()
  return {
    dialect: 'sqlite',
    all: (q, params) => serial(() => inner.all(q, params)),
    run: (q, params) => serial(() => inner.run(q, params)),
    exec: (script) => serial(() => inner.exec(script)),
    tx: (fn) =>
      serial(async () => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const r = await fn(inner)
          db.exec('COMMIT')
          return r
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }
      }),
    close: () => serial(async () => db.close()),
  }
}
