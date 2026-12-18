// Gemeinsame Store-Logik für SQLite und Postgres (nur portables SQL: ON CONFLICT, RETURNING).
import { migrate } from './migrations'
import { openPostgres } from './postgres'
import { one, type Sql } from './sql'
import { openSqlite } from './sqlite'
import type { AccountRow, DeviceRow, LogRow, MembershipRow, ObjectRow, PairingField, PairingRow, PendingRow, SessionLookup, SessionRow, Store } from './types'

const MEMBERSHIP = `SELECT s.id, s.kind, s.created_at, s.key_version, m.role, m.sealed_key, m.key_version AS member_key_version
  FROM spaces s JOIN space_members m ON m.space_id = s.id`
const LOG_COLS = 'l.seq, l.object_id, l.entry_id, l.body, l.device_id, l.size, l.at'

export class SqlStore implements Store {
  readonly kind: 'sqlite' | 'postgres'
  constructor(private readonly sql: Sql) {
    this.kind = sql.dialect
  }

  close(): Promise<void> {
    return this.sql.close()
  }

  // ---------- Anmeldung ----------
  async createPending(p: Omit<PendingRow, 'attempts'>): Promise<void> {
    await this.sql.run('INSERT INTO auth_pending (id, email, code_hash, expires_at, attempts) VALUES (?, ?, ?, ?, 0)', [p.id, p.email, p.code_hash, p.expires_at])
  }
  getPending(id: string): Promise<PendingRow | null> {
    return one<PendingRow>(this.sql, 'SELECT id, email, code_hash, expires_at, attempts FROM auth_pending WHERE id = ?', [id])
  }
  async bumpPendingAttempts(id: string): Promise<number> {
    const r = await one<{ attempts: number }>(this.sql, 'UPDATE auth_pending SET attempts = attempts + 1 WHERE id = ? RETURNING attempts', [id])
    return r ? Number(r.attempts) : Number.MAX_SAFE_INTEGER
  }
  async deletePending(id: string): Promise<void> {
    await this.sql.run('DELETE FROM auth_pending WHERE id = ?', [id])
  }
  async ensureAccount(email: string, newId: string, now: number): Promise<AccountRow> {
    await this.sql.run('INSERT INTO accounts (id, email, created_at) VALUES (?, ?, ?) ON CONFLICT (email) DO NOTHING', [newId, email, now])
    const a = await one<AccountRow>(this.sql, 'SELECT * FROM accounts WHERE email = ?', [email])
    if (!a) throw new Error('Konto konnte nicht angelegt werden')
    return a
  }
  getAccount(id: string): Promise<AccountRow | null> {
    return one<AccountRow>(this.sql, 'SELECT * FROM accounts WHERE id = ?', [id])
  }
  async setIdentity(accountId: string, i: { id: string; boxPublic: string; signPublic: string }): Promise<'ok' | 'conflict'> {
    const n = await this.sql.run('UPDATE accounts SET identity_id = ?, box_public = ?, sign_public = ? WHERE id = ? AND identity_id IS NULL', [
      i.id,
      i.boxPublic,
      i.signPublic,
      accountId,
    ])
    if (n > 0) return 'ok'
    const a = await this.getAccount(accountId)
    return a && a.identity_id === i.id && a.box_public === i.boxPublic && a.sign_public === i.signPublic ? 'ok' : 'conflict'
  }
  async createSession(s: SessionRow): Promise<void> {
    await this.sql.run(
      'INSERT INTO sessions (token_hash, account_id, device_id, issued_by_device, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [s.token_hash, s.account_id, s.device_id, s.issued_by_device, s.created_at, s.last_seen_at, s.expires_at],
    )
  }
  getSession(tokenHash: string): Promise<SessionLookup | null> {
    return one<SessionLookup>(
      this.sql,
      `SELECT s.token_hash, s.account_id, s.device_id, s.issued_by_device, s.created_at, s.last_seen_at, s.expires_at,
              d.account_id AS device_account_id, d.revoked_at AS device_revoked_at
       FROM sessions s LEFT JOIN devices d ON d.id = s.device_id WHERE s.token_hash = ?`,
      [tokenHash],
    )
  }
  async touchSession(tokenHash: string, now: number): Promise<void> {
    await this.sql.run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', [now, tokenHash])
  }
  async bindSession(tokenHash: string, deviceId: string, expiresAt: number): Promise<boolean> {
    return (await this.sql.run('UPDATE sessions SET device_id = ?, expires_at = ?, issued_by_device = NULL WHERE token_hash = ? AND device_id IS NULL', [deviceId, expiresAt, tokenHash])) > 0
  }
  async deleteSession(tokenHash: string): Promise<boolean> {
    return (await this.sql.run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash])) > 0
  }

  // ---------- Geräte ----------
  async insertDevice(d: DeviceRow): Promise<'created' | 'exists' | 'conflict'> {
    const n = await this.sql.run(
      'INSERT INTO devices (id, account_id, name, certificate, created_at, last_seen_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, NULL) ON CONFLICT (id) DO NOTHING',
      [d.id, d.account_id, d.name, d.certificate, d.created_at, d.last_seen_at],
    )
    if (n > 0) return 'created'
    const e = await this.getDevice(d.id)
    return e && e.account_id === d.account_id && e.revoked_at === null ? 'exists' : 'conflict'
  }
  getDevice(id: string): Promise<DeviceRow | null> {
    return one<DeviceRow>(this.sql, 'SELECT * FROM devices WHERE id = ?', [id])
  }
  listDevices(accountId: string): Promise<DeviceRow[]> {
    return this.sql.all<DeviceRow>('SELECT * FROM devices WHERE account_id = ? AND revoked_at IS NULL ORDER BY created_at', [accountId])
  }
  async revokeDevice(accountId: string, id: string, now: number): Promise<string[] | null> {
    return this.sql.tx(async (t) => {
      const n = await t.run('UPDATE devices SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL', [now, id, accountId])
      if (n === 0) return null
      // eigene Sitzungen und alle, die das Gerät ausgestellt hat (z. B. für ein gerade gekoppeltes Gerät)
      const gone = await t.all<{ token_hash: string }>('DELETE FROM sessions WHERE device_id = ? OR issued_by_device = ? RETURNING token_hash', [id, id])
      return gone.map((r) => r.token_hash)
    })
  }
  async touchDevice(id: string, now: number): Promise<void> {
    await this.sql.run('UPDATE devices SET last_seen_at = ? WHERE id = ?', [now, id])
  }

  // ---------- Bereiche ----------
  createSpace(s: { id: string; kind: string; accountId: string; sealedKey: string; now: number }): Promise<'created' | 'exists'> {
    return this.sql.tx(async (t) => {
      const n = await t.run('INSERT INTO spaces (id, kind, created_at, key_version) VALUES (?, ?, ?, 1) ON CONFLICT (id) DO NOTHING', [s.id, s.kind, s.now])
      if (n === 0) return 'exists'
      await t.run('INSERT INTO space_members (space_id, account_id, role, sealed_key, key_version) VALUES (?, ?, ?, ?, 1)', [s.id, s.accountId, 'owner', s.sealedKey])
      return 'created'
    })
  }
  getMembership(spaceId: string, accountId: string): Promise<MembershipRow | null> {
    return one<MembershipRow>(this.sql, `${MEMBERSHIP} WHERE s.id = ? AND m.account_id = ?`, [spaceId, accountId])
  }
  listMemberships(accountId: string): Promise<MembershipRow[]> {
    return this.sql.all<MembershipRow>(`${MEMBERSHIP} WHERE m.account_id = ? ORDER BY s.created_at, s.id`, [accountId])
  }
  async putMember(m: { spaceId: string; accountId: string; role: string; sealedKey: string; keyVersion: number }): Promise<void> {
    await this.sql.run(
      `INSERT INTO space_members (space_id, account_id, role, sealed_key, key_version) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (space_id, account_id) DO UPDATE SET role = excluded.role, sealed_key = excluded.sealed_key, key_version = excluded.key_version`,
      [m.spaceId, m.accountId, m.role, m.sealedKey, m.keyVersion],
    )
  }
  async memberAccounts(spaceId: string): Promise<string[]> {
    return (await this.sql.all<{ account_id: string }>('SELECT account_id FROM space_members WHERE space_id = ?', [spaceId])).map((r) => r.account_id)
  }

  // ---------- Objekte und Log ----------
  async createObject(o: Omit<ObjectRow, 'deleted'>): Promise<'created' | 'exists' | 'conflict'> {
    const n = await this.sql.run(
      'INSERT INTO objects (id, space_id, kind, wrapped_key, meta, created_at, deleted) VALUES (?, ?, ?, ?, ?, ?, 0) ON CONFLICT (id) DO NOTHING',
      [o.id, o.space_id, o.kind, o.wrapped_key, o.meta, o.created_at],
    )
    if (n > 0) return 'created'
    const e = await this.getObject(o.id)
    return e && e.space_id === o.space_id && e.kind === o.kind ? 'exists' : 'conflict'
  }
  getObject(id: string): Promise<ObjectRow | null> {
    return one<ObjectRow>(this.sql, 'SELECT * FROM objects WHERE id = ?', [id])
  }
  listObjects(spaceId: string): Promise<ObjectRow[]> {
    return this.sql.all<ObjectRow>('SELECT * FROM objects WHERE space_id = ? ORDER BY created_at, id', [spaceId])
  }
  async getObjects(ids: string[]): Promise<ObjectRow[]> {
    if (ids.length === 0) return []
    return this.sql.all<ObjectRow>(`SELECT * FROM objects WHERE id IN (${ids.map(() => '?').join(', ')})`, ids)
  }
  appendLog(
    objectId: string,
    deviceId: string | null,
    entries: { id: string; body: string; size: number }[],
    now: number,
    quotaBytes = 0,
  ): Promise<number[] | 'quota'> {
    return this.sql.tx(async (t) => {
      // Postgres: Anhänge hintereinander festschreiben, damit seq in Festschreib-Reihenfolge steigt und der Feed nichts überspringt.
      // Dieselbe Sperre macht die Kontingent-Prüfung unten frei von Wettläufen (SQLite: BEGIN IMMEDIATE).
      if (t.dialect === 'postgres') await t.all('SELECT pg_advisory_xact_lock(727274)')
      if (quotaBytes > 0) {
        // nur neue Einträge zählen; bereits vorhandene (idempotente Wiederholung) kosten nichts
        const ids = entries.map((e) => e.id)
        const have = new Set(
          (await t.all<{ entry_id: string }>(`SELECT entry_id FROM log WHERE object_id = ? AND entry_id IN (${ids.map(() => '?').join(', ')})`, [objectId, ...ids])).map(
            (r) => r.entry_id,
          ),
        )
        const seen = new Set<string>()
        let adding = 0
        for (const e of entries) {
          if (have.has(e.id) || seen.has(e.id)) continue
          seen.add(e.id)
          adding += e.size
        }
        if (adding > 0) {
          const owners = await t.all<{ account_id: string }>(
            "SELECT m.account_id FROM objects o JOIN space_members m ON m.space_id = o.space_id AND m.role = 'owner' WHERE o.id = ?",
            [objectId],
          )
          for (const o of owners) if ((await usage(t, o.account_id)) + adding > quotaBytes) return 'quota'
        }
      }
      const seqs: number[] = []
      for (const e of entries) {
        const r = await one<{ seq: number }>(
          t,
          'INSERT INTO log (object_id, entry_id, body, device_id, size, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (object_id, entry_id) DO NOTHING RETURNING seq',
          [objectId, e.id, e.body, deviceId, e.size, now],
        )
        const seq = r ?? (await one<{ seq: number }>(t, 'SELECT seq FROM log WHERE object_id = ? AND entry_id = ?', [objectId, e.id]))
        if (!seq) throw new Error('Log-Eintrag fehlt nach dem Anhängen')
        seqs.push(Number(seq.seq))
      }
      return seqs
    })
  }
  usageBytes(accountId: string): Promise<number> {
    return usage(this.sql, accountId)
  }
  readLog(objectId: string, after: number, limit: number): Promise<LogRow[]> {
    return this.sql.all<LogRow>(`SELECT ${LOG_COLS} FROM log l WHERE l.object_id = ? AND l.seq > ? ORDER BY l.seq LIMIT ?`, [objectId, after, limit])
  }
  feed(accountId: string, after: number, limit: number): Promise<LogRow[]> {
    return this.sql.all<LogRow>(
      `SELECT ${LOG_COLS} FROM log l
       JOIN objects o ON o.id = l.object_id
       JOIN space_members m ON m.space_id = o.space_id
       WHERE m.account_id = ? AND l.seq > ? ORDER BY l.seq LIMIT ?`,
      [accountId, after, limit],
    )
  }

  // ---------- Kopplung ----------
  async createPairing(p: { id: string; accountId: string; createdAt: number; expiresAt: number }): Promise<boolean> {
    return (
      (await this.sql.run('INSERT INTO pairing (id, account_id, created_at, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING', [
        p.id,
        p.accountId,
        p.createdAt,
        p.expiresAt,
      ])) > 0
    )
  }
  getPairing(id: string): Promise<PairingRow | null> {
    return one<PairingRow>(this.sql, 'SELECT * FROM pairing WHERE id = ?', [id])
  }
  setPairingField(id: string, accountId: string, field: PairingField, value: string, now: number): Promise<'ok' | 'not_found' | 'conflict' | 'order'> {
    const before = PAIRING_BEFORE[field]
    const col = PAIRING_COLS[field] // feste Spaltennamen, nie aus der Anfrage
    return this.sql.tx(async (t) => {
      const n = await t.run(
        `UPDATE pairing SET ${col} = ? WHERE id = ? AND account_id = ? AND expires_at > ? AND ${col} IS NULL${before ? ` AND ${PAIRING_COLS[before]} IS NOT NULL` : ''}`,
        [value, id, accountId, now],
      )
      if (n > 0) return 'ok'
      const p = await one<PairingRow>(t, 'SELECT * FROM pairing WHERE id = ?', [id])
      if (!p || p.account_id !== accountId || Number(p.expires_at) <= now) return 'not_found'
      if (p[field] !== null) return 'conflict'
      return 'order'
    })
  }
  takePairingAnswer(id: string, accountId: string, now: number): Promise<string | null> {
    return this.sql.tx(async (t) => {
      const r = await one<{ answer: string }>(
        t,
        'DELETE FROM pairing WHERE id = ? AND account_id = ? AND expires_at > ? AND answer IS NOT NULL RETURNING answer',
        [id, accountId, now],
      )
      return r?.answer ?? null
    })
  }

  async cleanup(now: number): Promise<void> {
    await this.sql.run('DELETE FROM auth_pending WHERE expires_at <= ?', [now])
    await this.sql.run('DELETE FROM pairing WHERE expires_at <= ?', [now])
    await this.sql.run('DELETE FROM sessions WHERE expires_at <= ?', [now])
  }
}

const PAIRING_COLS: Record<PairingField, string> = { challenge: 'challenge', reveal: 'reveal', answer: 'answer' }
const PAIRING_BEFORE: Record<PairingField, PairingField | null> = { challenge: null, reveal: 'challenge', answer: 'reveal' }

async function usage(sql: Sql, accountId: string): Promise<number> {
  const r = await one<{ used: number | string | null }>(
    sql,
    `SELECT COALESCE(SUM(l.size), 0) AS used FROM log l
     JOIN objects o ON o.id = l.object_id
     JOIN space_members m ON m.space_id = o.space_id AND m.role = 'owner'
     WHERE m.account_id = ?`,
    [accountId],
  )
  return Number(r?.used ?? 0)
}

/** Speicher öffnen und Migrationen einspielen */
export async function openStore(opts: { databaseUrl: string | null; sqlitePath: string }): Promise<Store> {
  const sql = opts.databaseUrl ? openPostgres(opts.databaseUrl) : openSqlite(opts.sqlitePath)
  await migrate(sql)
  return new SqlStore(sql)
}
