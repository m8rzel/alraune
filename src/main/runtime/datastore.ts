// Storage of the live artifacts: records in artifact_store, synced via the Yjs documents store:<artifact> and
// storeadmin:<artifact> (collab-local.ts). Who may do what is a rule per collection in the manifest of the displayed version;
// the user's level comes from the permissions on the artifact (artifact-guard.ts) – never from the page.
import { randomBytes } from 'node:crypto'
import type { StoreDoc, StoreLevel, StoreRecord, StoreRule } from '@shared/api/runtime'
import { emitUi, internal } from '../bus'
import { join } from 'node:path'
import { getCtx, getRepo } from '../context'
import { setStoreChangeListener, setStoreScopeCheck } from '../sync/collab-local'
import { artifactRestriction, commentAuthority } from '../sync/artifact-guard'
import {
  allowed,
  checkCollection,
  checkData,
  checkDocPath,
  checkQuery,
  collectionOf,
  mergePatch,
  parseRecord,
  ruleFor,
  runQuery,
  scopeFor,
  STORE_LIMITS,
  StoreError
} from './store-model'
import { readManifestFor } from './manifest'
import { t } from '@shared/i18n'

export interface StoreCtx {
  artifactId: string
  projectId: string
  rules: Record<string, StoreRule> | undefined
}

type Level = Exclude<StoreLevel, 'owner'>

/** This user's level on the page: "Read only" → view; owner/admin in the space (local: always) → admin; otherwise interact. */
export function storeLevel(projectId: string, artifactId: string): Level {
  // "Read only" and "Comment only" on the artifact: only those who may edit the page write to the storage
  // (the restriction also sits on the storage marks, share.ts setArtifactRight – the server enforces it there)
  const r = artifactRestriction(projectId, `design:${artifactId}`)
  if (r === 'viewer' || r === 'commenter') return 'view'
  // The sync doesn't take this account's storage along (role in the space read/comment only): don't let it write
  // locally, otherwise the entries would vanish with the next incoming state
  // (storeadmin: is always locked for non-admins – admin collections are written only by admins anyway)
  if (artifactRestriction(projectId, `store:${artifactId}`)) return 'view'
  if (!r && commentAuthority(projectId).moderator) return 'admin'
  return 'interact'
}

/** user.id() in the page: account in the sync, otherwise "local" (own devices without an account don't exist). */
export function storeUserId(projectId: string): string {
  return commentAuthority(projectId).me ?? 'local'
}

const toDoc = (path: string, r: StoreRecord): StoreDoc => ({ id: path.slice(path.lastIndexOf('/') + 1), path, data: r.data, owner: r.owner, updatedAt: r.at })

function readRecord(artifactId: string, path: string): StoreRecord | null {
  const row = getRepo().db.prepare('SELECT value FROM artifact_store WHERE artifact_id = ? AND path = ?').get(artifactId, path) as { value: string } | undefined
  return row ? parseRecord(row.value) : null
}

/**
 * Private data per person: collections under users/<own ID>/… – only this person reads and writes (not even admins
 * others' data), manifest rules don't apply there. They stay on this device (space "private", never go into the
 * project's sync) and count toward a separate limit of the same size.
 */
const PRIVATE_RULE: StoreRule = { read: 'view', write: 'view' }
function isPrivatePath(path: string): boolean {
  return path === 'users' || path.startsWith('users/')
}
function effectiveRule(c: StoreCtx, collection: string): StoreRule {
  if (!isPrivatePath(collection)) return ruleFor(c.rules, collection)
  const owner = collection.split('/')[1]
  if (owner !== storeUserId(c.projectId)) throw new StoreError('forbidden', t('Other people’s private data isn’t accessible'))
  return PRIVATE_RULE
}
const scopeOfPath = (path: string, rule: StoreRule): string => (isPrivatePath(path) ? 'private' : scopeFor(rule))

function mayRead(c: StoreCtx, collection: string, rec: StoreRecord | null): boolean {
  const rule = effectiveRule(c, collection)
  return allowed(rule.read, storeLevel(c.projectId, c.artifactId), storeUserId(c.projectId), rec)
}

export function storeGet(c: StoreCtx, rawPath: unknown): StoreDoc | null {
  const path = checkDocPath(rawPath)
  const raw = readRecord(c.artifactId, path)
  const rec = raw?.deleted ? null : raw
  if (!mayRead(c, collectionOf(path), rec)) {
    if (rec) throw new StoreError('forbidden', t('You may not read this record'))
    if (effectiveRule(c, collectionOf(path)).read !== 'owner') throw new StoreError('forbidden', t('You may not read this collection'))
  }
  return rec ? toDoc(path, rec) : null
}

export function storeQuery(c: StoreCtx, rawCollection: unknown, rawQuery: unknown): StoreDoc[] {
  const collection = checkCollection(rawCollection)
  const q = checkQuery(rawQuery)
  const rule = effectiveRule(c, collection)
  const level = storeLevel(c.projectId, c.artifactId)
  const me = storeUserId(c.projectId)
  // owner when reading: queries return only one's own records; otherwise the level must suffice
  if (rule.read !== 'owner' && !allowed(rule.read, level, me, null)) throw new StoreError('forbidden', t('You may not read this collection'))
  const depth = collection.split('/').length + 1
  const rows = getRepo()
    .db.prepare("SELECT path, value FROM artifact_store WHERE artifact_id = ? AND path LIKE ? ESCAPE '\\'")
    .all(c.artifactId, `${collection.replace(/[\\%_]/g, (m) => `\\${m}`)}/%`) as { path: string; value: string }[]
  const list: { id: string; rec: StoreRecord }[] = []
  for (const r of rows) {
    if (r.path.split('/').length !== depth) continue
    const rec = parseRecord(r.value)
    if (!rec || rec.deleted || !allowed(rule.read, level, me, rec)) continue
    list.push({ id: r.path, rec })
  }
  return runQuery(list, q).map((x) => toDoc(x.id, x.rec))
}

// Schreibgrenze je Artefakt (gleitende Minute)
const writes = new Map<string, number[]>()
function overWriteLimit(artifactId: string, now: number): boolean {
  const recent = (writes.get(artifactId) ?? []).filter((t) => now - t < 60_000)
  if (recent.length >= STORE_LIMITS.writesPerMinute) {
    writes.set(artifactId, recent)
    return true
  }
  recent.push(now)
  writes.set(artifactId, recent)
  return false
}
export function resetStoreLimits(): void {
  writes.clear()
}

function checkWrite(c: StoreCtx, path: string, rec: StoreRecord | null, now: number): StoreRule {
  const rule = effectiveRule(c, collectionOf(path))
  if (!allowed(rule.write, storeLevel(c.projectId, c.artifactId), storeUserId(c.projectId), rec))
    throw new StoreError('forbidden', rule.write === 'owner' && rec ? t('Only the person who created this record may change it') : t('You may not write to this collection'))
  if (overWriteLimit(c.artifactId, now)) throw new StoreError('rate_limited', t('Too many changes (at most {count} per minute)', { count: STORE_LIMITS.writesPerMinute }))
  return rule
}

function changed(c: StoreCtx): void {
  emitUi({ type: 'artifact.store', artifactId: c.artifactId })
  internal.emit('sync.touch', c.projectId)
}

function put(c: StoreCtx, path: string, prev: StoreRecord | null, data: Record<string, unknown>, rule: StoreRule, deleted = false): StoreDoc {
  const me = storeUserId(c.projectId)
  // New time always after the previous one (receivers only accept newer; clocks don't run the same everywhere)
  const after = prev ? Date.parse(prev.at) + 1 : 0
  const at = new Date(Math.max(Date.now(), Number.isFinite(after) && after < Date.now() + 86_400_000 ? after : 0)).toISOString()
  const rec: StoreRecord = { data, owner: prev?.owner ?? me, by: me, at, ...(deleted ? { deleted: true as const } : {}) }
  const value = JSON.stringify(rec)
  const db = getRepo().db
  const scope = scopeOfPath(path, rule)
  // Limits: shared storage (store + storeadmin) and private data separately
  const total = db
    // Tombstones count toward the size, not the number (otherwise a page would be full after 10,000 entries ever created)
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN json_extract(value, '$.deleted') = 1 THEN 0 ELSE 1 END), 0) AS n, COALESCE(SUM(LENGTH(value)), 0) AS size FROM artifact_store WHERE artifact_id = ? AND path <> ? AND (scope = 'private') = ?`
    )
    .get(c.artifactId, path, scope === 'private' ? 1 : 0) as {
    n: number
    size: number
  }
  if (total.n + (deleted ? 0 : 1) > STORE_LIMITS.maxRecords) throw new StoreError('too_large', t('Storage full (at most {count} records per page)', { count: STORE_LIMITS.maxRecords }))
  if (total.size + value.length > STORE_LIMITS.maxArtifactBytes) throw new StoreError('too_large', t('Storage full (at most 5 MB per page)'))
  db.prepare(
    'INSERT INTO artifact_store (artifact_id, path, scope, value, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(artifact_id, path) DO UPDATE SET scope = excluded.scope, value = excluded.value, updated_at = excluded.updated_at'
  ).run(c.artifactId, path, scope, value, rec.at)
  changed(c)
  return toDoc(path, rec)
}

/** Set a record; merge: merge fields (dot paths allowed), creates it if it doesn't exist. */
export function storeSet(c: StoreCtx, rawPath: unknown, rawData: unknown, merge: boolean, now = Date.now()): StoreDoc {
  const path = checkDocPath(rawPath)
  const patch = checkData(rawData)
  const prev = readRecord(c.artifactId, path)
  const rule = checkWrite(c, path, prev, now)
  const data = merge && prev && !prev.deleted ? checkData(mergePatch(prev.data, patch)) : patch
  return put(c, path, prev, data, rule)
}

export function storeAdd(c: StoreCtx, rawCollection: unknown, rawData: unknown, now = Date.now()): StoreDoc {
  const collection = checkCollection(rawCollection)
  const data = checkData(rawData)
  const id = randomBytes(15).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x').slice(0, 20)
  const path = `${collection}/${id}`
  const rule = checkWrite(c, path, null, now)
  return put(c, path, null, data, rule)
}

export function storeDelete(c: StoreCtx, rawPath: unknown, now = Date.now()): boolean {
  const path = checkDocPath(rawPath)
  const prev = readRecord(c.artifactId, path)
  const rule = checkWrite(c, path, prev, now)
  if (!prev || prev.deleted) return false
  // Tombstone instead of deleting: that's the only way the sync passes on deletions (signed, like every change)
  put(c, path, prev, {}, rule, true)
  return true
}

/** The sync changed the storage: let open pages reread. */
export function initDatastore(): void {
  setStoreChangeListener((artifactId) => emitUi({ type: 'artifact.store', artifactId }))
  setStoreScopeCheck((artifactId) => {
    const a = getRepo().getArtifact(artifactId)
    if (!a || a.kind !== 'html') return null
    const rules = readManifestFor(join(getCtx().dataDir, 'artifacts', a.path))?.capabilities.store?.rules
    if (rules === undefined) return null
    return (path) => {
      const rule = ruleFor(rules, collectionOf(path))
      return { scope: scopeFor(rule), write: rule.write }
    }
  })
}
