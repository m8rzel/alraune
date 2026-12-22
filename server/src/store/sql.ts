// Minimal driver contract: placeholders are always "?", the Postgres driver converts them to $1….
export interface Sql {
  readonly dialect: 'sqlite' | 'postgres'
  all<T>(sql: string, params?: unknown[]): Promise<T[]>
  run(sql: string, params?: unknown[]): Promise<number>
  /** several statements without parameters (migrations) */
  exec(script: string): Promise<void>
  /** runs fn in a transaction (rollback on error) */
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export async function one<T>(sql: Sql, q: string, params?: unknown[]): Promise<T | null> {
  return (await sql.all<T>(q, params))[0] ?? null
}
