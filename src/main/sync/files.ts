// Attachments of synced projects: encrypted in parts to the sync server and back on the other device.
// What goes along: only files explicitly attached to an own message that lie as a copy in the attachments folder
// (<dataDir>/attachments) – never project folders, never paths outside this folder. No fixed size limit: every
// file goes part by part (4 MB) and is never read entirely into memory; checksums run as a stream. Limits are set only by
// the server (hosted per tier, self-hosted BLOB_MAX_BYTES, otherwise none) and the part count (BLOB_MAX_PARTS).
// Crypto (docs/CRYPTO.md): a fresh key per file; each part individually with XChaCha20-Poly1305, additional data
// binds blob, part number and part count (no swapping, truncating, re-attaching). The reference including key is in
// the message's meta.files and thus goes sealed with the project's content key. The server only sees ciphertext.
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, existsSync, realpathSync } from 'node:fs'
import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { b64, newKey, sodium, unb64, type BlobWire } from '@protocol'
import { splitAttachments } from '@shared/attachments'
import { checkTestDiskFull, isNoSpace } from './disk'
import { BLOB_ID_RE, BLOB_MAX_PARTS, cleanFileRefs, localFiles, partsOf, safeFileName, SYNCED_FILES_MAX, type SyncedFileLocal, type SyncedFileRef } from '@shared/synced-files'
import type { SyncTransfer } from '@shared/api/sync'
import type { Repo } from '../db/repo'
import { SyncHttpError, type SyncClient } from './client'
import { ACCOUNT_KEY } from './engine'
import { t } from '@shared/i18n'

/** Plaintext per part: 4 MB (ciphertext: + 40 bytes for nonce and tag) */
export const PART_PLAIN = 4 * 1024 * 1024
const NONCE = 24
const TAG = 16
export const PART_OVERHEAD = NONCE + TAG

export interface FileRow {
  blob_id: string
  direction: 'up' | 'down'
  project_id: string
  message_id: string
  path: string
  name: string
  size: number
  sha256: string
  file_key: string
  part_size: number
  parts: number
  done_parts: number
  state: 'pending' | 'done' | 'cancelled' | 'failed' | 'skipped'
  error: string | null
  updated_at: string
}

/** Additional data of a part: blob, number and total count – a part only fits exactly this position of exactly this file */
const partAad = (blobId: string, idx: number, parts: number): Uint8Array => new TextEncoder().encode(`alraune-blob:1:${blobId}:${idx}:${parts}`)

export async function sealPart(key: Uint8Array, blobId: string, idx: number, parts: number, plain: Uint8Array): Promise<Uint8Array> {
  const s = await sodium()
  const nonce = s.randombytes_buf(NONCE)
  const c = s.crypto_aead_xchacha20poly1305_ietf_encrypt(plain, partAad(blobId, idx, parts), null, nonce, key)
  const out = new Uint8Array(NONCE + c.length)
  out.set(nonce)
  out.set(c, NONCE)
  return out
}

export async function openPart(key: Uint8Array, blobId: string, idx: number, parts: number, sealed: Uint8Array): Promise<Uint8Array> {
  const s = await sodium()
  if (sealed.length < NONCE + TAG) throw new Error(t('Part too short'))
  try {
    return s.crypto_aead_xchacha20poly1305_ietf_decrypt(null, sealed.subarray(NONCE), partAad(blobId, idx, parts), sealed.subarray(0, NONCE), key)
  } catch {
    throw new Error(t('Part cannot be decrypted (wrong key or modified)'))
  }
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer)
  return h.digest('hex')
}

const nowIso = (): string => new Date().toISOString()
/** A finished transfer stays in the overview this long */
const RECENT_MS = 10 * 60_000
class Cancelled extends Error {}

/** What FileSync needs from the server – "Storage only" maps the same calls onto files (storage/sync.ts) */
export type BlobApi = Pick<SyncClient, 'req' | 'putBytes' | 'getBytes'>

export interface FileSyncDeps {
  repo: Repo
  dataDir: string
  api: () => BlobApi
  /** Progress has changed (UI) */
  emit: () => void
  /** Message has new local files (reload the UI) */
  emitMessage: (projectId: string, threadId: string | null) => void
}

export class FileSync {
  private aborts = new Map<string, AbortController>()
  private progress = new Map<string, number>()
  private lastEmit = 0

  constructor(private deps: FileSyncDeps) {}

  private get db() {
    return this.deps.repo.db
  }

  private attachmentsRoot(): string {
    return join(this.deps.dataDir, 'attachments') + sep
  }

  /** Only copies in the own attachments folder (real path, no links to outside) */
  private eligible(path: string): boolean {
    if (!path.startsWith('/') || path.includes('\0') || resolve(path) !== path) return false
    let root: string
    let real: string
    try {
      root = realpathSync(join(this.deps.dataDir, 'attachments')) + sep
      real = realpathSync(path)
    } catch {
      return false
    }
    return real.startsWith(root) && path.startsWith(this.attachmentsRoot())
  }

  private tick(blobId: string, bytes: number): void {
    this.progress.set(blobId, bytes)
    const t = Date.now()
    if (t - this.lastEmit > 250) {
      this.lastEmit = t
      this.deps.emit()
    }
  }

  private setState(blobId: string, state: FileRow['state'], error: string | null = null): void {
    this.db.prepare('UPDATE sync_files SET state = ?, error = ?, updated_at = ? WHERE blob_id = ?').run(state, error, nowIso(), blobId)
  }

  // ---------- Uploading ----------

  /**
   * Upload a project's own attachments and enter the references in the message's meta.files (then the message goes
   * out with the next version). Already entered messages come up again when an attachment is waiting again
   * ("Retry"): the references are then extended by it. Network errors abort (the next sync resumes the upload); whatever was aborted
   * or is too large stays local.
   */
  async uploadFor(objectId: string, projectId: string): Promise<void> {
    // Only own messages: a received foreign one with an attachment block must never make this device upload a local
    // file (and send its key into the shared space)
    const me = this.deps.repo.getSetting<{ id: string } | null>(ACCOUNT_KEY, null)?.id ?? ''
    const msgs = this.db
      .prepare(
        "SELECT id, content, meta FROM messages WHERE project_id = ? AND role = 'user' AND instr(content, 'Anhänge (lokale Pfade):') > 0 AND (json_extract(meta, '$.author') IS NULL OR json_extract(meta, '$.author') = ?) AND json_extract(meta, '$.author_unknown') IS NOT 1 AND json_extract(meta, '$.files_local') IS NULL AND (json_extract(meta, '$.files') IS NULL OR EXISTS (SELECT 1 FROM sync_files f WHERE f.direction = 'up' AND f.message_id = messages.id AND f.state = 'pending')) ORDER BY created_at"
      )
      .all(projectId, me) as { id: string; content: string; meta: string }[]
    for (const m of msgs) {
      const paths = splitAttachments(m.content)
        .attachments.filter((a) => a.kind !== 'doc')
        .map((a) => (a as { path: string }).path)
        .filter((p) => this.eligible(p))
        .slice(0, SYNCED_FILES_MAX)
      if (!paths.length) continue
      const refs: SyncedFileRef[] = []
      let pending = false
      for (const p of paths) {
        const row = await this.prepareUpload(m.id, projectId, p)
        if (!row || row.state === 'skipped' || row.state === 'cancelled' || row.state === 'failed') continue
        if (row.state !== 'done') {
          try {
            await this.upload(objectId, row)
          } catch (e) {
            if (e instanceof Cancelled) continue
            pending = true
            // Network/server: continue later; everything else (file gone, limit) final
            if (e instanceof SyncHttpError && (e.status === 0 || e.status >= 500 || e.status === 429)) throw e
            this.setState(row.blob_id, 'failed', e instanceof Error ? e.message : t('Error'))
            continue
          } finally {
            this.aborts.delete(row.blob_id)
            this.progress.delete(row.blob_id)
            this.deps.emit()
          }
        }
        refs.push({ b: row.blob_id, k: row.file_key, n: row.name, s: row.size, h: row.sha256, p: row.part_size })
      }
      if (pending || !refs.length) continue
      // Enter references (own field, the rest of meta stays); collectProject takes them along
      const cur = this.deps.repo.getMessage(m.id)
      if (!cur) continue
      this.deps.repo.db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify({ ...cur.meta, files: refs }), m.id)
    }
  }

  private async prepareUpload(messageId: string, projectId: string, path: string): Promise<FileRow | null> {
    const have = this.db.prepare("SELECT * FROM sync_files WHERE direction = 'up' AND message_id = ? AND path = ?").get(messageId, path) as FileRow | undefined
    if (have) return have
    const st = await stat(path).catch(() => null)
    if (!st?.isFile()) return null
    const name = safeFileName(path)
    const blobId = randomBytes(16).toString('base64url')
    // the app's only limit: more parts than a server accepts (at 4 MB per part a good 40 GB)
    const tooBig = partsOf(st.size, PART_PLAIN) > BLOB_MAX_PARTS
    const row: FileRow = {
      blob_id: blobId,
      direction: 'up',
      project_id: projectId,
      message_id: messageId,
      path,
      name,
      size: st.size,
      sha256: tooBig ? '' : await sha256File(path),
      file_key: b64(await newKey()),
      part_size: PART_PLAIN,
      parts: partsOf(st.size, PART_PLAIN),
      done_parts: 0,
      state: tooBig ? 'skipped' : 'pending',
      error: tooBig ? t('Too large to sync (over {size} GB)', { size: Math.floor((BLOB_MAX_PARTS * PART_PLAIN) / 1e9) }) : null,
      updated_at: nowIso()
    }
    this.db
      .prepare(
        'INSERT INTO sync_files (blob_id, direction, project_id, message_id, path, name, size, sha256, file_key, part_size, parts, done_parts, state, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(row.blob_id, row.direction, row.project_id, row.message_id, row.path, row.name, row.size, row.sha256, row.file_key, row.part_size, row.parts, 0, row.state, row.error, row.updated_at)
    return row
  }

  private async upload(objectId: string, row: FileRow): Promise<void> {
    const api = this.deps.api()
    const ctl = new AbortController()
    this.aborts.set(row.blob_id, ctl)
    this.deps.emit()
    const st = await stat(row.path).catch(() => null)
    if (!st?.isFile() || st.size !== row.size) throw new Error(t('File is missing or has changed'))
    const cipherSize = row.size + row.parts * PART_OVERHEAD
    // Creation or resumption: the server reports which parts it already has
    const info = await api.req<BlobWire>('POST', `/v1/objects/${encodeURIComponent(objectId)}/blobs`, { id: row.blob_id, size: cipherSize, parts: row.parts })
    const have = new Set(info.uploaded)
    const key = unb64(row.file_key)
    const fh = await open(row.path, 'r')
    // one read buffer for all parts: never more than one part is in memory (plaintext + ciphertext), no matter how large the file is
    const buf = Buffer.allocUnsafe(row.part_size)
    try {
      for (let i = 0; i < row.parts; i++) {
        if (ctl.signal.aborted) throw new Cancelled()
        if (!info.complete && !have.has(i)) {
          const len = Math.max(0, Math.min(row.part_size, row.size - i * row.part_size))
          if (len > 0) await fh.read(buf, 0, len, i * row.part_size)
          const sealed = await sealPart(key, row.blob_id, i, row.parts, buf.subarray(0, len))
          try {
            await api.putBytes(`/v1/blobs/${row.blob_id}/parts/${i}`, sealed, ctl.signal)
          } catch (e) {
            if (ctl.signal.aborted) throw new Cancelled()
            throw e
          }
        }
        this.db.prepare('UPDATE sync_files SET done_parts = ?, updated_at = ? WHERE blob_id = ?').run(i + 1, nowIso(), row.blob_id)
        this.tick(row.blob_id, Math.min(row.size, (i + 1) * row.part_size))
      }
    } finally {
      await fh.close()
    }
    // Content still the same as when announcing? Otherwise the checksum in the reference does not match
    if ((await sha256File(row.path)) !== row.sha256) throw new Error(t('File changed during upload'))
    if (!info.complete) await api.req<BlobWire>('POST', `/v1/blobs/${row.blob_id}/complete`)
    this.setState(row.blob_id, 'done')
    this.deps.emit()
  }

  // ---------- Fetching ----------

  /** Fetch, decrypt, verify and store files of received messages in synced projects */
  async downloadFor(projectId: string): Promise<void> {
    const msgs = this.db
      .prepare("SELECT id, thread_id, meta FROM messages WHERE project_id = ? AND json_extract(meta, '$.files') IS NOT NULL")
      .all(projectId) as { id: string; thread_id: string | null; meta: string }[]
    for (const m of msgs) {
      let meta: Record<string, unknown>
      try {
        meta = JSON.parse(m.meta || '{}') as Record<string, unknown>
      } catch {
        continue
      }
      const refs = cleanFileRefs(meta.files)
      const local = localFiles(meta)
      let added = false
      for (const ref of refs) {
        if (local.some((l) => l.b === ref.b)) continue
        // own upload: the file is already here (in the message text)
        const own = this.db.prepare("SELECT 1 FROM sync_files WHERE blob_id = ? AND direction = 'up'").get(ref.b)
        if (own) continue
        const row = this.prepareDownload(ref, projectId, m.id)
        if (!row || row.state !== 'pending') continue
        try {
          await this.download(row, ref)
        } catch (e) {
          if (e instanceof Cancelled) continue
          // not fully uploaded yet: only retry this reference later – a never completed blob must not hold up the
          // project's other attachments
          if (e instanceof SyncHttpError && e.status === 409) continue
          if (e instanceof SyncHttpError && (e.status === 0 || e.status >= 500 || e.status === 429)) throw e
          // Disk full: stays waiting, and so does what has already been written (continues there after freeing space)
          if (isNoSpace(e)) throw e
          // final (modified, wrong key, does not match): leave nothing half-done
          await rm(`${row.path}.teil`, { force: true })
          this.db.prepare('UPDATE sync_files SET done_parts = 0 WHERE blob_id = ?').run(row.blob_id)
          this.setState(row.blob_id, 'failed', e instanceof Error ? e.message : t('Error'))
          continue
        } finally {
          this.aborts.delete(row.blob_id)
          this.progress.delete(row.blob_id)
          this.deps.emit()
        }
        local.push({ b: ref.b, path: row.path, name: ref.n })
        added = true
      }
      if (!added) continue
      // local only: files_local is not in META_KEYS, so it changes neither checksum nor version on the server
      const cur = this.deps.repo.getMessage(m.id)
      if (!cur) continue
      this.db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify({ ...cur.meta, files_local: local satisfies SyncedFileLocal[] }), m.id)
      this.deps.emitMessage(projectId, m.thread_id)
    }
  }

  private prepareDownload(ref: SyncedFileRef, projectId: string, messageId: string): FileRow | null {
    const have = this.db.prepare('SELECT * FROM sync_files WHERE blob_id = ?').get(ref.b) as FileRow | undefined
    if (have) return have.direction === 'down' && have.message_id === messageId ? have : null
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(projectId) || !BLOB_ID_RE.test(ref.b)) return null
    const path = join(this.deps.dataDir, 'attachments', projectId, 'sync', ref.b, safeFileName(ref.n))
    const row: FileRow = {
      blob_id: ref.b,
      direction: 'down',
      project_id: projectId,
      message_id: messageId,
      path,
      name: ref.n,
      size: ref.s,
      sha256: ref.h,
      file_key: ref.k,
      part_size: ref.p,
      parts: partsOf(ref.s, ref.p),
      done_parts: 0,
      state: 'pending',
      error: null,
      updated_at: nowIso()
    }
    this.db
      .prepare(
        'INSERT INTO sync_files (blob_id, direction, project_id, message_id, path, name, size, sha256, file_key, part_size, parts, done_parts, state, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(row.blob_id, row.direction, row.project_id, row.message_id, row.path, row.name, row.size, row.sha256, row.file_key, row.part_size, row.parts, 0, row.state, null, row.updated_at)
    return row
  }

  private async download(row: FileRow, ref: SyncedFileRef): Promise<void> {
    const api = this.deps.api()
    const ctl = new AbortController()
    this.aborts.set(row.blob_id, ctl)
    this.deps.emit()
    const info = await api.req<BlobWire>('GET', `/v1/blobs/${row.blob_id}`)
    // The announcement on the server must match the (sealed) reference
    if (!info.complete) throw new SyncHttpError(t('File is still being uploaded'), 409)
    if (info.parts !== row.parts || info.size !== row.size + row.parts * PART_OVERHEAD) throw new Error(t('The server\'s file does not match the reference'))
    const key = unb64(ref.k)
    await mkdir(dirname(row.path), { recursive: true })
    const tmp = `${row.path}.teil`
    // Resumption: what is already written and noted stays; the rest is overwritten from there
    const start = existsSync(tmp) ? Math.min(row.done_parts, row.parts) : 0
    const fh = await open(tmp, start > 0 ? 'r+' : 'w', 0o600)
    try {
      // never beyond the file size (abort after the last part, before renaming: all parts already there)
      await fh.truncate(Math.min(start * row.part_size, row.size))
      for (let i = start; i < row.parts; i++) {
        if (ctl.signal.aborted) throw new Cancelled()
        let sealed: Uint8Array
        try {
          sealed = await api.getBytes(`/v1/blobs/${row.blob_id}/parts/${i}`, ctl.signal)
        } catch (e) {
          if (ctl.signal.aborted) throw new Cancelled()
          throw e
        }
        const plain = await openPart(key, row.blob_id, i, row.parts, sealed)
        const want = Math.min(row.part_size, row.size - i * row.part_size)
        if (plain.length !== Math.max(0, want)) throw new Error(t('Part has the wrong length'))
        checkTestDiskFull(tmp)
        await fh.write(plain, 0, plain.length, i * row.part_size)
        this.db.prepare('UPDATE sync_files SET done_parts = ?, updated_at = ? WHERE blob_id = ?').run(i + 1, nowIso(), row.blob_id)
        this.tick(row.blob_id, Math.min(row.size, (i + 1) * row.part_size))
      }
    } finally {
      await fh.close()
    }
    if ((await sha256File(tmp)) !== row.sha256) {
      await rm(tmp, { force: true })
      this.db.prepare('UPDATE sync_files SET done_parts = 0 WHERE blob_id = ?').run(row.blob_id)
      throw new Error(t('File checksum does not match'))
    }
    await rename(tmp, row.path)
    this.setState(row.blob_id, 'done')
    this.deps.emit()
  }

  // ---------- Single transfers (files of designs, src/main/sync/design-assets.ts) ----------

  /**
   * Transfer a waiting row (up: objectId required). Network/server errors throw (the next sync continues),
   * everything else is noted as finally failed. 'later': blob is still being uploaded to the server.
   */
  async transfer(blobId: string, objectId?: string): Promise<'done' | 'later' | 'failed' | 'cancelled' | 'skip'> {
    const row = this.db.prepare('SELECT * FROM sync_files WHERE blob_id = ?').get(blobId) as FileRow | undefined
    if (!row || row.state !== 'pending') return 'skip'
    try {
      if (row.direction === 'up') {
        if (!objectId) return 'skip'
        await this.upload(objectId, row)
      } else {
        await this.download(row, { b: row.blob_id, k: row.file_key, n: row.name, s: row.size, h: row.sha256, p: row.part_size })
      }
      return 'done'
    } catch (e) {
      if (e instanceof Cancelled) return 'cancelled'
      if (row.direction === 'down' && e instanceof SyncHttpError && e.status === 409) return 'later'
      if (e instanceof SyncHttpError && (e.status === 0 || e.status >= 500 || e.status === 429 || e.status === 401)) throw e
      // Disk full: leave waiting (continue after freeing space), the error goes up as a clear message
      if (isNoSpace(e)) throw e
      if (row.direction === 'down') {
        await rm(`${row.path}.teil`, { force: true })
        this.db.prepare('UPDATE sync_files SET done_parts = 0 WHERE blob_id = ?').run(row.blob_id)
      }
      this.setState(row.blob_id, 'failed', e instanceof Error ? e.message : t('Error'))
      return 'failed'
    } finally {
      this.aborts.delete(row.blob_id)
      this.progress.delete(row.blob_id)
      this.deps.emit()
    }
  }

  // ---------- Progress, abort, retry ----------

  /**
   * Transfers for the UI. Default: running, waiting, aborted and failed. recent: plus those finished in
   * the last ten minutes (overview). projectId: all rows of this project, also completed ones – from that
   * the history recognizes which attachments are already there and which are still being fetched.
   */
  list(opts: { projectId?: string; recent?: boolean } = {}): SyncTransfer[] {
    const since = opts.recent ? new Date(Date.now() - RECENT_MS).toISOString() : '9999'
    const rows = opts.projectId
      ? (this.db.prepare('SELECT * FROM sync_files WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1000').all(opts.projectId) as FileRow[])
      : (this.db.prepare("SELECT * FROM sync_files WHERE state <> 'done' OR updated_at >= ? ORDER BY updated_at DESC LIMIT 200").all(since) as FileRow[])
    return rows.map((r) => ({
      id: r.blob_id,
      direction: r.direction,
      projectId: r.project_id,
      messageId: r.message_id,
      name: r.name,
      size: r.size,
      done: r.state === 'done' ? r.size : (this.progress.get(r.blob_id) ?? Math.min(r.size, r.done_parts * r.part_size)),
      state: r.state === 'pending' && this.aborts.has(r.blob_id) ? 'running' : r.state,
      error: r.error,
      updatedAt: r.updated_at
    }))
  }

  /** Abort: if it is running, immediately; aborted uploads are removed on the server. Stays until "retry". */
  async cancel(blobId: string): Promise<boolean> {
    const row = this.db.prepare('SELECT * FROM sync_files WHERE blob_id = ?').get(blobId) as FileRow | undefined
    if (!row || row.state === 'done') return false
    this.aborts.get(blobId)?.abort()
    this.setState(blobId, 'cancelled')
    if (row.direction === 'up') await this.deps.api().req('DELETE', `/v1/blobs/${blobId}`).catch(() => undefined)
    else await rm(`${row.path}.teil`, { force: true })
    this.db.prepare('UPDATE sync_files SET done_parts = 0 WHERE blob_id = ?').run(blobId)
    this.deps.emit()
    return true
  }

  /** Retry aborted or failed ones on the next sync */
  retry(blobId: string): boolean {
    const n = this.db.prepare("UPDATE sync_files SET state = 'pending', error = NULL, updated_at = ? WHERE blob_id = ? AND state IN ('cancelled', 'failed')").run(nowIso(), blobId).changes
    if (n) this.deps.emit()
    return n > 0
  }
}
