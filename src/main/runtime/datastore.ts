// Speicher der Live-Artefakte: Datensätze in artifact_store, abgeglichen über die Yjs-Dokumente store:<artefakt> und
// storeadmin:<artefakt> (collab-local.ts). Wer was darf, steht als Regel je Sammlung im Manifest der angezeigten Fassung;
// die Stufe des Nutzers kommt aus den Rechten am Artefakt (artifact-guard.ts) – nie aus der Seite.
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

export interface StoreCtx {
  artifactId: string
  projectId: string
  rules: Record<string, StoreRule> | undefined
}

type Level = Exclude<StoreLevel, 'owner'>

/** Stufe dieses Nutzers an der Seite: „Nur lesen“ → view; Besitzer/Admin im Bereich (lokal: immer) → admin; sonst interact. */
export function storeLevel(projectId: string, artifactId: string): Level {
  const r = artifactRestriction(projectId, `design:${artifactId}`)
  if (r === 'viewer') return 'view'
  // Der Abgleich nimmt den Speicher dieses Kontos nicht mit (Rolle im Bereich nur lesen/kommentieren): nicht lokal
  // schreiben lassen, sonst verschwänden die Einträge beim nächsten eingetroffenen Stand
  if (artifactRestriction(projectId, `store:${artifactId}`) || artifactRestriction(projectId, `storeadmin:${artifactId}`)) return 'view'
  if (!r && commentAuthority(projectId).moderator) return 'admin'
  return 'interact'
}

/** user.id() in der Seite: Konto im Abgleich, sonst „local“ (eigene Geräte ohne Konto gibt es nicht). */
export function storeUserId(projectId: string): string {
  return commentAuthority(projectId).me ?? 'local'
}

const toDoc = (path: string, r: StoreRecord): StoreDoc => ({ id: path.slice(path.lastIndexOf('/') + 1), path, data: r.data, owner: r.owner, updatedAt: r.at })

function readRecord(artifactId: string, path: string): StoreRecord | null {
  const row = getRepo().db.prepare('SELECT value FROM artifact_store WHERE artifact_id = ? AND path = ?').get(artifactId, path) as { value: string } | undefined
  return row ? parseRecord(row.value) : null
}

function mayRead(c: StoreCtx, collection: string, rec: StoreRecord | null): boolean {
  const rule = ruleFor(c.rules, collection)
  return allowed(rule.read, storeLevel(c.projectId, c.artifactId), storeUserId(c.projectId), rec)
}

export function storeGet(c: StoreCtx, rawPath: unknown): StoreDoc | null {
  const path = checkDocPath(rawPath)
  const rec = readRecord(c.artifactId, path)
  if (!mayRead(c, collectionOf(path), rec)) {
    if (rec) throw new StoreError('forbidden', 'Diesen Datensatz darfst du nicht lesen')
    if (ruleFor(c.rules, collectionOf(path)).read !== 'owner') throw new StoreError('forbidden', 'Diese Sammlung darfst du nicht lesen')
  }
  return rec ? toDoc(path, rec) : null
}

export function storeQuery(c: StoreCtx, rawCollection: unknown, rawQuery: unknown): StoreDoc[] {
  const collection = checkCollection(rawCollection)
  const q = checkQuery(rawQuery)
  const rule = ruleFor(c.rules, collection)
  const level = storeLevel(c.projectId, c.artifactId)
  const me = storeUserId(c.projectId)
  // owner beim Lesen: Abfragen liefern nur eigene Datensätze; sonst muss die Stufe reichen
  if (rule.read !== 'owner' && !allowed(rule.read, level, me, null)) throw new StoreError('forbidden', 'Diese Sammlung darfst du nicht lesen')
  const depth = collection.split('/').length + 1
  const rows = getRepo()
    .db.prepare("SELECT path, value FROM artifact_store WHERE artifact_id = ? AND path LIKE ? ESCAPE '\\'")
    .all(c.artifactId, `${collection.replace(/[\\%_]/g, (m) => `\\${m}`)}/%`) as { path: string; value: string }[]
  const list: { id: string; rec: StoreRecord }[] = []
  for (const r of rows) {
    if (r.path.split('/').length !== depth) continue
    const rec = parseRecord(r.value)
    if (!rec || !allowed(rule.read, level, me, rec)) continue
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
  const rule = ruleFor(c.rules, collectionOf(path))
  if (!allowed(rule.write, storeLevel(c.projectId, c.artifactId), storeUserId(c.projectId), rec))
    throw new StoreError('forbidden', rule.write === 'owner' && rec ? 'Diesen Datensatz darf nur ändern, wer ihn angelegt hat' : 'In diese Sammlung darfst du nicht schreiben')
  if (overWriteLimit(c.artifactId, now)) throw new StoreError('rate_limited', `Zu viele Änderungen (höchstens ${STORE_LIMITS.writesPerMinute} pro Minute)`)
  return rule
}

function changed(c: StoreCtx): void {
  emitUi({ type: 'artifact.store', artifactId: c.artifactId })
  internal.emit('sync.touch', c.projectId)
}

function put(c: StoreCtx, path: string, prev: StoreRecord | null, data: Record<string, unknown>, rule: StoreRule): StoreDoc {
  const me = storeUserId(c.projectId)
  const rec: StoreRecord = { data, owner: prev?.owner ?? me, by: me, at: new Date().toISOString() }
  const value = JSON.stringify(rec)
  const db = getRepo().db
  const total = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(value)), 0) AS size FROM artifact_store WHERE artifact_id = ? AND path <> ?').get(c.artifactId, path) as {
    n: number
    size: number
  }
  if (total.n + 1 > STORE_LIMITS.maxRecords) throw new StoreError('too_large', `Speicher voll (höchstens ${STORE_LIMITS.maxRecords} Datensätze je Seite)`)
  if (total.size + value.length > STORE_LIMITS.maxArtifactBytes) throw new StoreError('too_large', 'Speicher voll (höchstens 5 MB je Seite)')
  db.prepare(
    'INSERT INTO artifact_store (artifact_id, path, scope, value, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(artifact_id, path) DO UPDATE SET scope = excluded.scope, value = excluded.value, updated_at = excluded.updated_at'
  ).run(c.artifactId, path, scopeFor(rule), value, rec.at)
  changed(c)
  return toDoc(path, rec)
}

/** Datensatz setzen; merge: Felder zusammenführen (Punkt-Pfade erlaubt), legt an, wenn es ihn nicht gibt. */
export function storeSet(c: StoreCtx, rawPath: unknown, rawData: unknown, merge: boolean, now = Date.now()): StoreDoc {
  const path = checkDocPath(rawPath)
  const patch = checkData(rawData)
  const prev = readRecord(c.artifactId, path)
  const rule = checkWrite(c, path, prev, now)
  const data = merge && prev ? checkData(mergePatch(prev.data, patch)) : patch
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
  checkWrite(c, path, prev, now)
  if (!prev) return false
  getRepo().db.prepare('DELETE FROM artifact_store WHERE artifact_id = ? AND path = ?').run(c.artifactId, path)
  changed(c)
  return true
}

/** Abgleich hat den Speicher geändert: offene Seiten neu lesen lassen. */
export function initDatastore(): void {
  setStoreChangeListener((artifactId) => emitUi({ type: 'artifact.store', artifactId }))
  setStoreScopeCheck((artifactId) => {
    const a = getRepo().getArtifact(artifactId)
    if (!a || a.kind !== 'html') return null
    const rules = readManifestFor(join(getCtx().dataDir, 'artifacts', a.path))?.capabilities.store?.rules
    if (rules === undefined) return null
    return (path) => scopeFor(ruleFor(rules, collectionOf(path)))
  })
}
