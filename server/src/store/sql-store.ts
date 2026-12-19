// Gemeinsame Store-Logik für SQLite und Postgres (nur portables SQL: ON CONFLICT, RETURNING).
import { BillingStore } from './billing-store'
import { migrate } from './migrations'
import { openPostgres } from './postgres'
import { one, type Sql } from './sql'
import { openSqlite } from './sqlite'
import { WebStore } from './web-store'
import { COMPACTABLE_PREFIX, type ArtifactRole, type OrgRole, type SpaceRole } from '@alraune/protocol'
import type {
  AccountRow,
  BlobCreateResult,
  BlobRow,
  DeviceRow,
  GrantResult,
  InviteRow,
  InviteViewRow,
  LinkRow,
  LogRow,
  OidcFlowPatch,
  OidcFlowRow,
  MemberRow,
  MembershipRow,
  ObjectKeyRow,
  ObjectRightRow,
  ObjectRow,
  OrgMemberRow,
  OrgMembershipRow,
  OrgRow,
  PairingField,
  PairingRow,
  PendingRow,
  RotationInput,
  SessionLookup,
  SessionRow,
  SpaceRow,
  Store,
  TeamRow,
} from './types'

const MEMBERSHIP = `SELECT s.id, s.kind, s.created_at, s.key_version, s.meta, s.rotation_due, s.org_id, m.role, m.sealed_key,
       m.key_version AS member_key_version, m.grant_json,
       (SELECT COUNT(*) FROM space_members c WHERE c.space_id = s.id) AS member_count
  FROM spaces s JOIN space_members m ON m.space_id = s.id`
/** So lange bleibt ein abgelaufener Link als Grabstein (ohne Inhalt) stehen */
export const LINK_TOMBSTONE_MS = 30 * 86_400_000
const LOG_COLS = 'l.seq, l.object_id, l.entry_id, l.body, l.device_id, l.size, l.at, l.key_version'
const INVITE_VIEW = `SELECT i.*, g.meta AS org_meta, COALESCE(a.email, '') AS invited_by_email
  FROM invites i JOIN orgs g ON g.id = i.org_id LEFT JOIN accounts a ON a.id = i.invited_by`

/** Bereichs-Zeile für die Dauer der Transaktion sperren (Postgres; SQLite sperrt mit BEGIN IMMEDIATE ohnehin alles) */
function lockSpace(t: Sql, id: string): Promise<{ key_version: number } | null> {
  return one<{ key_version: number }>(t, `SELECT key_version FROM spaces WHERE id = ?${t.dialect === 'postgres' ? ' FOR UPDATE' : ''}`, [id])
}
async function ownerCount(t: Sql, spaceId: string): Promise<number> {
  return Number((await one<{ n: number }>(t, "SELECT COUNT(*) AS n FROM space_members WHERE space_id = ? AND role = 'owner'", [spaceId]))?.n ?? 0)
}
/** Mitglied entfernen: rotation_due setzen, wenn noch jemand übrig ist, und seine Links auf Objekte des Bereichs löschen */
async function dropMember(t: Sql, spaceId: string, accountId: string): Promise<void> {
  await t.run('DELETE FROM space_members WHERE space_id = ? AND account_id = ?', [spaceId, accountId])
  await t.run('UPDATE spaces SET rotation_due = 1 WHERE id = ? AND EXISTS (SELECT 1 FROM space_members WHERE space_id = ?)', [spaceId, spaceId])
  await t.run('DELETE FROM links WHERE account_id = ? AND object_id IN (SELECT id FROM objects WHERE space_id = ?)', [accountId, spaceId])
  await t.run('DELETE FROM object_rights WHERE account_id = ? AND object_id IN (SELECT id FROM objects WHERE space_id = ?)', [accountId, spaceId])
}

const OIDC_LOOKUP = { id: 'id', poll_hash: 'poll_hash', state_hash: 'state_hash' } as const
const OIDC_PATCHABLE = new Set(['binding_hash', 'state_hash', 'nonce', 'verifier', 'account_email', 'confirm_hash', 'confirmed', 'error'])

export class SqlStore implements Store {
  readonly kind: 'sqlite' | 'postgres'
  readonly billing: BillingStore
  readonly web: WebStore
  constructor(private readonly sql: Sql) {
    this.kind = sql.dialect
    this.billing = new BillingStore(sql)
    this.web = new WebStore(sql)
  }

  close(): Promise<void> {
    return this.sql.close()
  }

  async ping(): Promise<void> {
    await this.sql.all('SELECT 1')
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
              d.account_id AS device_account_id, d.revoked_at AS device_revoked_at, a.delete_after AS account_delete_after
       FROM sessions s JOIN accounts a ON a.id = s.account_id LEFT JOIN devices d ON d.id = s.device_id WHERE s.token_hash = ?`,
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
  createSpace(s: { id: string; kind: string; accountId: string; sealedKey: string; now: number; meta?: string; orgId?: string | null }): Promise<'created' | 'exists'> {
    return this.sql.tx(async (t) => {
      const n = await t.run('INSERT INTO spaces (id, kind, created_at, key_version, meta, org_id) VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT (id) DO NOTHING', [
        s.id,
        s.kind,
        s.now,
        s.meta ?? '',
        s.orgId ?? null,
      ])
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
  createObject(o: Omit<ObjectRow, 'deleted'>): Promise<'created' | 'exists' | 'conflict'> {
    return this.sql.tx(async (t) => {
      const n = await t.run(
        'INSERT INTO objects (id, space_id, kind, wrapped_key, meta, created_at, deleted) VALUES (?, ?, ?, ?, ?, ?, 0) ON CONFLICT (id) DO NOTHING',
        [o.id, o.space_id, o.kind, o.wrapped_key, o.meta, o.created_at],
      )
      if (n > 0) {
        // Inhalts-Schlüssel gehört zur aktuellen Version des Bereichs
        await t.run('INSERT INTO object_keys (object_id, key_version, wrapped_key) SELECT ?, key_version, ? FROM spaces WHERE id = ?', [o.id, o.wrapped_key, o.space_id])
        return 'created'
      }
      const e = await one<ObjectRow>(t, 'SELECT * FROM objects WHERE id = ?', [o.id])
      return e && e.space_id === o.space_id && e.kind === o.kind ? 'exists' : 'conflict'
    })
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
    keyVersion: number | null = null,
  ): Promise<number[] | 'quota' | 'version'> {
    return this.sql.tx(async (t) => {
      // Postgres: Anhänge hintereinander festschreiben, damit seq in Festschreib-Reihenfolge steigt und der Feed nichts überspringt.
      // Dieselbe Sperre macht die Kontingent-Prüfung unten frei von Wettläufen (SQLite: BEGIN IMMEDIATE).
      if (t.dialect === 'postgres') await t.all('SELECT pg_advisory_xact_lock(727274)')
      // Schlüssel-Version: Schlüsselwechsel und Verschieben nehmen dieselbe Sperre, die Version ist also bis zum Ende fest
      const cur = await one<{ key_version: number }>(t, 'SELECT s.key_version FROM objects o JOIN spaces s ON s.id = o.space_id WHERE o.id = ?', [objectId])
      if (!cur) throw new Error('Objekt fehlt beim Anhängen')
      const version = Number(cur.key_version)
      if (keyVersion !== null && keyVersion !== version) return 'version'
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
          'INSERT INTO log (object_id, entry_id, body, device_id, size, at, key_version) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (object_id, entry_id) DO NOTHING RETURNING seq',
          [objectId, e.id, e.body, deviceId, e.size, now, version],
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
  usageDetail(accountId: string): Promise<{ logBytes: number; fileBytes: number }> {
    return usageParts(this.sql, accountId)
  }
  compactLog(
    objectId: string,
    deviceId: string | null,
    entry: { id: string; body: string; size: number },
    remove: string[],
    now: number,
    quotaBytes = 0,
    keyVersion: number | null = null,
  ): Promise<{ seq: number; removed: number } | 'quota' | 'version'> {
    return this.sql.tx(async (t) => {
      // Gleiche Sperre wie beim Anhängen: seq steigt in Festschreib-Reihenfolge, die Schlüssel-Version bleibt fest
      if (t.dialect === 'postgres') await t.all('SELECT pg_advisory_xact_lock(727274)')
      const cur = await one<{ key_version: number }>(t, 'SELECT s.key_version FROM objects o JOIN spaces s ON s.id = o.space_id WHERE o.id = ?', [objectId])
      if (!cur) throw new Error('Objekt fehlt beim Verdichten')
      const version = Number(cur.key_version)
      if (keyVersion !== null && keyVersion !== version) return 'version'
      // Kontingent wie beim Anhängen (vor dem Löschen gezählt): Verdichten ist kein Weg an der Grenze vorbei.
      // Ausnahme: die Momentaufnahme ist nicht größer als das, was sie ersetzt – das gibt Platz frei und muss auch
      // über der Grenze (nur lesend nach Herabstufung) gehen.
      const ids = [...new Set(remove)].filter((x) => x !== entry.id && x.startsWith(COMPACTABLE_PREFIX))
      let freed = 0
      for (let i = 0; i < ids.length && freed < entry.size; i += 500) {
        const part = ids.slice(i, i + 500)
        const r = await one<{ n: number | string | null }>(
          t,
          `SELECT SUM(size) AS n FROM log WHERE object_id = ? AND entry_id IN (${part.map(() => '?').join(', ')})`,
          [objectId, ...part],
        )
        freed += Number(r?.n ?? 0)
      }
      if (quotaBytes > 0 && entry.size > freed && !(await one(t, 'SELECT 1 AS x FROM log WHERE object_id = ? AND entry_id = ?', [objectId, entry.id]))) {
        const owners = await t.all<{ account_id: string }>(
          "SELECT m.account_id FROM objects o JOIN space_members m ON m.space_id = o.space_id AND m.role = 'owner' WHERE o.id = ?",
          [objectId],
        )
        for (const o of owners) if ((await usage(t, o.account_id)) + entry.size > quotaBytes) return 'quota'
      }
      const r = await one<{ seq: number }>(
        t,
        'INSERT INTO log (object_id, entry_id, body, device_id, size, at, key_version) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (object_id, entry_id) DO NOTHING RETURNING seq',
        [objectId, entry.id, entry.body, deviceId, entry.size, now, version],
      )
      const seq = r ?? (await one<{ seq: number }>(t, 'SELECT seq FROM log WHERE object_id = ? AND entry_id = ?', [objectId, entry.id]))
      if (!seq) throw new Error('Momentaufnahme fehlt nach dem Anhängen')
      // Nur verdichtbare Einträge (Präfix), nie die eben angehängte Momentaufnahme (ids oben gefiltert)
      let removed = 0
      for (let i = 0; i < ids.length; i += 500) {
        const part = ids.slice(i, i + 500)
        removed += await t.run(`DELETE FROM log WHERE object_id = ? AND entry_id IN (${part.map(() => '?').join(', ')})`, [objectId, ...part])
      }
      return { seq: Number(seq.seq), removed }
    })
  }
  readLog(objectId: string, after: number, limit: number): Promise<LogRow[]> {
    return this.sql.all<LogRow>(`SELECT ${LOG_COLS} FROM log l WHERE l.object_id = ? AND l.seq > ? ORDER BY l.seq LIMIT ?`, [objectId, after, limit])
  }
  async countLog(objectId: string, after: number): Promise<number> {
    return Number((await one<{ n: number }>(this.sql, 'SELECT COUNT(*) AS n FROM log WHERE object_id = ? AND seq > ?', [objectId, after]))?.n ?? 0)
  }
  async countFeed(accountId: string, after: number): Promise<number> {
    return Number(
      (await one<{ n: number }>(
        this.sql,
        `SELECT COUNT(*) AS n FROM log l
         JOIN objects o ON o.id = l.object_id
         JOIN space_members m ON m.space_id = o.space_id
         WHERE m.account_id = ? AND l.seq > ?`,
        [accountId, after],
      ))?.n ?? 0,
    )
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

  // ---------- Firmenkonto-Anmeldung (OIDC) ----------
  async createOidcFlow(f: Parameters<Store['createOidcFlow']>[0]): Promise<void> {
    await this.sql.run('INSERT INTO oidc_flows (id, poll_hash, user_code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', [
      f.id, f.poll_hash, f.user_code_hash, f.created_at, f.expires_at,
    ])
  }
  findOidcFlow(by: 'id' | 'poll_hash' | 'state_hash', value: string, now: number): Promise<OidcFlowRow | null> {
    const col = OIDC_LOOKUP[by]
    return one<OidcFlowRow>(this.sql, `SELECT * FROM oidc_flows WHERE ${col} = ? AND expires_at > ?`, [value, now])
  }
  async updateOidcFlow(id: string, patch: OidcFlowPatch, expect: OidcFlowPatch, now: number): Promise<boolean> {
    const set: string[] = []
    const where: string[] = ['id = ?', 'expires_at > ?']
    const setParams: unknown[] = []
    const whereParams: unknown[] = [id, now]
    for (const [k, v] of Object.entries(patch)) {
      if (!OIDC_PATCHABLE.has(k)) throw new Error(`oidc_flows: Spalte ${k} nicht änderbar`)
      set.push(`${k} = ?`)
      setParams.push(typeof v === 'boolean' ? Number(v) : v)
    }
    for (const [k, v] of Object.entries(expect)) {
      if (!OIDC_PATCHABLE.has(k)) throw new Error(`oidc_flows: Spalte ${k} nicht prüfbar`)
      if (v === null) where.push(`${k} IS NULL`)
      else {
        where.push(`${k} = ?`)
        whereParams.push(typeof v === 'boolean' ? Number(v) : v)
      }
    }
    if (set.length === 0) return false
    return (await this.sql.run(`UPDATE oidc_flows SET ${set.join(', ')} WHERE ${where.join(' AND ')}`, [...setParams, ...whereParams])) === 1
  }
  async bumpOidcAttempts(id: string): Promise<number> {
    const r = await one<{ attempts: number }>(this.sql, 'UPDATE oidc_flows SET attempts = attempts + 1 WHERE id = ? RETURNING attempts', [id])
    return Number(r?.attempts ?? 0)
  }
  async deleteOidcFlow(id: string): Promise<boolean> {
    return (await this.sql.run('DELETE FROM oidc_flows WHERE id = ?', [id])) === 1
  }
  async countOidcFlows(now: number): Promise<number> {
    return Number((await one<{ n: number }>(this.sql, 'SELECT COUNT(*) AS n FROM oidc_flows WHERE expires_at > ?', [now]))?.n ?? 0)
  }

  // ---------- Große Dateien ----------
  createBlob(b: { id: string; objectId: string; accountId: string; size: number; parts: number; now: number }, quotaBytes = 0): Promise<BlobCreateResult> {
    return this.sql.tx(async (t) => {
      // dieselbe Sperre wie appendLog: Kontingent-Prüfung und Anlegen ohne Wettlauf mit anderen Schreibern
      if (t.dialect === 'postgres') await t.all('SELECT pg_advisory_xact_lock(727274)')
      const e = await one<{ object_id: string; account_id: string; size: number; parts: number }>(t, 'SELECT object_id, account_id, size, parts FROM blobs WHERE id = ?', [b.id])
      if (e) return e.object_id === b.objectId && e.account_id === b.accountId && Number(e.size) === b.size && Number(e.parts) === b.parts ? 'exists' : 'conflict'
      if (quotaBytes > 0) {
        const owners = await t.all<{ account_id: string }>(
          "SELECT m.account_id FROM objects o JOIN space_members m ON m.space_id = o.space_id AND m.role = 'owner' WHERE o.id = ?",
          [b.objectId],
        )
        for (const o of owners) if ((await usage(t, o.account_id)) + b.size > quotaBytes) return 'quota'
      }
      await t.run('INSERT INTO blobs (id, object_id, account_id, size, parts, complete, created_at, completed_at) VALUES (?, ?, ?, ?, ?, 0, ?, NULL)', [
        b.id,
        b.objectId,
        b.accountId,
        b.size,
        b.parts,
        b.now,
      ])
      return 'created'
    })
  }
  getBlob(id: string): Promise<BlobRow | null> {
    return one<BlobRow>(
      this.sql,
      'SELECT b.*, (SELECT COALESCE(SUM(p.size), 0) FROM blob_parts p WHERE p.blob_id = b.id) AS stored FROM blobs b WHERE b.id = ?',
      [id],
    )
  }
  async blobParts(id: string): Promise<number[]> {
    return (await this.sql.all<{ idx: number }>('SELECT idx FROM blob_parts WHERE blob_id = ? ORDER BY idx', [id])).map((r) => Number(r.idx))
  }
  putBlobPart(id: string, idx: number, size: number): Promise<'ok' | 'size' | 'complete' | 'not_found'> {
    return this.sql.tx(async (t) => {
      const b = await one<{ size: number; complete: number }>(t, `SELECT size, complete FROM blobs WHERE id = ?${t.dialect === 'postgres' ? ' FOR UPDATE' : ''}`, [id])
      if (!b) return 'not_found'
      if (Number(b.complete)) return 'complete'
      const r = await one<{ stored: number | string }>(t, 'SELECT COALESCE(SUM(size), 0) AS stored FROM blob_parts WHERE blob_id = ? AND idx <> ?', [id, idx])
      if (Number(r?.stored ?? 0) + size > Number(b.size)) return 'size'
      await t.run('INSERT INTO blob_parts (blob_id, idx, size) VALUES (?, ?, ?) ON CONFLICT (blob_id, idx) DO UPDATE SET size = excluded.size', [id, idx, size])
      return 'ok'
    })
  }
  completeBlob(id: string, now: number): Promise<'ok' | 'missing' | 'size' | 'not_found'> {
    return this.sql.tx(async (t) => {
      const b = await one<{ size: number; parts: number; complete: number }>(t, `SELECT size, parts, complete FROM blobs WHERE id = ?${t.dialect === 'postgres' ? ' FOR UPDATE' : ''}`, [id])
      if (!b) return 'not_found'
      if (Number(b.complete)) return 'ok'
      const r = await one<{ n: number | string; stored: number | string }>(t, 'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS stored FROM blob_parts WHERE blob_id = ? AND idx < ?', [id, b.parts])
      if (Number(r?.n ?? 0) !== Number(b.parts)) return 'missing'
      if (Number(r?.stored ?? 0) !== Number(b.size)) return 'size'
      await t.run('UPDATE blobs SET complete = 1, completed_at = ? WHERE id = ?', [now, id])
      return 'ok'
    })
  }
  deleteBlob(id: string): Promise<number[] | null> {
    return this.sql.tx(async (t) => {
      const b = await one<{ parts: number }>(t, 'SELECT parts FROM blobs WHERE id = ?', [id])
      if (!b) return null
      // alle angekündigten Nummern: ein Teil kann im Speicher liegen, ohne dass sein Vermerk geschrieben wurde (Abbruch dazwischen)
      const parts = Array.from({ length: Number(b.parts) }, (_, i) => i)
      await t.run('DELETE FROM blob_parts WHERE blob_id = ?', [id])
      await t.run('DELETE FROM blobs WHERE id = ?', [id])
      return parts
    })
  }
  async staleBlobs(before: number, limit: number): Promise<string[]> {
    return (await this.sql.all<{ id: string }>('SELECT id FROM blobs WHERE complete = 0 AND created_at < ? ORDER BY created_at LIMIT ?', [before, limit])).map((r) => r.id)
  }

  async cleanup(now: number): Promise<void> {
    await this.sql.run('DELETE FROM auth_pending WHERE expires_at <= ?', [now])
    await this.sql.run('DELETE FROM oidc_flows WHERE expires_at <= ?', [now])
    await this.sql.run('DELETE FROM pairing WHERE expires_at <= ?', [now])
    await this.sql.run('DELETE FROM sessions WHERE expires_at <= ?', [now])
    // Abgelaufene Links: Inhalt sofort weg, die Zeile bleibt als Grabstein (Web-Ansicht zeigt „abgelaufen“, nicht
    // „unbekannt“) und wird LINK_TOMBSTONE_MS nach dem Ablauf ganz gelöscht
    await this.sql.run("UPDATE links SET body = '', size = 0 WHERE expires_at IS NOT NULL AND expires_at <= ? AND size > 0", [now])
    await this.sql.run('DELETE FROM links WHERE expires_at IS NOT NULL AND expires_at <= ?', [now - LINK_TOMBSTONE_MS])
    await this.sql.run('DELETE FROM invites WHERE expires_at <= ?', [now])
  }

  // ---------- Teilen ----------
  findAccountByEmail(email: string): Promise<AccountRow | null> {
    return one<AccountRow>(this.sql, 'SELECT * FROM accounts WHERE email = ?', [email])
  }
  getSpace(id: string): Promise<SpaceRow | null> {
    return one<SpaceRow>(this.sql, 'SELECT id, kind, created_at, key_version, meta, rotation_due, org_id FROM spaces WHERE id = ?', [id])
  }
  listMembers(spaceId: string): Promise<MemberRow[]> {
    return this.sql.all<MemberRow>(
      `SELECT m.account_id, a.email, m.role, m.key_version, m.grant_json, a.identity_id, a.box_public, a.sign_public
       FROM space_members m JOIN accounts a ON a.id = m.account_id WHERE m.space_id = ? ORDER BY a.email, m.account_id`,
      [spaceId],
    )
  }
  grantMember(m: { spaceId: string; accountId: string; role: SpaceRole; sealedKey: string; keyVersion: number; grantJson: string }): Promise<GrantResult> {
    return this.sql.tx(async (t) => {
      const sp = await lockSpace(t, m.spaceId)
      if (!sp) return 'not_found'
      if (Number(sp.key_version) !== m.keyVersion) return 'version'
      const before = await one<{ role: string }>(t, 'SELECT role FROM space_members WHERE space_id = ? AND account_id = ?', [m.spaceId, m.accountId])
      if (before?.role === 'owner' && m.role !== 'owner' && (await ownerCount(t, m.spaceId)) <= 1) return 'last_owner'
      await t.run(
        `INSERT INTO space_members (space_id, account_id, role, sealed_key, key_version, grant_json) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (space_id, account_id) DO UPDATE SET role = excluded.role, sealed_key = excluded.sealed_key, key_version = excluded.key_version, grant_json = excluded.grant_json`,
        [m.spaceId, m.accountId, m.role, m.sealedKey, m.keyVersion, m.grantJson],
      )
      return before ? 'updated' : 'created'
    })
  }
  removeMember(spaceId: string, accountId: string): Promise<'ok' | 'not_found' | 'last_owner'> {
    return this.sql.tx(async (t) => {
      if (!(await lockSpace(t, spaceId))) return 'not_found'
      const m = await one<{ role: string }>(t, 'SELECT role FROM space_members WHERE space_id = ? AND account_id = ?', [spaceId, accountId])
      if (!m) return 'not_found'
      if (m.role === 'owner' && (await ownerCount(t, spaceId)) <= 1) return 'last_owner'
      await dropMember(t, spaceId, accountId)
      return 'ok'
    })
  }
  rotateSpace(r: RotationInput): Promise<'ok' | 'version' | 'members' | 'objects'> {
    return this.sql.tx(async (t) => {
      // dieselbe Sperre wie beim Anhängen: kein Eintrag rutscht mit der alten Version hinter den Wechsel
      if (t.dialect === 'postgres') await t.all('SELECT pg_advisory_xact_lock(727274)')
      const sp = await lockSpace(t, r.spaceId)
      if (!sp || Number(sp.key_version) + 1 !== r.keyVersion) return 'version'
      const current = await t.all<{ account_id: string; role: string }>('SELECT account_id, role FROM space_members WHERE space_id = ?', [r.spaceId])
      const given = new Map(r.members.map((m) => [m.accountId, m]))
      if (given.size !== r.members.length || given.size !== current.length) return 'members'
      for (const c of current) if (given.get(c.account_id)?.role !== c.role) return 'members'
      const objs = await t.all<{ id: string }>('SELECT id FROM objects WHERE space_id = ?', [r.spaceId])
      const keys = new Map(r.objects.map((o) => [o.id, o.wrappedKey]))
      if (keys.size !== r.objects.length || keys.size !== objs.length || objs.some((o) => !keys.has(o.id))) return 'objects'
      await t.run('UPDATE spaces SET key_version = ?, rotation_due = 0 WHERE id = ?', [r.keyVersion, r.spaceId])
      for (const m of r.members)
        await t.run('UPDATE space_members SET sealed_key = ?, key_version = ?, grant_json = ? WHERE space_id = ? AND account_id = ?', [
          m.sealedKey,
          r.keyVersion,
          m.grantJson,
          r.spaceId,
          m.accountId,
        ])
      for (const o of r.objects) {
        await t.run('UPDATE objects SET wrapped_key = ? WHERE id = ?', [o.wrappedKey, o.id])
        await t.run(
          'INSERT INTO object_keys (object_id, key_version, wrapped_key) VALUES (?, ?, ?) ON CONFLICT (object_id, key_version) DO UPDATE SET wrapped_key = excluded.wrapped_key',
          [o.id, r.keyVersion, o.wrappedKey],
        )
      }
      return 'ok'
    })
  }
  getObjectKeys(objectId: string): Promise<ObjectKeyRow[]> {
    return this.sql.all<ObjectKeyRow>('SELECT object_id, key_version, wrapped_key FROM object_keys WHERE object_id = ? ORDER BY key_version', [objectId])
  }
  moveObject(m: { objectId: string; toSpace: string; wrappedKey: string; keyVersion: number; purgeLog?: { accountId: string } }): Promise<'ok' | 'version' | 'history' | 'not_found'> {
    return this.sql.tx(async (t) => {
      if (t.dialect === 'postgres') await t.all('SELECT pg_advisory_xact_lock(727274)')
      const o = await one<{ space_id: string }>(t, 'SELECT space_id FROM objects WHERE id = ?', [m.objectId])
      const target = await lockSpace(t, m.toSpace)
      if (!o || !target) return 'not_found'
      if (Number(target.key_version) !== m.keyVersion) return 'version'
      const from = await lockSpace(t, o.space_id)
      // Nur wenn jeder Eintrag von einem Gerät des anfragenden Kontos stammt: ein Admin eines geteilten Bereichs kann
      // sonst über den Umweg „erst privat, dann zurück“ den Verlauf anderer Mitglieder löschen (dann bleibt das Log)
      if (m.purgeLog) {
        const foreign = await one<{ x: number }>(
          t,
          'SELECT 1 AS x FROM log l WHERE l.object_id = ? AND (l.device_id IS NULL OR l.device_id NOT IN (SELECT id FROM devices WHERE account_id = ?)) LIMIT 1',
          [m.objectId, m.purgeLog.accountId],
        )
        if (!foreign) await t.run('DELETE FROM log WHERE object_id = ?', [m.objectId])
      }
      // Der Inhalts-Schlüssel wird nur neu gewickelt. Einträge unter älteren Schlüsseln (vor einem Schlüsselwechsel)
      // ließen sich danach nicht mehr öffnen – solche Objekte werden nicht verschoben.
      const old = await one<{ n: number }>(t, 'SELECT COUNT(*) AS n FROM log WHERE object_id = ? AND key_version <> ?', [m.objectId, Number(from?.key_version ?? 0)])
      if (Number(old?.n ?? 0) > 0) return 'history'
      await t.run('UPDATE objects SET space_id = ?, wrapped_key = ? WHERE id = ?', [m.toSpace, m.wrappedKey, m.objectId])
      await t.run('DELETE FROM object_keys WHERE object_id = ?', [m.objectId])
      await t.run('INSERT INTO object_keys (object_id, key_version, wrapped_key) VALUES (?, ?, ?)', [m.objectId, m.keyVersion, m.wrappedKey])
      await t.run('UPDATE log SET key_version = ? WHERE object_id = ?', [m.keyVersion, m.objectId])
      return 'ok'
    })
  }

  listObjectRights(objectId: string): Promise<ObjectRightRow[]> {
    return this.sql.all<ObjectRightRow>('SELECT object_id, tag, account_id, role FROM object_rights WHERE object_id = ? ORDER BY tag, account_id', [objectId])
  }
  async setObjectRight(objectId: string, tag: string, accountId: string, role: ArtifactRole | null): Promise<void> {
    if (role === null) {
      await this.sql.run('DELETE FROM object_rights WHERE object_id = ? AND tag = ? AND account_id = ?', [objectId, tag, accountId])
      return
    }
    await this.sql.run(
      'INSERT INTO object_rights (object_id, tag, account_id, role) VALUES (?, ?, ?, ?) ON CONFLICT (object_id, tag, account_id) DO UPDATE SET role = excluded.role',
      [objectId, tag, accountId, role],
    )
  }

  // ---------- Links ----------
  async createLink(l: LinkRow): Promise<'created' | 'conflict'> {
    const n = await this.sql.run(
      'INSERT INTO links (id, account_id, object_id, body, size, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING',
      [l.id, l.account_id, l.object_id, l.body, l.size, l.created_at, l.updated_at, l.expires_at],
    )
    return n > 0 ? 'created' : 'conflict'
  }
  getLink(id: string): Promise<LinkRow | null> {
    return one<LinkRow>(this.sql, 'SELECT * FROM links WHERE id = ?', [id])
  }
  listLinks(accountId: string): Promise<LinkRow[]> {
    return this.sql.all<LinkRow>('SELECT * FROM links WHERE account_id = ? ORDER BY created_at, id', [accountId])
  }
  async updateLink(id: string, accountId: string, body: string, size: number, expiresAt: number | null | undefined, now: number): Promise<boolean> {
    const n =
      expiresAt === undefined
        ? await this.sql.run('UPDATE links SET body = ?, size = ?, updated_at = ? WHERE id = ? AND account_id = ?', [body, size, now, id, accountId])
        : await this.sql.run('UPDATE links SET body = ?, size = ?, updated_at = ?, expires_at = ? WHERE id = ? AND account_id = ?', [body, size, now, expiresAt, id, accountId])
    return n > 0
  }
  async setLinkExpiry(id: string, accountId: string, expiresAt: number | null): Promise<boolean> {
    // updated_at bleibt: es nennt den Stand der Momentaufnahme
    return (await this.sql.run('UPDATE links SET expires_at = ? WHERE id = ? AND account_id = ?', [expiresAt, id, accountId])) > 0
  }
  async deleteLink(id: string, accountId: string): Promise<boolean> {
    return (await this.sql.run('DELETE FROM links WHERE id = ? AND account_id = ?', [id, accountId])) > 0
  }
  publicLink(id: string): Promise<{ body: string; expires_at: number | null; policies: string | null; account_id: string; role: SpaceRole; org_id: string | null } | null> {
    return one(
      this.sql,
      `SELECT l.body, l.expires_at, g.policies, l.account_id, m.role, s.org_id FROM links l
       JOIN objects o ON o.id = l.object_id
       JOIN space_members m ON m.space_id = o.space_id AND m.account_id = l.account_id
       JOIN spaces s ON s.id = o.space_id
       LEFT JOIN orgs g ON g.id = s.org_id
       WHERE l.id = ?`,
      [id],
    )
  }

  // ---------- Organisationen ----------
  createOrg(o: { id: string; meta: string; spaceId: string; sealedKey: string; accountId: string; policies: string; now: number }): Promise<'created' | 'exists'> {
    return this.sql.tx(async (t) => {
      const n = await t.run('INSERT INTO orgs (id, meta, space_id, policies, recovery_account, created_at) VALUES (?, ?, ?, ?, NULL, ?) ON CONFLICT (id) DO NOTHING', [
        o.id,
        o.meta,
        o.spaceId,
        o.policies,
        o.now,
      ])
      if (n === 0) return 'exists'
      const s = await t.run("INSERT INTO spaces (id, kind, created_at, key_version, meta, org_id) VALUES (?, 'org', ?, 1, ?, ?) ON CONFLICT (id) DO NOTHING", [
        o.spaceId,
        o.now,
        o.meta,
        o.id,
      ])
      if (s === 0) throw new SpaceTaken()
      await t.run("INSERT INTO space_members (space_id, account_id, role, sealed_key, key_version) VALUES (?, ?, 'owner', ?, 1)", [o.spaceId, o.accountId, o.sealedKey])
      await t.run("INSERT INTO org_members (org_id, account_id, role, created_at) VALUES (?, ?, 'owner', ?)", [o.id, o.accountId, o.now])
      return 'created'
    }).catch((e: unknown) => {
      if (e instanceof SpaceTaken) return 'exists' as const
      throw e
    })
  }
  getOrg(id: string): Promise<OrgRow | null> {
    return one<OrgRow>(this.sql, 'SELECT * FROM orgs WHERE id = ?', [id])
  }
  listOrgs(accountId: string): Promise<OrgMembershipRow[]> {
    return this.sql.all<OrgMembershipRow>('SELECT g.*, m.role FROM orgs g JOIN org_members m ON m.org_id = g.id WHERE m.account_id = ? ORDER BY g.created_at, g.id', [accountId])
  }
  async getOrgRole(orgId: string, accountId: string): Promise<OrgRole | null> {
    return (await one<{ role: OrgRole }>(this.sql, 'SELECT role FROM org_members WHERE org_id = ? AND account_id = ?', [orgId, accountId]))?.role ?? null
  }
  listOrgMembers(orgId: string): Promise<OrgMemberRow[]> {
    return this.sql.all<OrgMemberRow>(
      `SELECT m.account_id, a.email, m.role, a.identity_id, a.box_public, a.sign_public,
              CASE WHEN EXISTS (SELECT 1 FROM space_members sm JOIN orgs g ON g.space_id = sm.space_id WHERE g.id = m.org_id AND sm.account_id = m.account_id) THEN 1 ELSE 0 END AS in_space
       FROM org_members m JOIN accounts a ON a.id = m.account_id WHERE m.org_id = ? ORDER BY m.created_at, a.email`,
      [orgId],
    )
  }
  async orgOwners(orgId: string): Promise<string[]> {
    return (await this.sql.all<{ account_id: string }>("SELECT account_id FROM org_members WHERE org_id = ? AND role = 'owner' ORDER BY account_id", [orgId])).map((r) => r.account_id)
  }
  async countOrgMembers(orgId: string): Promise<number> {
    return Number((await one<{ n: number }>(this.sql, 'SELECT COUNT(*) AS n FROM org_members WHERE org_id = ?', [orgId]))?.n ?? 0)
  }
  async updateOrg(id: string, patch: { meta?: string; policies?: string }): Promise<void> {
    if (patch.meta !== undefined) await this.sql.run('UPDATE orgs SET meta = ? WHERE id = ?', [patch.meta, id])
    if (patch.policies !== undefined) await this.sql.run('UPDATE orgs SET policies = ? WHERE id = ?', [patch.policies, id])
  }
  setOrgMemberRole(orgId: string, accountId: string, role: OrgRole): Promise<'ok' | 'not_found' | 'last_owner'> {
    return this.sql.tx(async (t) => {
      const m = await one<{ role: string }>(t, 'SELECT role FROM org_members WHERE org_id = ? AND account_id = ?', [orgId, accountId])
      if (!m) return 'not_found'
      if (m.role === 'owner' && role !== 'owner' && (await orgOwnerCount(t, orgId)) <= 1) return 'last_owner'
      await t.run('UPDATE org_members SET role = ? WHERE org_id = ? AND account_id = ?', [role, orgId, accountId])
      return 'ok'
    })
  }
  removeOrgMember(orgId: string, accountId: string): Promise<string[] | 'not_found' | 'last_owner'> {
    return this.sql.tx(async (t) => {
      const m = await one<{ role: string }>(t, 'SELECT role FROM org_members WHERE org_id = ? AND account_id = ?', [orgId, accountId])
      if (!m) return 'not_found'
      if (m.role === 'owner' && (await orgOwnerCount(t, orgId)) <= 1) return 'last_owner'
      await t.run('DELETE FROM org_members WHERE org_id = ? AND account_id = ?', [orgId, accountId])
      const spaces = await t.all<{ id: string }>(
        'SELECT s.id FROM spaces s JOIN space_members m ON m.space_id = s.id WHERE s.org_id = ? AND m.account_id = ? ORDER BY s.id',
        [orgId, accountId],
      )
      for (const s of spaces) {
        // war es der letzte owner eines Team-Bereichs, bleibt der Bereich ohne owner – Org-admins verwalten ihn weiter
        await dropMember(t, s.id, accountId)
      }
      return spaces.map((s) => s.id)
    })
  }
  async createInvite(i: InviteRow): Promise<void> {
    await this.sql.run('INSERT INTO invites (id, org_id, email, role, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      i.id,
      i.org_id,
      i.email,
      i.role,
      i.invited_by,
      i.created_at,
      i.expires_at,
    ])
  }
  getInvite(id: string): Promise<InviteRow | null> {
    return one<InviteRow>(this.sql, 'SELECT * FROM invites WHERE id = ?', [id])
  }
  listOrgInvites(orgId: string, now: number): Promise<InviteViewRow[]> {
    return this.sql.all<InviteViewRow>(`${INVITE_VIEW} WHERE i.org_id = ? AND i.expires_at > ? ORDER BY i.created_at, i.id`, [orgId, now])
  }
  listInvitesForEmail(email: string, now: number): Promise<InviteViewRow[]> {
    return this.sql.all<InviteViewRow>(`${INVITE_VIEW} WHERE i.email = ? AND i.expires_at > ? ORDER BY i.created_at, i.id`, [email, now])
  }
  async deleteInvite(id: string): Promise<boolean> {
    return (await this.sql.run('DELETE FROM invites WHERE id = ?', [id])) > 0
  }
  acceptInvite(id: string, accountId: string, now: number): Promise<boolean> {
    return this.sql.tx(async (t) => {
      const i = await one<InviteRow>(t, 'DELETE FROM invites WHERE id = ? AND expires_at > ? RETURNING *', [id, now])
      if (!i) return false
      await t.run('INSERT INTO org_members (org_id, account_id, role, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (org_id, account_id) DO NOTHING', [
        i.org_id,
        accountId,
        i.role,
        now,
      ])
      return true
    })
  }
  createTeam(tm: { orgId: string; spaceId: string; sealedKey: string; meta: string; accountId: string; now: number }): Promise<'created' | 'exists'> {
    return this.createSpace({ id: tm.spaceId, kind: 'team', accountId: tm.accountId, sealedKey: tm.sealedKey, now: tm.now, meta: tm.meta, orgId: tm.orgId })
  }
  listTeams(orgId: string): Promise<TeamRow[]> {
    return this.sql.all<TeamRow>(
      `SELECT s.id, s.meta, (SELECT COUNT(*) FROM space_members m WHERE m.space_id = s.id) AS member_count
       FROM spaces s WHERE s.org_id = ? AND s.kind = 'team' ORDER BY s.created_at, s.id`,
      [orgId],
    )
  }
  deleteTeam(orgId: string, spaceId: string): Promise<'ok' | 'not_found' | 'not_empty'> {
    return this.sql.tx(async (t) => {
      const s = await one<{ id: string }>(t, "SELECT id FROM spaces WHERE id = ? AND org_id = ? AND kind = 'team'", [spaceId, orgId])
      if (!s) return 'not_found'
      const n = await one<{ n: number }>(t, 'SELECT COUNT(*) AS n FROM objects WHERE space_id = ?', [spaceId])
      if (Number(n?.n ?? 0) > 0) return 'not_empty'
      await t.run('DELETE FROM spaces WHERE id = ?', [spaceId])
      return 'ok'
    })
  }
  setRecovery(orgId: string, identity: { id: string; boxPublic: string; signPublic: string }, endorsement: string, now: number): Promise<{ accountId: string; removedFrom: string[] }> {
    const accountId = `org-recovery:${orgId}`
    return this.sql.tx(async (t) => {
      const a = await one<AccountRow>(t, 'SELECT * FROM accounts WHERE id = ?', [accountId])
      let removedFrom: string[] = []
      if (!a) {
        // Pseudo-Konto: die „E-Mail“ ist keine Adresse (kein @) – anmelden lässt sich damit niemand
        await t.run('INSERT INTO accounts (id, email, identity_id, box_public, sign_public, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
          accountId,
          accountId,
          identity.id,
          identity.boxPublic,
          identity.signPublic,
          now,
        ])
      } else if (a.identity_id !== identity.id || a.box_public !== identity.boxPublic || a.sign_public !== identity.signPublic) {
        // ersetzte Notfall-Identität: aus allen Bereichen nehmen, die Schlüssel müssen dort gewechselt werden
        const spaces = await t.all<{ space_id: string }>('SELECT space_id FROM space_members WHERE account_id = ? ORDER BY space_id', [accountId])
        for (const s of spaces) await dropMember(t, s.space_id, accountId)
        removedFrom = spaces.map((s) => s.space_id)
        await t.run('UPDATE accounts SET identity_id = ?, box_public = ?, sign_public = ? WHERE id = ?', [identity.id, identity.boxPublic, identity.signPublic, accountId])
      }
      await t.run('UPDATE orgs SET recovery_account = ?, recovery_endorsement = ? WHERE id = ?', [accountId, endorsement, orgId])
      return { accountId, removedFrom }
    })
  }
}

/** Bereichs-ID der neuen Organisation ist schon vergeben (Transaktion zurückrollen) */
class SpaceTaken extends Error {}

async function orgOwnerCount(t: Sql, orgId: string): Promise<number> {
  return Number((await one<{ n: number }>(t, "SELECT COUNT(*) AS n FROM org_members WHERE org_id = ? AND role = 'owner'", [orgId]))?.n ?? 0)
}

const PAIRING_COLS: Record<PairingField, string> = { challenge: 'challenge', reveal: 'reveal', answer: 'answer' }
const PAIRING_BEFORE: Record<PairingField, PairingField | null> = { challenge: null, reveal: 'challenge', answer: 'reveal' }

async function usage(sql: Sql, accountId: string): Promise<number> {
  const u = await usageParts(sql, accountId)
  return u.logBytes + u.fileBytes
}

async function usageParts(sql: Sql, accountId: string): Promise<{ logBytes: number; fileBytes: number }> {
  const r = await one<{ used: number | string | null }>(
    sql,
    `SELECT COALESCE(SUM(l.size), 0) AS used FROM log l
     JOIN objects o ON o.id = l.object_id
     JOIN space_members m ON m.space_id = o.space_id AND m.role = 'owner'
     WHERE m.account_id = ?`,
    [accountId],
  )
  // Blobs zählen mit ihrer angekündigten Größe, auch solange sie noch hochgeladen werden (Platz ist reserviert)
  const b = await one<{ used: number | string | null }>(
    sql,
    `SELECT COALESCE(SUM(b.size), 0) AS used FROM blobs b
     JOIN objects o ON o.id = b.object_id
     JOIN space_members m ON m.space_id = o.space_id AND m.role = 'owner'
     WHERE m.account_id = ?`,
    [accountId],
  )
  return { logBytes: Number(r?.used ?? 0), fileBytes: Number(b?.used ?? 0) }
}

/** Speicher öffnen und Migrationen einspielen */
export async function openStore(opts: { databaseUrl: string | null; sqlitePath: string }): Promise<Store> {
  const sql = opts.databaseUrl ? openPostgres(opts.databaseUrl) : openSqlite(opts.sqlitePath)
  await migrate(sql)
  return new SqlStore(sql)
}
