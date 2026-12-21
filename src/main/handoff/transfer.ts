// Übertragung zum Ziel: Manifest anbieten → Ziel meldet fehlende Inhalte (sha256) → nur die schicken.
// Kleine Dateien gebündelt, große (> CHUNK_SIZE) in Teilen mit Prüfsumme und Wiederaufnahme.
import { createHash } from 'node:crypto'
import { closeSync, openSync, readFileSync, readSync } from 'node:fs'
import type { ExportedBundle, MissingBlob } from './bundle'
import { CHUNK_SIZE } from './types'
import { t, tn } from '@shared/i18n'

export class PeerHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown>
  ) {
    super(message)
  }
}

export interface PeerCallOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

async function call<T>(baseUrl: string, method: string, path: string, body?: Buffer | object, opts: PeerCallOptions & { headers?: Record<string, string> } = {}): Promise<T> {
  const signals = [AbortSignal.timeout(opts.timeoutMs ?? 120_000)]
  if (opts.signal) signals.push(opts.signal)
  const isBuf = Buffer.isBuffer(body)
  const res = await fetch(baseUrl.replace(/\/$/, '') + path, {
    method,
    headers: { 'x-leitstand': '1', 'content-type': isBuf ? 'application/octet-stream' : 'application/json', ...(opts.headers ?? {}) },
    body: body === undefined ? undefined : isBuf ? new Uint8Array(body as Buffer) : JSON.stringify(body),
    signal: AbortSignal.any(signals)
  })
  const text = await res.text()
  let json: Record<string, unknown> = {}
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
  } catch {
    json = { error: text }
  }
  if (!res.ok) throw new PeerHttpError(res.status, String(json.error ?? `HTTP ${res.status}`), json)
  return json as T
}

export const peerUrl = (host: string, port: number): string => `http://${host.includes(':') ? `[${host}]` : host}:${port}`

export interface LockInfo {
  projectId: string
  exists: boolean
  lockedByDevice: string | null
  lockedAt: string | null
  updatedAt: string | null
}
export const fetchLock = (baseUrl: string, projectId: string, o?: PeerCallOptions) =>
  call<LockInfo>(baseUrl, 'GET', `/leitstand/handoff/lock?projectId=${encodeURIComponent(projectId)}`, undefined, o)

export const fetchHello = (baseUrl: string, o?: PeerCallOptions) =>
  call<{ app: string; deviceName: string; version?: number; protocol?: number }>(baseUrl, 'GET', '/leitstand/hello', undefined, o)

/** threadIds nur bei Chats ohne Projekt (ab v4): das andere Gerät schickt genau diese Chats zurück. */
export const requestReturn = (baseUrl: string, projectId: string, o?: PeerCallOptions & { threadIds?: string[] }) =>
  call<{ accepted: boolean }>(baseUrl, 'POST', '/leitstand/handoff/request-return', o?.threadIds ? { projectId, threadIds: o.threadIds } : { projectId }, o)

export interface CommitResult {
  ok: boolean
  projectPath: string
  resumed: string[]
  warnings: string[]
  written: number
  kept: number
  deleted: number
}
export const commitTransfer = (baseUrl: string, projectId: string, transferId: string, o?: PeerCallOptions) =>
  call<CommitResult>(baseUrl, 'POST', '/leitstand/handoff/commit', { projectId, transferId }, { timeoutMs: 30 * 60_000, ...o })

export interface SendOptions {
  baseUrl: string
  bundle: ExportedBundle
  transferId: string
  /** Teilgröße und Schwelle für große Dateien (Standard 8 MB, für Tests kleiner). */
  chunkSize?: number
  /** Höchstgröße eines Stapels kleiner Dateien. */
  batchBytes?: number
  signal?: AbortSignal
  onProgress?: (sentBytes: number, totalBytes: number, detail: string) => void
  /** Nach jedem erfolgreich übertragenen Teil/Stapel (Tests: gezielter Abbruch). */
  onSent?: (info: { sha256s: string[]; bytes: number }) => void
}

export interface SendResult {
  /** Anzahl unterschiedlicher Inhalte, die das Ziel angefordert hat. */
  requested: number
  /** Tatsächlich gesendete Nutzbytes. */
  sentBytes: number
  /** Gesamtgröße des Arbeitsstands. */
  totalBytes: number
  /** Manifest-Pfade, deren Inhalt gesendet wurde. */
  sentPaths: string[]
  projectPath: string
}

export async function sendBundle(o: SendOptions): Promise<SendResult> {
  const chunkSize = o.chunkSize ?? CHUNK_SIZE
  const batchBytes = o.batchBytes ?? 4 * 1024 * 1024
  const { data, manifest } = o.bundle
  const offer = await call<{ missing: MissingBlob[]; totalBytes: number; missingBytes: number; projectPath: string }>(
    o.baseUrl,
    'POST',
    '/leitstand/handoff/offer',
    { transferId: o.transferId, data, manifest },
    { signal: o.signal, timeoutMs: 15 * 60_000 }
  )
  const pathsBySha = new Map<string, string[]>()
  for (const e of manifest) if (e.type === 'file') pathsBySha.set(e.sha256, [...(pathsBySha.get(e.sha256) ?? []), e.path])
  const sourceOf = (sha: string) => o.bundle.sourcePathOf(pathsBySha.get(sha)![0])
  const total = offer.missingBytes
  let sent = 0
  let payload = 0
  const sentPaths: string[] = []
  const pid = encodeURIComponent(data.projectId)
  const report = (detail: string) => o.onProgress?.(sent, total, detail)
  report(tn(offer.missing.length, '{count} file to transfer', '{count} files to transfer'))

  // Kleine Dateien stapeln
  const small = offer.missing.filter((m) => m.size <= chunkSize)
  let batch: { sha256: string; size: number; content: Buffer }[] = []
  let batchSize = 0
  const flush = async () => {
    if (!batch.length) return
    const idx = Buffer.from(JSON.stringify(batch.map(({ sha256, size }) => ({ sha256, size }))))
    const head = Buffer.alloc(4)
    head.writeUInt32BE(idx.length)
    await call(o.baseUrl, 'POST', `/leitstand/handoff/blobs?projectId=${pid}`, Buffer.concat([head, idx, ...batch.map((b) => b.content)]), { signal: o.signal })
    sent += batchSize
    payload += batchSize
    for (const b of batch) sentPaths.push(...(pathsBySha.get(b.sha256) ?? []))
    o.onSent?.({ sha256s: batch.map((b) => b.sha256), bytes: batchSize })
    report(tn(sentPaths.length, '{count} file transferred', '{count} files transferred'))
    batch = []
    batchSize = 0
  }
  for (const m of small) {
    const content = readFileSync(sourceOf(m.sha256))
    if (content.length !== m.size || createHash('sha256').update(content).digest('hex') !== m.sha256)
      throw new Error(t('File changed during the handoff: {path}', { path: pathsBySha.get(m.sha256)![0] }))
    if (batchSize + m.size > batchBytes || batch.length >= 500) await flush()
    batch.push({ sha256: m.sha256, size: m.size, content })
    batchSize += m.size
  }
  await flush()

  // Große Dateien in Teilen, ab dem vom Ziel gemeldeten Versatz
  for (const m of offer.missing.filter((x) => x.size > chunkSize)) {
    const abs = sourceOf(m.sha256)
    const fd = openSync(abs, 'r')
    try {
      let offset = m.offset
      sent += offset
      while (offset < m.size) {
        const len = Math.min(chunkSize, m.size - offset)
        const buf = Buffer.alloc(len)
        const n = readSync(fd, buf, 0, len, offset)
        if (n !== len) throw new Error(t('File changed during the handoff: {path}', { path: pathsBySha.get(m.sha256)![0] }))
        try {
          await call(o.baseUrl, 'PUT', `/leitstand/handoff/blob?projectId=${pid}&sha256=${m.sha256}&offset=${offset}`, buf, {
            signal: o.signal,
            headers: { 'x-chunk-sha256': createHash('sha256').update(buf).digest('hex') }
          })
        } catch (err) {
          // Ziel hat einen anderen Stand (z. B. nach Abbruch) → dort weitermachen
          if (err instanceof PeerHttpError && err.status === 409 && typeof err.body.offset === 'number') {
            sent += err.body.offset - offset
            offset = err.body.offset
            continue
          }
          throw err
        }
        offset += len
        sent += len
        payload += len
        o.onSent?.({ sha256s: [m.sha256], bytes: len })
        report(t('Large file: {percent} %', { percent: Math.round((offset / m.size) * 100) }))
      }
      sentPaths.push(...(pathsBySha.get(m.sha256) ?? []))
    } finally {
      closeSync(fd)
    }
  }
  return { requested: offer.missing.length, sentBytes: payload, totalBytes: offer.totalBytes, sentPaths, projectPath: offer.projectPath }
}
