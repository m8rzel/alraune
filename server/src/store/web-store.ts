// Account pages on the web (migration 12): browser sessions, single-use sign-in links, WebAuthn and passkeys, plus
// account deletion (with grace period, migration 13) and the metadata for the export. Portable SQL as in sql-store.ts, for SQLite and Postgres.
import { one, type Sql } from './sql'

export type WebAuthMethod = 'magic' | 'handoff' | 'passkey'
export type WebTokenKind = 'magic' | 'handoff'
export type ChallengeKind = 'register' | 'login'

export interface WebSessionRow {
  token_hash: string
  account_id: string
  method: WebAuthMethod
  created_at: number
  last_seen_at: number
  expires_at: number
  email: string
  /** Account scheduled for deletion until; null = not scheduled */
  delete_after: number | null
}
export interface WebTokenRow { token_hash: string; kind: WebTokenKind; email: string | null; account_id: string | null; created_at: number; expires_at: number }
export interface ChallengeRow { id: string; challenge: string; kind: ChallengeKind; account_id: string | null; created_at: number; expires_at: number }
export interface PasskeyRow {
  id: string
  account_id: string
  /** public key as SPKI (DER, base64url) */
  public_key: string
  /** COSE algorithm (-7 ES256, -8 EdDSA, -257 RS256) */
  alg: number
  sign_count: number
  name: string
  transports: string | null
  created_at: number
  last_used_at: number | null
}

/** What stands in the way of a deletion: organizations and spaces with other members (hand-over needed), running subscription */
export interface DeletionBlocker {
  kind: 'org' | 'space' | 'subscription'
  id: string
  /** other members (for org/space) */
  others: number
}
export interface DeletionPlan {
  blockers: DeletionBlocker[]
  /** Spaces that are deleted along with it (only this account is a member) */
  deleteSpaces: number
  /** Spaces the account only leaves (others keep them) */
  leaveSpaces: number
  deleteOrgs: number
  leaveOrgs: number
  devices: number
  passkeys: number
}
export interface DeletionResult {
  /** Address of the deleted account (for the confirmation mail) */
  email: string
  /** Parts of the blobs (blob_id, idx) that are deleted from blob storage afterwards */
  blobParts: { blob_id: string; idx: number }[]
  /** App sessions (for closing open live connections) */
  sessionHashes: string[]
}

/** Result of scheduleDeletion: scheduled, obstacles, already scheduled or no account */
export type ScheduleResult = { email: string; deleteAfter: number } | { blockers: DeletionBlocker[] } | 'already' | null

const ACTIVE_SUB = "status IN ('active', 'trialing', 'past_due') AND tier <> 'free'"
const n = (v: unknown): number => Number(v ?? 0)
const marks = (k: number): string => Array.from({ length: k }, () => '?').join(', ')

export class WebStore {
  constructor(private readonly sql: Sql) {}

  // ---------- Sessions ----------
  async createSession(s: Omit<WebSessionRow, 'email' | 'delete_after'>): Promise<void> {
    await this.sql.run('INSERT INTO web_sessions (token_hash, account_id, method, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [
      s.token_hash,
      s.account_id,
      s.method,
      s.created_at,
      s.last_seen_at,
      s.expires_at,
    ])
  }
  getSession(tokenHash: string, now: number): Promise<WebSessionRow | null> {
    return one<WebSessionRow>(
      this.sql,
      `SELECT w.token_hash, w.account_id, w.method, w.created_at, w.last_seen_at, w.expires_at, a.email, a.delete_after
         FROM web_sessions w JOIN accounts a ON a.id = w.account_id WHERE w.token_hash = ? AND w.expires_at > ?`,
      [tokenHash, now],
    )
  }
  async touchSession(tokenHash: string, now: number): Promise<void> {
    await this.sql.run('UPDATE web_sessions SET last_seen_at = ? WHERE token_hash = ?', [now, tokenHash])
  }
  async deleteSession(tokenHash: string): Promise<void> {
    await this.sql.run('DELETE FROM web_sessions WHERE token_hash = ?', [tokenHash])
  }

  // ---------- One-time links ----------
  async createToken(t: WebTokenRow): Promise<void> {
    await this.sql.run('INSERT INTO web_tokens (token_hash, kind, email, account_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [
      t.token_hash,
      t.kind,
      t.email,
      t.account_id,
      t.created_at,
      t.expires_at,
    ])
  }
  /** redeem: exactly once (whoever deletes the row gets it), only unexpired */
  takeToken(tokenHash: string, now: number): Promise<WebTokenRow | null> {
    return this.sql.tx(async (t) => {
      const row = await one<WebTokenRow>(t, 'SELECT * FROM web_tokens WHERE token_hash = ?', [tokenHash])
      if (!row) return null
      if ((await t.run('DELETE FROM web_tokens WHERE token_hash = ?', [tokenHash])) !== 1) return null
      return n(row.expires_at) > now ? row : null
    })
  }

  // ---------- WebAuthn ----------
  async createChallenge(c: ChallengeRow): Promise<void> {
    await this.sql.run('INSERT INTO webauthn_challenges (id, challenge, kind, account_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [
      c.id,
      c.challenge,
      c.kind,
      c.account_id,
      c.created_at,
      c.expires_at,
    ])
  }
  takeChallenge(id: string, kind: ChallengeKind, now: number): Promise<ChallengeRow | null> {
    return this.sql.tx(async (t) => {
      const row = await one<ChallengeRow>(t, 'SELECT * FROM webauthn_challenges WHERE id = ?', [id])
      if (!row) return null
      if ((await t.run('DELETE FROM webauthn_challenges WHERE id = ?', [id])) !== 1) return null
      return row.kind === kind && n(row.expires_at) > now ? row : null
    })
  }
  async countChallenges(now: number): Promise<number> {
    return n((await one<{ c: number }>(this.sql, 'SELECT COUNT(*) AS c FROM webauthn_challenges WHERE expires_at > ?', [now]))?.c)
  }
  /** 'conflict': credential ID already taken */
  async insertPasskey(p: PasskeyRow): Promise<'created' | 'conflict'> {
    const r = await this.sql.run(
      `INSERT INTO passkeys (id, account_id, public_key, alg, sign_count, name, transports, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO NOTHING`,
      [p.id, p.account_id, p.public_key, p.alg, p.sign_count, p.name, p.transports, p.created_at, p.last_used_at],
    )
    return r === 1 ? 'created' : 'conflict'
  }
  getPasskey(id: string): Promise<PasskeyRow | null> {
    return one<PasskeyRow>(this.sql, 'SELECT * FROM passkeys WHERE id = ?', [id])
  }
  listPasskeys(accountId: string): Promise<PasskeyRow[]> {
    return this.sql.all<PasskeyRow>('SELECT * FROM passkeys WHERE account_id = ? ORDER BY created_at', [accountId])
  }
  /** only move the counter forward (simultaneous sign-ins with the same counter: only one wins) */
  async usePasskey(id: string, signCount: number, now: number): Promise<boolean> {
    const r = await this.sql.run('UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ? AND (sign_count < ? OR (sign_count = 0 AND ? = 0))', [
      signCount,
      now,
      id,
      signCount,
      signCount,
    ])
    return r === 1
  }
  async deletePasskey(id: string, accountId: string): Promise<boolean> {
    return (await this.sql.run('DELETE FROM passkeys WHERE id = ? AND account_id = ?', [id, accountId])) === 1
  }

  async cleanup(now: number): Promise<void> {
    await this.sql.run('DELETE FROM web_sessions WHERE expires_at <= ?', [now])
    await this.sql.run('DELETE FROM web_tokens WHERE expires_at <= ?', [now])
    await this.sql.run('DELETE FROM webauthn_challenges WHERE expires_at <= ?', [now])
  }

  // ---------- Delete account ----------
  private async blockers(t: Sql, accountId: string): Promise<DeletionBlocker[]> {
    const out: DeletionBlocker[] = []
    // Organizations: sole owner, but other members → hand over the owner role first
    const orgs = await t.all<{ org_id: string; owners: number; members: number }>(
      `SELECT m.org_id,
              (SELECT COUNT(*) FROM org_members o WHERE o.org_id = m.org_id AND o.role = 'owner') AS owners,
              (SELECT COUNT(*) FROM org_members o WHERE o.org_id = m.org_id) AS members
         FROM org_members m WHERE m.account_id = ? AND m.role = 'owner' ORDER BY m.org_id`,
      [accountId],
    )
    for (const o of orgs) if (n(o.owners) === 1 && n(o.members) > 1) out.push({ kind: 'org', id: o.org_id, others: n(o.members) - 1 })
    // shared spaces without organization: sole owner, but other members
    const spaces = await t.all<{ space_id: string; owners: number; members: number }>(
      `SELECT m.space_id,
              (SELECT COUNT(*) FROM space_members o WHERE o.space_id = m.space_id AND o.role = 'owner') AS owners,
              (SELECT COUNT(*) FROM space_members o WHERE o.space_id = m.space_id) AS members
         FROM space_members m JOIN spaces s ON s.id = m.space_id
        WHERE m.account_id = ? AND m.role = 'owner' AND s.org_id IS NULL ORDER BY m.space_id`,
      [accountId],
    )
    for (const s of spaces) if (n(s.owners) === 1 && n(s.members) > 1) out.push({ kind: 'space', id: s.space_id, others: n(s.members) - 1 })
    // canceled at period end: nothing more is charged – deletion does not have to wait until the end of the period
    if (await one(t, `SELECT account_id FROM subscriptions WHERE account_id = ? AND ${ACTIVE_SUB} AND cancel_at_period_end = 0`, [accountId])) out.push({ kind: 'subscription', id: 'subscription', others: 0 })
    return out
  }

  /** Organizations in which only this account remains (deleted together with their spaces) */
  private async soleOrgs(t: Sql, accountId: string): Promise<string[]> {
    return (
      await t.all<{ org_id: string }>(
        'SELECT m.org_id FROM org_members m WHERE m.account_id = ? AND (SELECT COUNT(*) FROM org_members o WHERE o.org_id = m.org_id) = 1',
        [accountId],
      )
    ).map((r) => r.org_id)
  }

  /** Spaces that disappear with the account: only this account is a member (without org or in an org deleted along with it) */
  private async soleSpaces(t: Sql, accountId: string, orgs: string[]): Promise<string[]> {
    const rows = await t.all<{ space_id: string; org_id: string | null }>(
      `SELECT m.space_id, s.org_id FROM space_members m JOIN spaces s ON s.id = m.space_id
        WHERE m.account_id = ? AND (SELECT COUNT(*) FROM space_members o WHERE o.space_id = m.space_id) = 1`,
      [accountId],
    )
    const ids = new Set(rows.filter((r) => r.org_id === null || orgs.includes(r.org_id)).map((r) => r.space_id))
    if (orgs.length) for (const r of await t.all<{ id: string }>(`SELECT id FROM spaces WHERE org_id IN (${marks(orgs.length)})`, orgs)) ids.add(r.id)
    return [...ids].sort()
  }

  async deletionPlan(accountId: string): Promise<DeletionPlan> {
    const t = this.sql
    const orgs = await this.soleOrgs(t, accountId)
    const del = await this.soleSpaces(t, accountId, orgs)
    const member = await t.all<{ space_id: string }>('SELECT space_id FROM space_members WHERE account_id = ?', [accountId])
    const orgCount = n((await one<{ c: number }>(t, 'SELECT COUNT(*) AS c FROM org_members WHERE account_id = ?', [accountId]))?.c)
    return {
      blockers: await this.blockers(t, accountId),
      deleteSpaces: del.length,
      leaveSpaces: member.filter((m) => !del.includes(m.space_id)).length,
      deleteOrgs: orgs.length,
      leaveOrgs: orgCount - orgs.length,
      devices: n((await one<{ c: number }>(t, 'SELECT COUNT(*) AS c FROM devices WHERE account_id = ? AND revoked_at IS NULL', [accountId]))?.c),
      passkeys: n((await one<{ c: number }>(t, 'SELECT COUNT(*) AS c FROM passkeys WHERE account_id = ?', [accountId]))?.c),
    }
  }

  /**
   * Schedule deletion (grace period): same obstacles as for immediate deletion. Invitations to organizations
   * that disappear with the account are deleted – otherwise someone could join during the grace period and block the
   * final deletion. Sessions remain (the app is locked via delete_after; after undoing,
   * it continues without a new sign-in).
   */
  scheduleDeletion(accountId: string, now: number, deleteAfter: number): Promise<ScheduleResult> {
    return this.sql.tx(async (t) => {
      const a = await one<{ email: string; delete_after: number | null }>(
        t,
        `SELECT email, delete_after FROM accounts WHERE id = ?${t.dialect === 'postgres' ? ' FOR UPDATE' : ''}`,
        [accountId],
      )
      if (!a) return null
      if (a.delete_after !== null && a.delete_after !== undefined) return 'already'
      const blockers = await this.blockers(t, accountId)
      if (blockers.length) return { blockers }
      const orgs = await this.soleOrgs(t, accountId)
      if (orgs.length) await t.run(`DELETE FROM invites WHERE org_id IN (${marks(orgs.length)})`, orgs)
      if ((await t.run('UPDATE accounts SET delete_requested_at = ?, delete_after = ? WHERE id = ? AND delete_after IS NULL', [now, deleteAfter, accountId])) !== 1)
        return 'already'
      return { email: a.email, deleteAfter }
    })
  }

  /** Undo scheduling; null if nothing was scheduled */
  async cancelDeletion(accountId: string): Promise<{ email: string } | null> {
    const a = await one<{ email: string }>(this.sql, 'SELECT email FROM accounts WHERE id = ? AND delete_after IS NOT NULL', [accountId])
    if (!a) return null
    const n = await this.sql.run('UPDATE accounts SET delete_requested_at = NULL, delete_after = NULL WHERE id = ? AND delete_after IS NOT NULL', [accountId])
    return n === 1 ? a : null
  }

  /** Accounts whose grace period has expired (for the cleanup run) */
  dueDeletions(now: number, limit = 50): Promise<{ id: string }[]> {
    return this.sql.all<{ id: string }>('SELECT id FROM accounts WHERE delete_after IS NOT NULL AND delete_after <= ? ORDER BY delete_after, id LIMIT ?', [now, limit])
  }

  /**
   * Delete account including server data, in one transaction: own spaces (objects, log, keys, blobs, links),
   * organizations without further members, memberships (remaining spaces get rotation_due), devices, sessions,
   * passkeys, pending sign-ins and invitations. Billing events remain without account reference.
   * With dueBy it only deletes if the grace period has expired by then (cleanup run; a simultaneous undo wins).
   */
  deleteAccount(accountId: string, opts: { dueBy?: number } = {}): Promise<DeletionResult | { blockers: DeletionBlocker[] } | null> {
    return this.sql.tx(async (t) => {
      const account = await one<{ email: string; delete_after: number | null }>(
        t,
        `SELECT email, delete_after FROM accounts WHERE id = ?${t.dialect === 'postgres' ? ' FOR UPDATE' : ''}`,
        [accountId],
      )
      if (!account) return null
      if (opts.dueBy !== undefined && (account.delete_after === null || account.delete_after === undefined || n(account.delete_after) > opts.dueBy)) return null
      const blockers = await this.blockers(t, accountId)
      if (blockers.length) return { blockers }
      const orgs = await this.soleOrgs(t, accountId)
      const spaces = await this.soleSpaces(t, accountId, orgs)
      let blobParts: { blob_id: string; idx: number }[] = []
      if (spaces.length) {
        blobParts = await t.all<{ blob_id: string; idx: number }>(
          `SELECT p.blob_id, p.idx FROM blob_parts p JOIN blobs b ON b.id = p.blob_id JOIN objects o ON o.id = b.object_id
            WHERE o.space_id IN (${marks(spaces.length)}) ORDER BY p.blob_id, p.idx`,
          spaces,
        )
        await t.run(`DELETE FROM spaces WHERE id IN (${marks(spaces.length)})`, spaces)
      }
      if (orgs.length) await t.run(`DELETE FROM orgs WHERE id IN (${marks(orgs.length)})`, orgs)
      // remaining spaces: key rotation due because a member leaves
      await t.run(
        `UPDATE spaces SET rotation_due = 1 WHERE id IN (SELECT space_id FROM space_members WHERE account_id = ?)
           AND EXISTS (SELECT 1 FROM space_members o WHERE o.space_id = spaces.id AND o.account_id <> ?)`,
        [accountId, accountId],
      )
      await t.run('UPDATE orgs SET recovery_account = NULL, recovery_endorsement = NULL WHERE recovery_account = ?', [accountId])
      await t.run('DELETE FROM invites WHERE email = ? OR invited_by = ?', [account.email, accountId])
      await t.run('DELETE FROM auth_pending WHERE email = ?', [account.email])
      await t.run('DELETE FROM oidc_flows WHERE account_email = ?', [account.email])
      await t.run('DELETE FROM web_tokens WHERE email = ? OR account_id = ?', [account.email, accountId])
      await t.run('DELETE FROM webauthn_challenges WHERE account_id = ?', [accountId])
      await t.run('DELETE FROM pairing WHERE account_id = ?', [accountId])
      // per-artifact restrictions are not attached to the account via foreign key (account_id can also be '*')
      await t.run('DELETE FROM object_rights WHERE account_id = ?', [accountId])
      await t.run('UPDATE billing_events SET account_id = NULL WHERE account_id = ?', [accountId])
      const sessionHashes = (await t.all<{ token_hash: string }>('SELECT token_hash FROM sessions WHERE account_id = ?', [accountId])).map((r) => r.token_hash)
      // the rest is attached to the account via ON DELETE CASCADE: sessions, devices, memberships, links, org memberships,
      // subscription, passkeys, browser sessions
      await t.run('DELETE FROM accounts WHERE id = ?', [accountId])
      return { email: account.email, blobParts, sessionHashes }
    })
  }

  // ---------- Export ----------
  async exportMeta(accountId: string): Promise<Record<string, unknown>> {
    const q = <T>(sql: string, p: unknown[] = [accountId]): Promise<T[]> => this.sql.all<T>(sql, p)
    const [account] = await q<Record<string, unknown>>('SELECT id, email, identity_id, box_public, sign_public, created_at FROM accounts WHERE id = ?')
    return {
      account,
      devices: await q('SELECT id, name, certificate, created_at, last_seen_at, revoked_at FROM devices WHERE account_id = ? ORDER BY created_at'),
      sessions: await q('SELECT device_id, created_at, last_seen_at, expires_at FROM sessions WHERE account_id = ? ORDER BY created_at'),
      passkeys: await q('SELECT id, name, alg, transports, created_at, last_used_at FROM passkeys WHERE account_id = ? ORDER BY created_at'),
      spaces: await q(
        `SELECT s.id, s.kind, s.org_id, s.created_at, s.key_version, s.meta, m.role, m.sealed_key, m.key_version AS member_key_version, m.grant_json
           FROM space_members m JOIN spaces s ON s.id = m.space_id WHERE m.account_id = ? ORDER BY s.created_at, s.id`,
      ),
      orgs: await q(
        `SELECT g.id, g.meta, g.space_id, g.policies, g.created_at, m.role FROM org_members m JOIN orgs g ON g.id = m.org_id
          WHERE m.account_id = ? ORDER BY g.created_at, g.id`,
      ),
      links: await q('SELECT id, object_id, body, size, created_at, updated_at, expires_at FROM links WHERE account_id = ? ORDER BY created_at'),
      subscription: (await q('SELECT tier, status, provider, renews_at, updated_at FROM subscriptions WHERE account_id = ?'))[0] ?? null,
    }
  }

  /** completed blobs of a space including parts */
  async spaceBlobs(spaceId: string): Promise<{ id: string; object_id: string; size: number; parts: number }[]> {
    return this.sql.all(
      `SELECT b.id, b.object_id, b.size, b.parts FROM blobs b JOIN objects o ON o.id = b.object_id
        WHERE o.space_id = ? AND b.complete = 1 ORDER BY b.created_at, b.id`,
      [spaceId],
    )
  }
}
