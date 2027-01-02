// Transfer to the target: offer the manifest → target reports missing contents (sha256) → send only those.
// Small files bundled, large ones (> CHUNK_SIZE) in parts with checksum and resumption.
import { createHash } from 'node:crypto'
import { closeSync, openSync, readFileSync, readSync } from 'node:fs'
import type { ExportedBundle, MissingBlob } from './bundle'
import type { ReplaceOrder, TargetState } from './changes'
import { CHUNK_SIZE, type BundleData } from './types'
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
  call<{ app: string; deviceName: string; version?: number; protocol?: number; checksChanges?: boolean }>(baseUrl, 'GET', '/leitstand/hello', undefined, o)

/** Reading the folders over there can take a while in a large project. */
const CHECK_TIMEOUT_MS = 15 * 60_000

/** What changed at the target since the last handoff (only if its hello says checksChanges) */
export const fetchTargetState = (baseUrl: string, data: BundleData, o?: PeerCallOptions) =>
  call<TargetState>(baseUrl, 'POST', '/leitstand/handoff/check', { data }, { timeoutMs: CHECK_TIMEOUT_MS, ...o })

/**
 * threadIds only for chats without a project (from v4): the other device sends exactly these chats back.
 * It first checks what would be replaced here; replace = what the user has confirmed.
 */
export const requestReturn = (baseUrl: string, projectId: string, o?: PeerCallOptions & { threadIds?: string[]; replace?: string[] }) =>
  call<{ accepted: boolean }>(baseUrl, 'POST', '/leitstand/handoff/request-return', { projectId, threadIds: o?.threadIds, replace: o?.replace }, { timeoutMs: CHECK_TIMEOUT_MS, ...o })

export interface CommitResult {
  ok: boolean
  projectPath: string
  resumed: string[]
  warnings: string[]
  written: number
  kept: number
  deleted: number
  /** Where the target put what was replaced */
  backupPath?: string | null
}
export const commitTransfer = (baseUrl: string, projectId: string, transferId: string, o?: PeerCallOptions) =>
  call<CommitResult>(baseUrl, 'POST', '/leitstand/handoff/commit', { projectId, transferId }, { timeoutMs: 30 * 60_000, ...o })

export interface SendOptions {
  baseUrl: string
  bundle: ExportedBundle
  transferId: string
  /** State of the target that was checked before, and what the user confirmed */
  state?: string
  replace?: ReplaceOrder
  /** Chunk size and threshold for large files (default 8 MB, smaller for tests). */
  chunkSize?: number
  /** Maximum size of a batch of small files. */
  batchBytes?: number
  signal?: AbortSignal
  onProgress?: (sentBytes: number, totalBytes: number, detail: string) => void
  /** After every successfully transferred chunk/batch (tests: targeted abort). */
  onSent?: (info: { sha256s: string[]; bytes: number }) => void
}

export interface SendResult {
  /** Number of distinct contents the target requested. */
  requested: number
  /** Payload bytes actually sent. */
  sentBytes: number
  /** Total size of the working state. */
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
    { transferId: o.transferId, data, manifest, state: o.state, replace: o.replace },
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

  // Large files in chunks, from the offset reported by the target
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
          // Target has a different state (e.g. after an abort) → continue there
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
