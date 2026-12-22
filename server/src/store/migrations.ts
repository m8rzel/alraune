// Migrations: only append, never change existing entries. Both lists describe the same schema.
// Timestamps are milliseconds since 1970 (integer) so that both databases compute the same way.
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
  // 2: sessions with expiry and issuing device; pairing bound to an account, with commit/reveal nonces
  `ALTER TABLE sessions ADD COLUMN issued_by_device TEXT;
   ALTER TABLE sessions ADD COLUMN expires_at INTEGER;
   UPDATE sessions SET expires_at = CASE WHEN device_id IS NULL THEN created_at + 900000 ELSE last_seen_at + 15552000000 END;
   CREATE INDEX sessions_issued_by ON sessions(issued_by_device);
   CREATE INDEX sessions_expires ON sessions(expires_at);
   DELETE FROM pairing;
   ALTER TABLE pairing ADD COLUMN account_id TEXT;
   ALTER TABLE pairing ADD COLUMN challenge TEXT;
   ALTER TABLE pairing ADD COLUMN reveal TEXT;`,
  // 3: sharing and links – grants per member, sealed name, key rotation, content key per version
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
  // 4: organizations – members, invitations, teams (spaces kind 'team' with org_id), emergency account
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
  // 2: sessions with expiry and issuing device; pairing bound to an account, with commit/reveal nonces
  `ALTER TABLE sessions ADD COLUMN issued_by_device TEXT;
   ALTER TABLE sessions ADD COLUMN expires_at BIGINT;
   UPDATE sessions SET expires_at = CASE WHEN device_id IS NULL THEN created_at + 900000 ELSE last_seen_at + 15552000000 END;
   CREATE INDEX sessions_issued_by ON sessions(issued_by_device);
   CREATE INDEX sessions_expires ON sessions(expires_at);
   DELETE FROM pairing;
   ALTER TABLE pairing ADD COLUMN account_id TEXT;
   ALTER TABLE pairing ADD COLUMN challenge TEXT;
   ALTER TABLE pairing ADD COLUMN reveal TEXT;`,
  // 3: sharing and links – grants per member, sealed name, key rotation, content key per version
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
  // 4: organizations – members, invitations, teams (spaces kind 'team' with org_id), emergency account
  `CREATE TABLE orgs (id TEXT PRIMARY KEY, meta TEXT NOT NULL, space_id TEXT NOT NULL, policies TEXT NOT NULL, recovery_account TEXT, created_at BIGINT NOT NULL);
   CREATE TABLE org_members (org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, role TEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (org_id, account_id));
   CREATE INDEX org_members_account ON org_members(account_id);
   CREATE TABLE invites (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE, email TEXT NOT NULL, role TEXT NOT NULL, invited_by TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL);
   CREATE INDEX invites_email ON invites(email);
   CREATE INDEX invites_org ON invites(org_id);
   ALTER TABLE spaces ADD COLUMN org_id TEXT;
   CREATE INDEX spaces_org ON spaces(org_id);`,
]

// 5: subscriptions and webhook events of the hosted service (phase 3). Fixed at number 5 – 3 and 4 belong to
// phases 2/4; migrate() skips gaps without recording them as done.
sqlite[4] = `CREATE TABLE subscriptions (account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, tier TEXT NOT NULL, status TEXT NOT NULL, provider TEXT NOT NULL, provider_ref TEXT, renews_at INTEGER, updated_at INTEGER NOT NULL);
   CREATE TABLE billing_events (provider TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, account_id TEXT, received_at INTEGER NOT NULL, PRIMARY KEY (provider, id));`
postgres[4] = `CREATE TABLE subscriptions (account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE, tier TEXT NOT NULL, status TEXT NOT NULL, provider TEXT NOT NULL, provider_ref TEXT, renews_at BIGINT, updated_at BIGINT NOT NULL);
   CREATE TABLE billing_events (provider TEXT NOT NULL, id TEXT NOT NULL, type TEXT NOT NULL, account_id TEXT, received_at BIGINT NOT NULL, PRIMARY KEY (provider, id));`

// 6: time of the last applied provider event per subscription – older webhooks are discarded (S-4)
sqlite[5] = `ALTER TABLE subscriptions ADD COLUMN event_at INTEGER;`
postgres[5] = `ALTER TABLE subscriptions ADD COLUMN event_at BIGINT;`

// 7: pending company account sign-ins (OIDC) in the database instead of in memory – survive a restart,
// apply to all instances behind a load balancer. Only hashes of the secrets; nonce/verifier until the return.
const oidcFlows = (int: string): string => `CREATE TABLE oidc_flows (id TEXT PRIMARY KEY, poll_hash TEXT NOT NULL UNIQUE, user_code_hash TEXT NOT NULL,
     created_at ${int} NOT NULL, expires_at ${int} NOT NULL, binding_hash TEXT, state_hash TEXT UNIQUE, nonce TEXT, verifier TEXT,
     account_email TEXT, confirm_hash TEXT, confirmed INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, error TEXT);
   CREATE INDEX oidc_flows_expires ON oidc_flows(expires_at);`
sqlite[6] = oidcFlows('INTEGER')
postgres[6] = oidcFlows('BIGINT')
// 8: owner's signature over an organization's emergency identity (JSON RecoveryEndorsement)
sqlite[7] = `ALTER TABLE orgs ADD COLUMN recovery_endorsement TEXT;`
postgres[7] = `ALTER TABLE orgs ADD COLUMN recovery_endorsement TEXT;`
// 9: large files (encrypted attachments) in parts – content in blob storage (folder or S3), only management here.
// A blob belongs to an object (project) and follows it when moved; size = announced ciphertext size.
sqlite[8] = `CREATE TABLE blobs (id TEXT PRIMARY KEY, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, account_id TEXT NOT NULL, size INTEGER NOT NULL, parts INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, completed_at INTEGER);
   CREATE INDEX blobs_object ON blobs(object_id);
   CREATE INDEX blobs_incomplete ON blobs(complete, created_at);
   CREATE TABLE blob_parts (blob_id TEXT NOT NULL REFERENCES blobs(id) ON DELETE CASCADE, idx INTEGER NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (blob_id, idx));`
postgres[8] = `CREATE TABLE blobs (id TEXT PRIMARY KEY, object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, account_id TEXT NOT NULL, size BIGINT NOT NULL, parts INTEGER NOT NULL, complete INTEGER NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, completed_at BIGINT);
   CREATE INDEX blobs_object ON blobs(object_id);
   CREATE INDEX blobs_incomplete ON blobs(complete, created_at);
   CREATE TABLE blob_parts (blob_id TEXT NOT NULL REFERENCES blobs(id) ON DELETE CASCADE, idx INTEGER NOT NULL, size BIGINT NOT NULL, PRIMARY KEY (blob_id, idx));`

// 10: permissions per artifact (doc/design/whiteboard) in an object's log – tag from the Yjs identifier, account or '*'
// (all with write access except owner/admin), role 'viewer' | 'commenter'. Only restrictions, never more permissions.
const objectRights = `CREATE TABLE object_rights (object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE, tag TEXT NOT NULL, account_id TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (object_id, tag, account_id));
   CREATE INDEX object_rights_account ON object_rights(account_id);`
sqlite[9] = objectRights
postgres[9] = objectRights
// 11: billing expansion – period, seats, cancellation at period end, grace period after a failed payment,
// customer at the provider; invoices (mirrored from webhooks, exactly once per provider and ID)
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
// 12: account pages on the web (hosted service): browser sessions (cookie), single-use sign-in links (email and hand-off
// from the app), WebAuthn challenges and passkeys. All secrets only as hashes; passkeys store only the
// public key (SPKI, base64url).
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
// 13: delete account with a grace period – scheduled at (delete_requested_at), permanently deleted from (delete_after).
// As long as delete_after is set, the account is locked for the app; the cleanup run deletes after expiry.
const accountDeletion = (int: string): string => `ALTER TABLE accounts ADD COLUMN delete_requested_at ${int};
   ALTER TABLE accounts ADD COLUMN delete_after ${int};
   CREATE INDEX accounts_delete_after ON accounts(delete_after);`
sqlite[12] = accountDeletion('INTEGER')
postgres[12] = accountDeletion('BIGINT')

/** Apply pending migrations; each in its own transaction. upTo limits the version (only for tests of old states) */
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
