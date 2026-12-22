// Postgres via pg (pool). Placeholders "?" are converted to $1…; BIGINT comes back as a number.
import pg from 'pg'
import type { Sql } from './sql'

// Timestamps (ms) and seq safely fit into Number (2^53)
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
      if (c !== pool) return fn(this) // already in a transaction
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
  pool.on('error', () => undefined) // do not let disconnected idle connections end the process
  return wrap(pool, pool)
}
