// S-6: Daten auf Stand Migration 2 (vor dem Teilen) überstehen den Weg zum neuesten Schema –
// object_keys und log.key_version werden aus der Schlüssel-Version des Bereichs befüllt. SQLite und Postgres.
import { afterEach, describe, expect, it } from 'vitest'
import { migrate } from '../src/store/migrations'
import { openPostgres } from '../src/store/postgres'
import { one, type Sql } from '../src/store/sql'
import { openSqlite } from '../src/store/sqlite'
import { openStore } from '../src/store/sql-store'
import { PG_URL, pgSchemaUrl } from './helpers'

function suite(kind: 'sqlite' | 'postgres'): void {
  let sql: Sql | null = null
  let drop = async (): Promise<void> => {}
  afterEach(async () => {
    await sql?.close()
    sql = null
    await drop()
    drop = async () => {}
  })

  async function open(): Promise<{ sql: Sql; url: string | null }> {
    if (kind === 'sqlite') return { sql: (sql = openSqlite(':memory:')), url: null }
    const s = await pgSchemaUrl()
    drop = s.drop
    return { sql: (sql = openPostgres(s.url)), url: s.url }
  }

  it('Stand 2 mit Daten → neuester Stand: object_keys und log.key_version stimmen', async () => {
    const { sql: db, url } = await open()
    expect(await migrate(db, 2)).toBe(2)
    const t = Date.parse('2026-12-18T10:00:00Z')
    await db.run('INSERT INTO accounts (id, email, created_at) VALUES (?, ?, ?)', ['acc1', 'alt@example.org', t])
    // zwei Bereiche: einer noch auf Version 1, einer schon (per Hand) auf 3
    await db.run('INSERT INTO spaces (id, kind, created_at, key_version) VALUES (?, ?, ?, ?)', ['sp1', 'private', t, 1])
    await db.run('INSERT INTO spaces (id, kind, created_at, key_version) VALUES (?, ?, ?, ?)', ['sp3', 'shared', t, 3])
    for (const s of ['sp1', 'sp3'])
      await db.run('INSERT INTO space_members (space_id, account_id, role, sealed_key, key_version) VALUES (?, ?, ?, ?, ?)', [s, 'acc1', 'owner', `sk-${s}`, 1])
    await db.run('INSERT INTO objects (id, space_id, kind, wrapped_key, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)', ['o1', 'sp1', 'project', 'wk-o1', 'm', t])
    await db.run('INSERT INTO objects (id, space_id, kind, wrapped_key, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)', ['o3', 'sp3', 'project', 'wk-o3', 'm', t])
    for (const [o, e] of [['o1', 'e1'], ['o1', 'e2'], ['o3', 'e3']])
      await db.run('INSERT INTO log (object_id, entry_id, body, device_id, size, at) VALUES (?, ?, ?, ?, ?, ?)', [o, e, `b-${e}`, null, 3, t])

    expect(await migrate(db)).toBeGreaterThanOrEqual(4)
    const versions = (await db.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version')).map((r) => Number(r.version))
    expect(versions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])

    const keys = await db.all<{ object_id: string; key_version: number; wrapped_key: string }>('SELECT object_id, key_version, wrapped_key FROM object_keys ORDER BY object_id')
    expect(keys.map((k) => ({ ...k, key_version: Number(k.key_version) }))).toEqual([
      { object_id: 'o1', key_version: 1, wrapped_key: 'wk-o1' },
      { object_id: 'o3', key_version: 3, wrapped_key: 'wk-o3' },
    ])
    const log = await db.all<{ entry_id: string; key_version: number }>('SELECT entry_id, key_version FROM log ORDER BY entry_id')
    expect(log.map((l) => [l.entry_id, Number(l.key_version)])).toEqual([
      ['e1', 1],
      ['e2', 1],
      ['e3', 3],
    ])
    // neue Spalten mit sinnvollen Vorgaben
    const sp = await one<{ meta: string; rotation_due: number; org_id: string | null }>(db, 'SELECT meta, rotation_due, org_id FROM spaces WHERE id = ?', ['sp3'])
    expect({ ...sp, rotation_due: Number(sp?.rotation_due) }).toEqual({ meta: '', rotation_due: 0, org_id: null })
    // zweiter Lauf ist ein No-op
    expect(await migrate(db)).toBe(0)

    // der Store liest die migrierten Daten (Postgres über dieselbe Datenbank, SQLite nur im Speicher → hier übersprungen)
    if (url) {
      const store = await openStore({ databaseUrl: url, sqlitePath: '' })
      try {
        expect((await store.getObjectKeys('o3')).map((k) => Number(k.key_version))).toEqual([3])
      } finally {
        await store.close()
      }
    }
  })
}

describe('Migrationen (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Migrationen (Postgres)', () => suite('postgres'))
