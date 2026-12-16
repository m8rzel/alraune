import Database from 'better-sqlite3'
import { randomBytes } from 'node:crypto'
import { FEATURE_MIGRATIONS } from './migrations'
import { MIGRATIONS } from './schema'

export type DB = Database.Database

export function openDatabase(file: string): DB {
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  migrate(db)
  return db
}

export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i])
      db.pragma(`user_version = ${i + 1}`)
    })()
  }
  db.exec('CREATE TABLE IF NOT EXISTS applied_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)')
  const done = new Set((db.prepare('SELECT name FROM applied_migrations').all() as { name: string }[]).map((r) => r.name))
  for (const m of FEATURE_MIGRATIONS) {
    if (done.has(m.name)) continue
    db.transaction(() => {
      db.exec(m.sql)
      db.prepare('INSERT INTO applied_migrations (name, applied_at) VALUES (?, ?)').run(m.name, new Date().toISOString())
    })()
  }
}

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
/** Kurze, sortierbare-genug Zufalls-ID mit Präfix, z. B. "thr_k3j9a…". */
export function newId(prefix: string): string {
  const bytes = randomBytes(12)
  let s = ''
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length]
  return `${prefix}_${s}`
}

export function nowIso(): string {
  return new Date().toISOString()
}
