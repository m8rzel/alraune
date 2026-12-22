// Large files (encrypted attachments) in parts: management in the database, content in blob storage (folder or S3).
// Contract: packages/protocol/src/wire.ts (section "Large files"). The server only sees ciphertext in parts; key,
// file name and checksum are sealed in the message that refers to the blob.
// Permissions as with the object routes: every member of the space that owns the object may read; whoever may write
// there (owner/admin/editor) may create; only the account that created the blob may upload parts and complete.
import type { FastifyInstance } from 'fastify'
import { BLOB_PART_OVERHEAD, type BlobWire, type SpaceRole } from '@alraune/protocol'
import type { BlobStore } from './blob'
import { HttpError, bodyOf, conflict, forbidden, id, invalid, isoReq, notFound, type RouteContext } from './http'
import type { BlobRow } from './store/types'

const WRITE_ROLES: SpaceRole[] = ['owner', 'admin', 'editor']
const MANAGE_ROLES: SpaceRole[] = ['owner', 'admin']
/** Blob identifier: chosen randomly by the client, at least 16 characters (not guessable, no collisions) */
const BLOB_ID = /^[A-Za-z0-9_-]{16,64}$/
const MAX_PARTS = 10_000
/** incomplete uploads are considered abandoned after this long and are removed */
export const BLOB_STALE_MS = 24 * 60 * 60_000
/** uploaded parts per account and 10 minutes (the app sends 4 MB per part: around 12 GB – only slows down abuse;
 *  also applies in self-hosting with RATE_LIMITS, see docs/SHARING.md "Limits") */
export const BLOB_PART_MAX = 3000

/** Key in blob storage: identifier and part number (the number after the last "_" makes it unique) */
export const partKey = (blobId: string, idx: number): string => `${blobId}_${idx}`

function blobId(v: unknown): string {
  if (typeof v !== 'string' || !BLOB_ID.test(v)) throw invalid('Invalid blob ID')
  return v
}

export interface BlobRoutes {
  /** remove orphaned, never completed uploads (from the server's cleanup cycle) */
  sweep(): Promise<void>
}

export interface BlobDeps {
  blobs: BlobStore
  /** Storage limit for a space (as when appending to the log): bytes 0 = unlimited, error = message of the tier */
  storageQuota(spaceId: string): Promise<{ bytes: number; error: Error | null }>
  /** largest file (plaintext) per tier of the owners of the space (null = no tier limit); error = message of the tier */
  fileMax?(spaceId: string): Promise<{ bytes: number | null; error: Error | null }>
}

export function registerBlobRoutes(app: FastifyInstance, rc: RouteContext, deps: BlobDeps): BlobRoutes {
  const { config, store, now, requireAuth, ctx, rate, objectFor } = rc
  const { blobs, storageQuota } = deps
  const partMax = config.blobPartMaxBytes

  // raw bytes for parts; limit per route (bodyLimit below), not the general JSON limit
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: partMax }, (_req, body, done) => done(null, body))

  const wire = async (b: BlobRow): Promise<BlobWire> => ({
    id: b.id,
    object: b.object_id,
    size: Number(b.size),
    parts: Number(b.parts),
    complete: Boolean(Number(b.complete)),
    uploaded: await store.blobParts(b.id),
    createdAt: isoReq(b.created_at),
  })

  /** Blob including object and effective membership; non-members get 404 (do not learn whether it exists) */
  async function blobFor(raw: string, accountId: string) {
    const b = await store.getBlob(blobId(raw))
    if (!b) throw notFound('File not found')
    try {
      const { o, m } = await objectFor(b.object_id, accountId)
      return { b, o, m }
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) throw notFound('File not found')
      throw e
    }
  }

  function partIdx(raw: string, parts: number): number {
    if (!/^\d{1,5}$/.test(raw)) throw invalid('Invalid part number')
    const n = Number(raw)
    if (n >= parts) throw invalid('Part number is outside the announced range')
    return n
  }

  app.post<{ Params: { id: string } }>('/v1/objects/:id/blobs', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    const { o, m } = await objectFor(id(req.params.id, 'object ID'), c.accountId)
    if (!WRITE_ROLES.includes(m.role)) throw forbidden('Read-only access in this space')
    rate(`blob-new:${c.accountId}`, 300, 10 * 60_000)
    const b = bodyOf(req)
    const bid = blobId(b.id)
    const size = b.size
    const parts = b.parts
    if (!Number.isSafeInteger(size) || (size as number) < 1) throw invalid('"size" must be a positive integer')
    if (!Number.isSafeInteger(parts) || (parts as number) < 1 || (parts as number) > MAX_PARTS) throw invalid(`"parts" must be between 1 and ${MAX_PARTS}`)
    // operator's limit (BLOB_MAX_BYTES, default: none)
    if (config.blobMaxBytes !== null && (size as number) > config.blobMaxBytes)
      throw new HttpError(413, 'limit', `File is too large (at most ${Math.floor(config.blobMaxBytes / 1024 / 1024)} MB)`)
    // tier limit (hosted): smallest limit among the owners of the space, as with storage. The tier states the
    // size of the file itself – so the plaintext is compared (ciphertext without nonce and check value per part), otherwise
    // a file of exactly 100 MB would fail at "up to 100 MB"
    const tierMax = deps.fileMax ? await deps.fileMax(o.space_id) : { bytes: null, error: null }
    const plain = (size as number) - (parts as number) * BLOB_PART_OVERHEAD
    if (tierMax.bytes !== null && plain > tierMax.bytes) throw tierMax.error ?? new HttpError(413, 'limit', 'File is too large for this plan')
    if ((parts as number) * partMax < (size as number)) throw invalid('Too few parts for this size')
    if ((parts as number) > (size as number)) throw invalid('More parts than bytes')
    const quota = await storageQuota(o.space_id)
    const r = await store.createBlob({ id: bid, objectId: o.id, accountId: c.accountId, size: size as number, parts: parts as number, now: now() }, quota.bytes)
    if (r === 'quota' && quota.error) throw quota.error
    if (r === 'quota') throw new HttpError(413, 'limit', 'Storage quota exhausted – the file no longer fits')
    if (r === 'conflict') throw conflict('Blob ID is already taken')
    return reply.status(r === 'created' ? 201 : 200).send(await wire((await store.getBlob(bid))!))
  })

  app.put<{ Params: { id: string; n: string } }>(
    '/v1/blobs/:id/parts/:n',
    { preHandler: requireAuth, bodyLimit: partMax },
    async (req, reply) => {
      const c = ctx(req)
      rate(`blob-part:${c.accountId}`, BLOB_PART_MAX, 10 * 60_000)
      const { b, m } = await blobFor(req.params.id, c.accountId)
      if (!WRITE_ROLES.includes(m.role)) throw forbidden('Read-only access in this space')
      // only whoever created the blob writes parts: nobody else can modify an upload in progress
      if (b.account_id !== c.accountId) throw forbidden('Only the uploading account can send parts')
      if (Number(b.complete)) throw conflict('The file is already complete')
      const n = partIdx(req.params.n, Number(b.parts))
      const body = req.body
      if (!Buffer.isBuffer(body)) throw invalid('Rohbytes erwartet (Content-Type: application/octet-stream)')
      if (body.length === 0) throw invalid('Empty part')
      if (body.length > partMax) throw new HttpError(413, 'limit', 'Part is too large')
      // pre-check without storage access; putBlobPart after writing is authoritative
      if (Number(b.stored) + body.length > Number(b.size) + partMax) throw new HttpError(413, 'limit', 'More data than announced')
      await blobs.put(partKey(b.id, n), new Uint8Array(body.buffer, body.byteOffset, body.length))
      const r = await store.putBlobPart(b.id, n, body.length)
      if (r === 'size') throw new HttpError(413, 'limit', 'More data than announced')
      if (r === 'complete') throw conflict('The file is already complete')
      if (r === 'not_found') throw notFound('File not found')
      return reply.status(204).send()
    },
  )

  app.post<{ Params: { id: string } }>('/v1/blobs/:id/complete', { preHandler: requireAuth }, async (req) => {
    const c = ctx(req)
    const { b, m } = await blobFor(req.params.id, c.accountId)
    if (!WRITE_ROLES.includes(m.role)) throw forbidden('Read-only access in this space')
    if (b.account_id !== c.accountId) throw forbidden('Only the uploading account can complete the file')
    const r = await store.completeBlob(b.id, now())
    if (r === 'missing') throw conflict('Parts are still missing')
    if (r === 'size') throw conflict('The parts do not add up to the announced size')
    if (r === 'not_found') throw notFound('File not found')
    return wire((await store.getBlob(b.id))!)
  })

  app.get<{ Params: { id: string } }>('/v1/blobs/:id', { preHandler: requireAuth }, async (req) => {
    const { b } = await blobFor(req.params.id, ctx(req).accountId)
    return wire(b)
  })

  app.get<{ Params: { id: string; n: string } }>('/v1/blobs/:id/parts/:n', { preHandler: requireAuth }, async (req, reply) => {
    const { b } = await blobFor(req.params.id, ctx(req).accountId)
    if (!Number(b.complete)) throw conflict('The file is still being uploaded')
    const n = partIdx(req.params.n, Number(b.parts))
    const data = await blobs.get(partKey(b.id, n))
    if (!data) {
      req.log.error({ blob: b.id, part: n }, 'Part missing in blob storage')
      throw notFound('Part missing in storage')
    }
    return reply
      .header('content-type', 'application/octet-stream')
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .send(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
  })

  app.delete<{ Params: { id: string } }>('/v1/blobs/:id', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    const { b, m } = await blobFor(req.params.id, c.accountId)
    const mine = b.account_id === c.accountId && WRITE_ROLES.includes(m.role)
    if (!mine && !MANAGE_ROLES.includes(m.role)) throw forbidden('Only the uploading account or the space managers can delete the file')
    await removeBlob(b.id)
    return reply.status(204).send()
  })

  /** Delete management first (afterwards the blob is unreachable), then the parts in storage */
  async function removeBlob(bid: string): Promise<void> {
    const parts = await store.deleteBlob(bid)
    if (!parts) return
    for (const n of parts) await blobs.delete(partKey(bid, n))
  }

  return {
    async sweep() {
      for (const bid of await store.staleBlobs(now() - BLOB_STALE_MS, 50)) {
        try {
          await removeBlob(bid)
        } catch (e) {
          app.log.error({ err: { message: (e as Error).message }, blob: bid }, 'Could not remove orphaned upload')
        }
      }
    },
  }
}
