// Migrationen: nur anhängen, nie bestehende Einträge ändern. Beide Listen bilden dasselbe Schema ab.
// Zeitpunkte sind Millisekunden seit 1970 (Ganzzahl), damit beide Datenbanken gleich rechnen.
import type { Sql } from './sql'

const sqlite: string[] = [
  `CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, identity_id TEXT, box_public TEXT, sign_public TEXT, created_at INTEGER NOT NULL);
   CREATE TABLE auth_pending (id TEXT PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX auth_pending_expires ON auth_pending(expires_at);
   CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, device_id TEXT, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL);
   CREATE INDEX sessions_account ON sessions(account_id);
   CREATE INDEX sessions_device ON sessions(device_id);
   CREATE TABLE devices (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, name TEXT NOT NULL, certificate TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER, revoked_at INTEGER);
   CREATE INDEX devices_account ON devices(account_id);
   CREATE TABLE spaces (id TEXT PRIMARY KEY, kind TEXT NOT NULL, created_at INTEGER NOT NULL, key_version INTEGER NOT NULL DEFAULT 1);
   CREATE TABLE space_members (space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, role TEXT NOT NULL, sealed_key TEXT NOT NULL, key_version INTEGER NOT NULL, PRIMARY KEY (space_id, account_id));
   CREATE INDEX space_members_account ON space_members(account_id);
   CREATE TABLE objects (id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, kind TEXT NOT NULL, wrapped_key TEXT NOT NULL, meta TEXT NOT NULL, created_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX objects_space ON objects(space_id);
   CREATE TABLE log (seq INTEGER PRIMARY KEY AUTOINCREMENT, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, entry_id TEXT NOT NULL, body TEXT NOT NULL, device_id TEXT, size INTEGER NOT NULL, at INTEGER NOT NULL, UNIQUE (object_id, entry_id));
   CREATE INDEX log_object_seq ON log(object_id, seq);
   CREATE TABLE pairing (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, answer TEXT, picked_up INTEGER);
   CREATE INDEX pairing_expires ON pairing(expires_at);`,
  // 2: Sitzungen mit Ablauf und ausstellendem Gerät; Kopplung an ein Konto gebunden, mit Commit/Reveal-Nonces
  `ALTER TABLE sessions ADD COLUMN issued_by_device TEXT;
   ALTER TABLE sessions ADD COLUMN expires_at INTEGER;
   UPDATE sessions SET expires_at = CASE WHEN device_id IS NULL THEN created_at + 900000 ELSE last_seen_at + 15552000000 END;
   CREATE INDEX sessions_issued_by ON sessions(issued_by_device);
   CREATE INDEX sessions_expires ON sessions(expires_at);
   DELETE FROM pairing;
   ALTER TABLE pairing ADD COLUMN account_id TEXT;
   ALTER TABLE pairing ADD COLUMN challenge TEXT;
   ALTER TABLE pairing ADD COLUMN reveal TEXT;`,
]

const postgres: string[] = [
  `CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, identity_id TEXT, box_public TEXT, sign_public TEXT, created_at BIGINT NOT NULL);
   CREATE TABLE auth_pending (id TEXT PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at BIGINT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX auth_pending_expires ON auth_pending(expires_at);
   CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, device_id TEXT, created_at BIGINT NOT NULL, last_seen_at BIGINT NOT NULL);
   CREATE INDEX sessions_account ON sessions(account_id);
   CREATE INDEX sessions_device ON sessions(device_id);
   CREATE TABLE devices (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, name TEXT NOT NULL, certificate TEXT NOT NULL, created_at BIGINT NOT NULL, last_seen_at BIGINT, revoked_at BIGINT);
   CREATE INDEX devices_account ON devices(account_id);
   CREATE TABLE spaces (id TEXT PRIMARY KEY, kind TEXT NOT NULL, created_at BIGINT NOT NULL, key_version INTEGER NOT NULL DEFAULT 1);
   CREATE TABLE space_members (space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, role TEXT NOT NULL, sealed_key TEXT NOT NULL, key_version INTEGER NOT NULL, PRIMARY KEY (space_id, account_id));
   CREATE INDEX space_members_account ON space_members(account_id);
   CREATE TABLE objects (id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, kind TEXT NOT NULL, wrapped_key TEXT NOT NULL, meta TEXT NOT NULL, created_at BIGINT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX objects_space ON objects(space_id);
   CREATE TABLE log (seq BIGSERIAL PRIMARY KEY, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, entry_id TEXT NOT NULL, body TEXT NOT NULL, device_id TEXT, size INTEGER NOT NULL, at BIGINT NOT NULL, UNIQUE (object_id, entry_id));
   CREATE INDEX log_object_seq ON log(object_id, seq);
   CREATE TABLE pairing (id TEXT PRIMARY KEY, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, answer TEXT, picked_up BIGINT);
   CREATE INDEX pairing_expires ON pairing(expires_at);`,
  // 2: Sitzungen mit Ablauf und ausstellendem Gerät; Kopplung an ein Konto gebunden, mit Commit/Reveal-Nonces
  `ALTER TABLE sessions ADD COLUMN issued_by_device TEXT;
   ALTER TABLE sessions ADD COLUMN expires_at BIGINT;
   UPDATE sessions SET expires_at = CASE WHEN device_id IS NULL THEN created_at + 900000 ELSE last_seen_at + 15552000000 END;
   CREATE INDEX sessions_issued_by ON sessions(issued_by_device);
   CREATE INDEX sessions_expires ON sessions(expires_at);
   DELETE FROM pairing;
   ALTER TABLE pairing ADD COLUMN account_id TEXT;
   ALTER TABLE pairing ADD COLUMN challenge TEXT;
   ALTER TABLE pairing ADD COLUMN reveal TEXT;`,
]

/** Ausstehende Migrationen einspielen; jede in eigener Transaktion */
export async function migrate(sql: Sql): Promise<number> {
  const list = sql.dialect === 'sqlite' ? sqlite : postgres
  await sql.run('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL)')
  const done = new Set((await sql.all<{ version: number }>('SELECT version FROM schema_migrations')).map((r) => Number(r.version)))
  let applied = 0
  for (let i = 0; i < list.length; i++) {
    const version = i + 1
    if (done.has(version)) continue
    await sql.tx(async (t) => {
      await t.exec(list[i])
      await t.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [version, Date.now()])
    })
    applied++
  }
  return applied
}
