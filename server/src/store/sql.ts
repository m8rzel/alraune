// Minimaler Treiber-Vertrag: Platzhalter sind immer „?“, der Postgres-Treiber setzt sie in $1… um.
export interface Sql {
  readonly dialect: 'sqlite' | 'postgres'
  all<T>(sql: string, params?: unknown[]): Promise<T[]>
  run(sql: string, params?: unknown[]): Promise<number>
  /** mehrere Anweisungen ohne Parameter (Migrationen) */
  exec(script: string): Promise<void>
  /** führt fn in einer Transaktion aus (Rollback bei Fehler) */
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export async function one<T>(sql: Sql, q: string, params?: unknown[]): Promise<T | null> {
  return (await sql.all<T>(q, params))[0] ?? null
}
