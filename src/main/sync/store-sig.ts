// Sign entries in the store of live pages (artifact_store) in shared spaces and verify them on arrival.
// Signed with the identity signing key of whoever changed it last ("by"):
//   "alraune-store-v1\n" + project + "\n" + artifact + "\n" + scope + "\n" + path + "\n" + owner + "\n" + by + "\n" + at
//   + "\n" + (deleted ? "1" : "0") + "\n" + BLAKE2b-256(canonical JSON of data)
// With scope (store/storeadmin), so a signature cannot wander between the documents.
// Honestly: this protects against forgery and against other members overwriting someone else's owner entries; the server
// sees none of this (contents are encrypted) – recipients verify (docs/CRYPTO.md).
import type { Sodium } from '@protocol'
import { b64, unb64, utf8 } from '@protocol'
import type { StoreRecord } from '@shared/api/runtime'
import type { Repo } from '../db/repo'
import { canonical } from './collab-model'

const PREFIX = 'alraune-store-v1\n'

export function storeSigBytes(s: Sodium, projectId: string, artifactId: string, scope: string, path: string, r: StoreRecord): Uint8Array {
  const head = utf8(`${PREFIX}${projectId}\n${artifactId}\n${scope}\n${path}\n${r.owner}\n${r.by ?? ''}\n${r.at}\n${r.deleted ? '1' : '0'}\n`)
  const hash = s.crypto_generichash(32, utf8(canonical(r.data ?? {})), null)
  const out = new Uint8Array(head.length + hash.length)
  out.set(head, 0)
  out.set(hash, head.length)
  return out
}

export function verifyStoreSig(s: Sodium, key: Uint8Array, projectId: string, artifactId: string, scope: string, path: string, r: StoreRecord): boolean {
  if (typeof r.sig !== 'string' || !r.sig) return false
  try {
    return s.crypto_sign_verify_detached(unb64(r.sig), storeSigBytes(s, projectId, artifactId, scope, path, r), key)
  } catch {
    return false
  }
}

/**
 * Sign own, not yet signed entries of a project (before sending). Only changes the value (sig), not
 * updated_at. Returns the number of signed entries.
 */
export function stampStoreRecords(s: Sodium, repo: Repo, projectId: string, account: string, signSecret: Uint8Array): number {
  const rows = repo.db
    .prepare(
      `SELECT s.artifact_id AS artifact_id, s.path AS path, s.scope AS scope, s.value AS value FROM artifact_store s JOIN artifacts a ON a.id = s.artifact_id
       WHERE a.project_id = ? AND s.scope <> 'private'`
    )
    .all(projectId) as { artifact_id: string; path: string; scope: string; value: string }[]
  const up = repo.db.prepare('UPDATE artifact_store SET value = ? WHERE artifact_id = ? AND path = ? AND value = ?')
  let n = 0
  repo.db.transaction(() => {
    for (const r of rows) {
      let rec: StoreRecord
      try {
        rec = JSON.parse(r.value) as StoreRecord
      } catch {
        continue
      }
      // "local": created before signing in – belongs to this person
      if (rec.by === 'local') rec = { ...rec, by: account, ...(rec.owner === 'local' ? { owner: account } : {}) }
      if (rec.by !== account || rec.sig) continue
      const sig = b64(s.crypto_sign_detached(storeSigBytes(s, projectId, r.artifact_id, r.scope, r.path, rec), signSecret))
      up.run(JSON.stringify({ ...rec, sig }), r.artifact_id, r.path, r.value)
      n++
    }
  })()
  return n
}

export type StoreVerdict = 'accept' | 'reject' | 'later'

/** Member of a space, as the engine knows it (signing key and role) */
export interface StoreMember {
  key: Uint8Array | null
  role: string
}

const ADMIN = new Set(['owner', 'admin'])
const WRITERS = new Set(['owner', 'admin', 'editor'])

/**
 * Verify an arriving entry (shared spaces only). rule = write rule of the collection per the current version
 * (null: unknown – then like interact). prev = local state (also tombstone).
 *  - signature of "by" must match; unknown key → retry later (member list incomplete)
 *  - without signature (older app): only new entries in ordinary collections, never overwriting
 *  - only newer than the local state (no replaying of old, validly signed versions)
 *  - by must be allowed to write; admin collections only owner/admin; owner collections: owner stays, only owner or admin
 */
export function checkIncomingStore(
  s: Sodium,
  ctx: { projectId: string; artifactId: string; scope: string; path: string; rule: string | null; me: string | null; complete: boolean; now?: number },
  next: StoreRecord,
  prev: StoreRecord | null,
  memberOf: (account: string) => StoreMember | undefined
): StoreVerdict {
  // only newer – at equal time only the signed version of an unsigned one (signing does not change at)
  if (prev && Date.parse(next.at) <= Date.parse(prev.at) && !(Date.parse(next.at) === Date.parse(prev.at) && next.sig && !prev.sig)) return 'reject'
  // Time from the future (more than a day): otherwise the entry could never be changed again
  if (Date.parse(next.at) > (ctx.now ?? Date.now()) + 86_400_000) return 'reject'
  const m = typeof next.by === 'string' ? memberOf(next.by) : undefined
  if (!next.sig) {
    if (prev || ctx.scope === 'storeadmin' || ctx.rule === 'admin' || ctx.rule === 'owner' || next.deleted) return 'reject'
    // never unsigned under own name or "local" – otherwise this device would sign others' entries as its own
    if (next.by === 'local' || next.owner === 'local' || (ctx.me && (next.by === ctx.me || next.owner === ctx.me))) return 'reject'
    return 'accept'
  }
  // Unknown account: retry later only if the member list is incomplete, otherwise discarded (no endless waiting)
  if (!m) return ctx.complete ? 'reject' : 'later'
  if (!m.key) return 'later'
  if (!verifyStoreSig(s, m.key, ctx.projectId, ctx.artifactId, ctx.scope, ctx.path, next)) return 'reject'
  if (!WRITERS.has(m.role)) return 'reject'
  if ((ctx.scope === 'storeadmin' || ctx.rule === 'admin') && !ADMIN.has(m.role)) return 'reject'
  if (ctx.rule === 'owner') {
    if (prev && next.owner !== prev.owner) return 'reject'
    if (!prev && next.owner !== next.by) return 'reject'
    if (next.by !== next.owner && !ADMIN.has(m.role)) return 'reject'
  }
  return 'accept'
}
