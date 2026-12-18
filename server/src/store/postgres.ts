// Postgres über pg (Pool). Platzhalter „?“ werden in $1… umgesetzt; BIGINT kommt als Zahl zurück.
import pg from 'pg'
import type { Sql } from './sql'

// Zeitpunkte (ms) und seq passen sicher in Number (2^53)
pg.types.setTypeParser(20, (v) => Number(v))

const toPg = (q: string): string => {
  let i = 0
  return q.replace(/\?/g, () => `$${++i}`)
}

type Queryable = pg.Pool | pg.PoolClient

function wrap(c: Queryable, pool: pg.Pool): Sql {
  return {
    dialect: 'postgres',
    async all<T>(q: string, params: unknown[] = []) {
      return (await c.query(toPg(q), params)).rows as T[]
    },
    async run(q: string, params: unknown[] = []) {
      return (await c.query(toPg(q), params)).rowCount ?? 0
    },
    async exec(script: string) {
      await c.query(script)
    },
    async tx<T>(fn: (s: Sql) => Promise<T>) {
      if (c !== pool) return fn(this) // schon in einer Transaktion
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const r = await fn(wrap(client, pool))
        await client.query('COMMIT')
        return r
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw e
      } finally {
        client.release()
      }
    },
    async close() {
      if (c === pool) await pool.end()
    },
  }
}

export function openPostgres(url: string): Sql {
  const pool = new pg.Pool({ connectionString: url, max: 10 })
  pool.on('error', () => undefined) // getrennte Leerlauf-Verbindungen nicht den Prozess beenden lassen
  return wrap(pool, pool)
}
