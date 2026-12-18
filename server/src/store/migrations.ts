// Migrationen: nur anhängen, nie bestehende Einträge ändern. Beide Listen bilden dasselbe Schema ab.
// Zeitpunkte sind Millisekunden seit 1970 (Ganzzahl), damit beide Datenbanken gleich rechnen.
import type { Sql } from './sql'

const sqlite: (string | undefined)[] = [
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
  // 3: Teilen und Links – Freigaben je Mitglied, verschlossener Name, Schlüsselwechsel, Inhalts-Schlüssel je Version
  `ALTER TABLE spaces ADD COLUMN meta TEXT NOT NULL DEFAULT '';
   ALTER TABLE spaces ADD COLUMN rotation_due INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE space_members ADD COLUMN grant_json TEXT;
   ALTER TABLE log ADD COLUMN key_version INTEGER NOT NULL DEFAULT 1;
   CREATE TABLE object_keys (object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, key_version INTEGER NOT NULL, wrapped_key TEXT NOT NULL, PRIMARY KEY (object_id, key_version));
   INSERT INTO object_keys (object_id, key_version, wrapped_key) SELECT o.id, s.key_version, o.wrapped_key FROM objects o JOIN spaces s ON s.id = o.space_id;
   UPDATE log SET key_version = (SELECT s.key_version FROM objects o JOIN spaces s ON s.id = o.space_id WHERE o.id = log.object_id);
   CREATE TABLE links (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, body TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER);
   CREATE INDEX links_account ON links(account_id);
   CREATE INDEX links_object ON links(object_id);`,
  // 4: Organisationen – Mitglieder, Einladungen, Teams (Bereiche kind 'team' mit org_id), Notfall-Konto
  `CREATE TABLE orgs (id TEXT PRIMARY KEY, meta TEXT NOT NULL, space_id TEXT NOT NULL, policies TEXT NOT NULL, recovery_account TEXT, created_at INTEGER NOT NULL);
   CREATE TABLE org_members (org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, role TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (org_id, account_id));
   CREATE INDEX org_members_account ON org_members(account_id);
   CREATE TABLE invites (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, email TEXT NOT NULL, role TEXT NOT NULL, invited_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
   CREATE INDEX invites_email ON invites(email);
   CREATE INDEX invites_org ON invites(org_id);
   ALTER TABLE spaces ADD COLUMN org_id TEXT;
   CREATE INDEX spaces_org ON spaces(org_id);`,
]

const postgres: (string | undefined)[] = [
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
  // 3: Teilen und Links – Freigaben je Mitglied, verschlossener Name, Schlüsselwechsel, Inhalts-Schlüssel je Version
  `ALTER TABLE spaces ADD COLUMN meta TEXT NOT NULL DEFAULT '';
   ALTER TABLE spaces ADD COLUMN rotation_due INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE space_members ADD COLUMN grant_json TEXT;
   ALTER TABLE log ADD COLUMN key_version INTEGER NOT NULL DEFAULT 1;
   CREATE TABLE object_keys (object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, key_version INTEGER NOT NULL, wrapped_key TEXT NOT NULL, PRIMARY KEY (object_id, key_version));
   INSERT INTO object_keys (object_id, key_version, wrapped_key) SELECT o.id, s.key_version, o.wrapped_key FROM objects o JOIN spaces s ON s.id = o.space_id;
   UPDATE log SET key_version = (SELECT s.key_version FROM objects o JOIN spaces s ON s.id = o.space_id WHERE o.id = log.object_id);
   CREATE TABLE links (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, body TEXT NOT NULL, size INTEGER NOT NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, expires_at BIGINT);
   CREATE INDEX links_account ON links(account_id);
   CREATE INDEX links_object ON links(object_id);`,
  // 4: Organisationen – Mitglieder, Einladungen, Teams (Bereiche kind 'team' mit org_id), Notfall-Konto
  `CREATE TABLE orgs (id TEXT PRIMARY KEY, meta TEXT NOT NULL, space_id TEXT NOT NULL, policies TEXT NOT NULL, recovery_account TEXT, created_at BIGINT NOT NULL);
   CREATE TABLE org_members (org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, role TEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (org_id, account_id));
   CREATE INDEX org_members_account ON org_members(account_id);
   CREATE TABLE invites (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, email TEXT NOT NULL, role TEXT NOT NULL, invited_by TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL);
   CREATE INDEX invites_email ON invites(email);
   CREATE INDEX invites_org ON invites(org_id);
   ALTER TABLE spaces ADD COLUMN org_id TEXT;
   CREATE INDEX spaces_org ON spaces(org_id);`,
]

// 5: Abos und Webhook-Ereignisse des gehosteten Dienstes (Phase 3). Fest auf Nummer 5 gesetzt – 3 und 4 gehören
// den Phasen 2/4; Lücken überspringt migrate(), ohne sie als erledigt zu vermerken.
sqlite[4] = `CREATE TABLE subscriptions (account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, tier TEXT NOT NULL, status TEXT NOT NULL, provider TEXT NOT NULL, provider_ref TEXT, renews_at INTEGER, updated_at INTEGER NOT NULL);
   CREATE TABLE billing_events (provider TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, account_id TEXT, received_at INTEGER NOT NULL, PRIMARY KEY (provider, id));`
postgres[4] = `CREATE TABLE subscriptions (account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, tier TEXT NOT NULL, status TEXT NOT NULL, provider TEXT NOT NULL, provider_ref TEXT, renews_at BIGINT, updated_at BIGINT NOT NULL);
   CREATE TABLE billing_events (provider TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, account_id TEXT, received_at BIGINT NOT NULL, PRIMARY KEY (provider, id));`

// 6: Zeitpunkt des zuletzt angewandten Anbieter-Ereignisses je Abo – ältere Webhooks werden verworfen (S-4)
sqlite[5] = `ALTER TABLE subscriptions ADD COLUMN event_at INTEGER;`
postgres[5] = `ALTER TABLE subscriptions ADD COLUMN event_at BIGINT;`

// 7: laufende Firmenkonto-Anmeldungen (OIDC) in der Datenbank statt im Speicher – überstehen einen Neustart,
// gelten für alle Instanzen hinter einem Lastverteiler. Nur Hashes der Geheimnisse; nonce/verifier bis zum Rücksprung.
const oidcFlows = (int: string): string => `CREATE TABLE oidc_flows (id TEXT PRIMARY KEY, poll_hash TEXT NOT NULL UNIQUE, user_code_hash TEXT NOT NULL,
     created_at ${int} NOT NULL, expires_at ${int} NOT NULL, binding_hash TEXT, state_hash TEXT UNIQUE, nonce TEXT, verifier TEXT,
     account_email TEXT, confirm_hash TEXT, confirmed INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, error TEXT);
   CREATE INDEX oidc_flows_expires ON oidc_flows(expires_at);`
sqlite[6] = oidcFlows('INTEGER')
postgres[6] = oidcFlows('BIGINT')
// 8: Signatur des Besitzers über die Notfall-Identität einer Organisation (JSON RecoveryEndorsement)
sqlite[7] = `ALTER TABLE orgs ADD COLUMN recovery_endorsement TEXT;`
postgres[7] = `ALTER TABLE orgs ADD COLUMN recovery_endorsement TEXT;`
// 9: Große Dateien (verschlüsselte Anhänge) in Teilen – Inhalt im Blob-Speicher (Ordner oder S3), hier nur Verwaltung.
// Ein Blob gehört zu einem Objekt (Projekt) und folgt ihm beim Verschieben; size = angekündigte Chiffrat-Größe.
sqlite[8] = `CREATE TABLE blobs (id TEXT PRIMARY KEY, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, account_id TEXT NOT NULL, size INTEGER NOT NULL, parts INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, completed_at INTEGER);
   CREATE INDEX blobs_object ON blobs(object_id);
   CREATE INDEX blobs_incomplete ON blobs(complete, created_at);
   CREATE TABLE blob_parts (blob_id TEXT NOT NULL REFERENCES blobs(id) ON DELETE CASCADE, idx INTEGER NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (blob_id, idx));`
postgres[8] = `CREATE TABLE blobs (id TEXT PRIMARY KEY, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, account_id TEXT NOT NULL, size BIGINT NOT NULL, parts INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, completed_at BIGINT);
   CREATE INDEX blobs_object ON blobs(object_id);
   CREATE INDEX blobs_incomplete ON blobs(complete, created_at);
   CREATE TABLE blob_parts (blob_id TEXT NOT NULL REFERENCES blobs(id) ON DELETE CASCADE, idx INTEGER NOT NULL, size BIGINT NOT NULL, PRIMARY KEY (blob_id, idx));`

// 10: Rechte je Artefakt (Doc/Design/Whiteboard) im Log eines Objekts – Marke (tag) aus der Yjs-Kennung, Konto oder '*'
// (alle Schreibberechtigten außer owner/admin), Rolle 'viewer' | 'commenter'. Nur Einschränkungen, nie mehr Rechte.
const objectRights = `CREATE TABLE object_rights (object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, tag TEXT NOT NULL, account_id TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (object_id, tag, account_id));
   CREATE INDEX object_rights_account ON object_rights(account_id);`
sqlite[9] = objectRights
postgres[9] = objectRights
// 11: Bezahlen-Ausbau – Zeitraum, Plätze, Kündigung zum Periodenende, Schonfrist nach fehlgeschlagener Zahlung,
// Kunde beim Anbieter; Rechnungen (aus Webhooks gespiegelt, je Anbieter und ID genau einmal)
const billingV2 = (int: string): string => `ALTER TABLE subscriptions ADD COLUMN billing_interval TEXT;
   ALTER TABLE subscriptions ADD COLUMN seats INTEGER;
   ALTER TABLE subscriptions ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE subscriptions ADD COLUMN grace_until ${int};
   ALTER TABLE subscriptions ADD COLUMN provider_customer TEXT;
   CREATE INDEX subscriptions_provider_ref ON subscriptions(provider, provider_ref);
   CREATE TABLE invoices (provider TEXT NOT NULL, id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     number TEXT, status TEXT NOT NULL, amount_cents ${int} NOT NULL, tax_cents ${int}, currency TEXT NOT NULL,
     period_start ${int}, period_end ${int}, url TEXT, created_at ${int} NOT NULL, PRIMARY KEY (provider, id));
   CREATE INDEX invoices_account ON invoices(account_id, created_at);`
sqlite[10] = billingV2('INTEGER')
postgres[10] = billingV2('BIGINT')
// 12: Konto-Seiten im Web (gehosteter Dienst): Browser-Sitzungen (Cookie), einmalige Anmeldelinks (E-Mail und Übergabe
// aus der App), WebAuthn-Herausforderungen und Passkeys. Alle Geheimnisse nur als Hash; Passkeys speichern nur den
// öffentlichen Schlüssel (SPKI, base64url).
const webAccount = (int: string): string => `CREATE TABLE web_sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     method TEXT NOT NULL, created_at ${int} NOT NULL, last_seen_at ${int} NOT NULL, expires_at ${int} NOT NULL);
   CREATE INDEX web_sessions_account ON web_sessions(account_id);
   CREATE INDEX web_sessions_expires ON web_sessions(expires_at);
   CREATE TABLE web_tokens (token_hash TEXT PRIMARY KEY, kind TEXT NOT NULL, email TEXT, account_id TEXT, created_at ${int} NOT NULL, expires_at ${int} NOT NULL);
   CREATE INDEX web_tokens_expires ON web_tokens(expires_at);
   CREATE TABLE webauthn_challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, kind TEXT NOT NULL, account_id TEXT, created_at ${int} NOT NULL, expires_at ${int} NOT NULL);
   CREATE INDEX webauthn_challenges_expires ON webauthn_challenges(expires_at);
   CREATE TABLE passkeys (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, public_key TEXT NOT NULL,
     alg INTEGER NOT NULL, sign_count ${int} NOT NULL DEFAULT 0, name TEXT NOT NULL, transports TEXT, created_at ${int} NOT NULL, last_used_at ${int});
   CREATE INDEX passkeys_account ON passkeys(account_id);`
sqlite[11] = webAccount('INTEGER')
postgres[11] = webAccount('BIGINT')
// 13: Konto löschen mit Karenzzeit – vorgemerkt am (delete_requested_at), endgültig gelöscht ab (delete_after).
// Solange delete_after gesetzt ist, ist das Konto für die App gesperrt; der Aufräum-Lauf löscht nach Ablauf.
const accountDeletion = (int: string): string => `ALTER TABLE accounts ADD COLUMN delete_requested_at ${int};
   ALTER TABLE accounts ADD COLUMN delete_after ${int};
   CREATE INDEX accounts_delete_after ON accounts(delete_after);`
sqlite[12] = accountDeletion('INTEGER')
postgres[12] = accountDeletion('BIGINT')

/** Ausstehende Migrationen einspielen; jede in eigener Transaktion. upTo begrenzt die Version (nur für Tests alter Stände) */
export async function migrate(sql: Sql, upTo = Infinity): Promise<number> {
  const list = sql.dialect === 'sqlite' ? sqlite : postgres
  await sql.run('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at BIGINT NOT NULL)')
  const done = new Set((await sql.all<{ version: number }>('SELECT version FROM schema_migrations')).map((r) => Number(r.version)))
  let applied = 0
  for (let i = 0; i < list.length; i++) {
    const version = i + 1
    if (version > upTo) break
    if (done.has(version) || list[i] === undefined) continue
    await sql.tx(async (t) => {
      await t.exec(list[i]!)
      await t.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [version, Date.now()])
    })
    applied++
  }
  return applied
}
