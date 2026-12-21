// Lokale Ablage der Live-Artefakte im Datenordner (<dataDir>/runtime/), nie abgeglichen und nie geteilt:
// - consent.json: Zustimmung je Artefakt und Manifest-Prüfsumme
// - log/<artefakt>.jsonl: Protokoll der Aufrufe (Werkzeug, Zeit, Status – keine Inhalte)
// - cache/<artefakt>.json: letzte Antworten je Aufruf, verschlüsselt mit dem Cipher der Connector-Geheimnisse
// - watch/<artefakt>.json: von watchTool beobachtete Aufrufe (für geplantes Auffrischen), ebenso verschlüsselt
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RuntimeConsent, RuntimeLogEntry } from '@shared/api/runtime'
import { getCtx } from '../context'
import { secretCipher } from '../hub/connectors'
import { t } from '@shared/i18n'

const ID_RE = /^[\w-]{1,80}$/
const MAX_LOG_BYTES = 256 * 1024
const MAX_CACHE_BYTES = 2 * 1024 * 1024
/** Gespeicherte Antworten älter als das zeigt die Seite nicht mehr (auch nicht als „zuletzt gesehen“). */
export const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000

const root = () => join(getCtx().dataDir, 'runtime')
function safeId(id: string): string {
  if (!ID_RE.test(id)) throw new Error(t('Invalid artifact ID'))
  return id
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(join(file, '..'), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text, { mode: 0o600 })
  renameSync(tmp, file)
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback
  } catch {
    return fallback
  }
}

// ---------- Zustimmung ----------

type ConsentFile = Record<string, Record<string, RuntimeConsent>>
const consentFile = () => join(root(), 'consent.json')

export function getConsent(artifactId: string, checksum: string): RuntimeConsent | null {
  return readJson<ConsentFile>(consentFile(), {})[artifactId]?.[checksum] ?? null
}

export function setConsent(artifactId: string, checksum: string, consent: RuntimeConsent): void {
  const all = readJson<ConsentFile>(consentFile(), {})
  all[safeId(artifactId)] = { ...(all[artifactId] ?? {}), [checksum]: consent }
  writeAtomic(consentFile(), JSON.stringify(all))
}

/** Zustimmungen und gespeicherte Antworten eines Artefakts verwerfen (Widerruf). Das Protokoll bleibt. */
export function revokeConsent(artifactId: string): void {
  const all = readJson<ConsentFile>(consentFile(), {})
  if (all[artifactId]) {
    delete all[artifactId]
    writeAtomic(consentFile(), JSON.stringify(all))
  }
  clearCache(artifactId)
  clearWatched(artifactId)
}

/** Alle Zustimmungen (für das geplante Auffrischen). */
export function allConsents(): ConsentFile {
  return readJson<ConsentFile>(consentFile(), {})
}

// ---------- Protokoll ----------

const logFile = (id: string) => join(root(), 'log', `${safeId(id)}.jsonl`)

export function appendLog(artifactId: string, entry: RuntimeLogEntry): void {
  const f = logFile(artifactId)
  mkdirSync(join(f, '..'), { recursive: true })
  // Begrenzt: zu groß → die jüngere Hälfte behalten
  if (existsSync(f) && statSync(f).size > MAX_LOG_BYTES) {
    const lines = readFileSync(f, 'utf8').trim().split('\n')
    writeAtomic(f, lines.slice(Math.floor(lines.length / 2)).join('\n') + '\n')
  }
  appendFileSync(f, JSON.stringify(entry) + '\n', { mode: 0o600 })
}

export function readLog(artifactId: string, limit = 100): RuntimeLogEntry[] {
  const f = logFile(artifactId)
  if (!existsSync(f)) return []
  const out: RuntimeLogEntry[] = []
  for (const line of readFileSync(f, 'utf8').trim().split('\n').reverse()) {
    if (out.length >= limit) break
    try {
      out.push(JSON.parse(line) as RuntimeLogEntry)
    } catch {
      /* kaputte Zeile überspringen */
    }
  }
  return out
}

// ---------- Antwort-Speicher (verschlüsselt) ----------

type CacheFile = Record<string, { at: string; enc: string }>
const cacheFile = (id: string) => join(root(), 'cache', `${safeId(id)}.json`)

/** Schlüssel eines Aufrufs: Server, Werkzeug und Eingabe (nur als Hash, damit keine Eingaben im Klartext liegen). */
export function cacheKey(server: string, tool: string, input: unknown): string {
  return createHash('sha256').update(JSON.stringify([server, tool, input ?? {}])).digest('hex').slice(0, 40)
}

export function readCache(artifactId: string, key: string, now = Date.now()): { at: string; result: unknown } | null {
  const hit = readJson<CacheFile>(cacheFile(artifactId), {})[key]
  if (!hit || now - Date.parse(hit.at) > CACHE_MAX_AGE_MS) return null
  try {
    return { at: hit.at, result: JSON.parse(secretCipher().decrypt(hit.enc)) }
  } catch {
    return null // anderer Schlüssel (z. B. nach Gerätewechsel) oder kaputt: wie nicht vorhanden
  }
}

export function writeCache(artifactId: string, key: string, result: unknown, now = Date.now()): void {
  const all = readJson<CacheFile>(cacheFile(artifactId), {})
  all[key] = { at: new Date(now).toISOString(), enc: secretCipher().encrypt(JSON.stringify(result)) }
  // Alte und zu viele Einträge verwerfen (älteste zuerst)
  const entries = Object.entries(all)
    .filter(([, v]) => now - Date.parse(v.at) <= CACHE_MAX_AGE_MS)
    .sort((a, b) => b[1].at.localeCompare(a[1].at))
  const kept: CacheFile = {}
  let size = 0
  for (const [k, v] of entries) {
    size += v.enc.length + 80
    if (size > MAX_CACHE_BYTES) break
    kept[k] = v
  }
  writeAtomic(cacheFile(artifactId), JSON.stringify(kept))
}

export function clearCache(artifactId: string): void {
  rmSync(cacheFile(artifactId), { force: true })
}

// ---------- Beobachtete Aufrufe (verschlüsselt) ----------

export interface WatchedCall {
  server: string
  tool: string
  input: Record<string, unknown>
}
export const MAX_WATCHED = 20
const watchFile = (id: string) => join(root(), 'watch', `${safeId(id)}.json`)

/** Beobachtete Aufrufe einer Manifest-Fassung (andere Prüfsumme → keine). */
export function readWatched(artifactId: string, checksum: string): WatchedCall[] {
  const f = readJson<{ checksum?: string; enc?: string }>(watchFile(artifactId), {})
  if (f.checksum !== checksum || !f.enc) return []
  try {
    const list = JSON.parse(secretCipher().decrypt(f.enc)) as unknown
    return Array.isArray(list) ? (list as WatchedCall[]) : []
  } catch {
    return []
  }
}

/** Aufruf merken (neuester vorn, höchstens MAX_WATCHED, gleicher Aufruf nur einmal). */
export function recordWatched(artifactId: string, checksum: string, call: WatchedCall): void {
  const key = cacheKey(call.server, call.tool, call.input)
  const list = readWatched(artifactId, checksum).filter((c) => cacheKey(c.server, c.tool, c.input) !== key)
  const next = [call, ...list].slice(0, MAX_WATCHED)
  writeAtomic(watchFile(artifactId), JSON.stringify({ checksum, enc: secretCipher().encrypt(JSON.stringify(next)) }))
}

export function clearWatched(artifactId: string): void {
  rmSync(watchFile(artifactId), { force: true })
}
