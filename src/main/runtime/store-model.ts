// Storage of the live artifacts – pure logic without a database: paths, rules per collection, queries.
// Paths like Firestore/Claude's db: <collection>/<id>[/<collection>/<id>…]. Rules are in the manifest per collection path, in which
// every document ID is replaced by * (e.g. "rooms/*/messages"); if a rule is missing, "*" or the default applies.
import type { StoreLevel, StoreQuery, StoreRecord, StoreRule } from '@shared/api/runtime'
import { t } from '@shared/i18n'

export const STORE_LIMITS = {
  maxRecordBytes: 64 * 1024,
  maxArtifactBytes: 5 * 1024 * 1024,
  maxRecords: 10_000,
  maxDepth: 4,
  maxResults: 500,
  writesPerMinute: 120
}

const SEG_RE = /^[A-Za-z0-9_-]{1,64}$/
export const DEFAULT_RULE: StoreRule = { read: 'view', write: 'interact' }
const RANK: Record<Exclude<StoreLevel, 'owner'>, number> = { view: 0, interact: 1, admin: 2 }

export class StoreError extends Error {
  constructor(
    readonly code: 'invalid_request' | 'forbidden' | 'too_large' | 'rate_limited',
    message: string
  ) {
    super(message)
  }
}

/** Check a collection path (odd number of segments). */
export function checkCollection(path: unknown): string {
  if (typeof path !== 'string') throw new StoreError('invalid_request', t('Collection missing'))
  const segs = path.split('/')
  if (segs.length % 2 !== 1 || segs.length > STORE_LIMITS.maxDepth * 2 - 1 || !segs.every((s) => SEG_RE.test(s)))
    throw new StoreError('invalid_request', t('Invalid collection “{path}” (letters, digits, - and _, at most 64 characters per part)', { path: path.slice(0, 80) }))
  return path
}

/** Check a document path (even number of segments). */
export function checkDocPath(path: unknown): string {
  if (typeof path !== 'string') throw new StoreError('invalid_request', t('Path missing'))
  const segs = path.split('/')
  if (segs.length % 2 !== 0 || segs.length > STORE_LIMITS.maxDepth * 2 || !segs.every((s) => SEG_RE.test(s)))
    throw new StoreError('invalid_request', t('Invalid path “{path}”', { path: path.slice(0, 80) }))
  return path
}

export const collectionOf = (docPath: string): string => docPath.slice(0, docPath.lastIndexOf('/'))

// Collection path → rule key (IDs as *): "rooms/r1/messages" → "rooms/*/messages"
export function rulePattern(collection: string): string {
  return collection
    .split('/')
    .map((s, i) => (i % 2 === 1 ? '*' : s))
    .join('/')
}

export function ruleFor(rules: Record<string, StoreRule> | undefined, collection: string): StoreRule {
  return rules?.[rulePattern(collection)] ?? rules?.['*'] ?? DEFAULT_RULE
}

/** Is this collection written only by admins? Then it lives in its own Yjs document (own mark). */
export const scopeFor = (rule: StoreRule): 'store' | 'storeadmin' => (rule.write === 'admin' ? 'storeadmin' : 'store')

/**
 * May someone with this level (view < interact < admin) do that? 'owner' means: only whoever created the record (or an
 * admin); for creating, interact is enough.
 */
export function allowed(need: StoreLevel, level: Exclude<StoreLevel, 'owner'>, me: string, rec: StoreRecord | null): boolean {
  if (need === 'owner') {
    if (RANK[level] >= RANK.admin) return true
    if (RANK[level] < RANK.interact) return false
    return !rec || rec.owner === me
  }
  return RANK[level] >= RANK[need]
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

// Keys that could reach prototypes in the main process when merging
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
function hasBadKey(v: unknown, depth = 0): boolean {
  if (depth > 64 || !v || typeof v !== 'object') return false
  for (const k of Object.keys(v)) if (BAD_KEYS.has(k) || k.split('.').some((p) => BAD_KEYS.has(p)) || hasBadKey((v as Record<string, unknown>)[k], depth + 1)) return true
  return false
}

/** Data of a record: JSON object up to 64 KB, no functions, no cycles, no prototype keys. */
export function checkData(data: unknown): Record<string, unknown> {
  if (!isPlain(data)) throw new StoreError('invalid_request', t('Data must be an object'))
  if (hasBadKey(data)) throw new StoreError('invalid_request', t('Field names __proto__, constructor and prototype aren’t allowed'))
  let text: string
  try {
    text = JSON.stringify(data)
  } catch {
    throw new StoreError('invalid_request', t('Data can’t be saved (cycle?)'))
  }
  if (Buffer.byteLength(text) > STORE_LIMITS.maxRecordBytes) throw new StoreError('too_large', t('Record too large (at most 64 KB)'))
  return JSON.parse(text) as Record<string, unknown>
}

/** Field value via dot path ("address.city"). */
function field(data: Record<string, unknown>, f: string): unknown {
  let cur: unknown = data
  for (const k of f.split('.')) {
    if (!isPlain(cur) || !Object.hasOwn(cur, k)) return undefined
    cur = cur[k]
  }
  return cur
}

function cmp(a: unknown, b: unknown): number {
  if (a === b) return 0
  if (a === undefined || a === null) return -1
  if (b === undefined || b === null) return 1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}

const OPS = new Set(['==', '!=', '<', '<=', '>', '>=', 'in', 'array-contains'])

/** Check a query from the page (only expected shapes). */
export function checkQuery(q: unknown): StoreQuery {
  const o = isPlain(q) ? q : {}
  const where = Array.isArray(o.where) ? o.where : []
  if (where.length > 10) throw new StoreError('invalid_request', t('At most 10 conditions'))
  const w = where.map((c) => {
    if (!Array.isArray(c) || c.length !== 3 || typeof c[0] !== 'string' || !OPS.has(c[1] as string)) throw new StoreError('invalid_request', t('Condition: [field, op, value]'))
    return [String(c[0]).slice(0, 100), c[1] as string, c[2]] as [string, string, unknown]
  })
  const ob = Array.isArray(o.orderBy) ? o.orderBy : []
  const orderBy = ob.slice(0, 3).map((x) => {
    if (!Array.isArray(x) || typeof x[0] !== 'string') throw new StoreError('invalid_request', t('Sort order: [field, "asc"|"desc"]'))
    return [String(x[0]).slice(0, 100), x[1] === 'desc' ? 'desc' : 'asc'] as [string, 'asc' | 'desc']
  })
  const limit = typeof o.limit === 'number' && o.limit > 0 ? Math.min(Math.floor(o.limit), STORE_LIMITS.maxResults) : STORE_LIMITS.maxResults
  return { where: w, orderBy, limit }
}

export function matches(data: Record<string, unknown>, where: StoreQuery['where']): boolean {
  return where.every(([f, op, v]) => {
    const x = field(data, f)
    switch (op) {
      case '==':
        return JSON.stringify(x) === JSON.stringify(v)
      case '!=':
        return JSON.stringify(x) !== JSON.stringify(v)
      case '<':
        return x !== undefined && cmp(x, v) < 0
      case '<=':
        return x !== undefined && cmp(x, v) <= 0
      case '>':
        return x !== undefined && cmp(x, v) > 0
      case '>=':
        return x !== undefined && cmp(x, v) >= 0
      case 'in':
        return Array.isArray(v) && v.some((y) => JSON.stringify(y) === JSON.stringify(x))
      case 'array-contains':
        return Array.isArray(x) && x.some((y) => JSON.stringify(y) === JSON.stringify(v))
      default:
        return false
    }
  })
}

/** Filter, sort (default: ID) and limit the records of a collection. */
export function runQuery(rows: { id: string; rec: StoreRecord }[], q: StoreQuery): { id: string; rec: StoreRecord }[] {
  const hit = rows.filter((r) => matches(r.rec.data, q.where))
  hit.sort((a, b) => {
    for (const [f, dir] of q.orderBy) {
      const c = cmp(field(a.rec.data, f), field(b.rec.data, f))
      if (c) return dir === 'desc' ? -c : c
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  return hit.slice(0, q.limit)
}

/** Partial update ("update"): flat merge, dot paths set nested fields, null doesn't delete. */
export function mergePatch(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(base)
  for (const [k, v] of Object.entries(patch)) {
    const keys = k.split('.')
    if (keys.some((p) => BAD_KEYS.has(p))) throw new StoreError('invalid_request', t('Field names __proto__, constructor and prototype aren’t allowed'))
    let cur: Record<string, unknown> = out
    for (const part of keys.slice(0, -1)) {
      if (!Object.hasOwn(cur, part) || !isPlain(cur[part])) cur[part] = {}
      cur = cur[part] as Record<string, unknown>
    }
    cur[keys[keys.length - 1]] = v
  }
  return out
}

/** Gespeicherter Wert (JSON) → Datensatz; Unlesbares = null. */
export function parseRecord(text: string): StoreRecord | null {
  try {
    const r = JSON.parse(text) as StoreRecord
    return isPlain(r) && isPlain(r.data) && typeof r.owner === 'string' && typeof r.at === 'string' ? r : null
  } catch {
    return null
  }
}

