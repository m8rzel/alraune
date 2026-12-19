// Große Dateien (verschlüsselte Anhänge) in Teilen: Verwaltung in der Datenbank, Inhalt im Blob-Speicher (Ordner oder S3).
// Vertrag: packages/protocol/src/wire.ts (Abschnitt „Große Dateien“). Der Server sieht nur Chiffrat in Teilen; Schlüssel,
// Dateiname und Prüfsumme stehen verschlossen in der Nachricht, die auf den Blob verweist.
// Rechte wie bei den Objekt-Routen: Lesen darf jedes Mitglied des Bereichs, dem das Objekt gehört; Anlegen darf, wer dort
// schreiben darf (owner/admin/editor); Teile hochladen und abschließen nur das Konto, das den Blob angelegt hat.
import type { FastifyInstance } from 'fastify'
import { BLOB_PART_OVERHEAD, type BlobWire, type SpaceRole } from '@alraune/protocol'
import type { BlobStore } from './blob'
import { HttpError, bodyOf, conflict, forbidden, id, invalid, isoReq, notFound, type RouteContext } from './http'
import type { BlobRow } from './store/types'

const WRITE_ROLES: SpaceRole[] = ['owner', 'admin', 'editor']
const MANAGE_ROLES: SpaceRole[] = ['owner', 'admin']
/** Blob-Kennung: vom Client zufällig gewählt, mindestens 16 Zeichen (nicht erratbar, keine Kollisionen) */
const BLOB_ID = /^[A-Za-z0-9_-]{16,64}$/
const MAX_PARTS = 10_000
/** nicht abgeschlossene Uploads gelten nach so langer Zeit als aufgegeben und werden entfernt */
export const BLOB_STALE_MS = 24 * 60 * 60_000
/** hochgeladene Teile je Konto und 10 Minuten (die App schickt 4 MB je Teil: rund 12 GB – bremst nur Missbrauch;
 *  gilt mit RATE_LIMITS auch im Selbstbetrieb, siehe docs/TEILEN.md „Grenzen“) */
export const BLOB_PART_MAX = 3000

/** Schlüssel im Blob-Speicher: Kennung und Teilnummer (die Nummer hinter dem letzten „_“ macht ihn eindeutig) */
export const partKey = (blobId: string, idx: number): string => `${blobId}_${idx}`

function blobId(v: unknown): string {
  if (typeof v !== 'string' || !BLOB_ID.test(v)) throw invalid('Ungültige Blob-ID')
  return v
}

export interface BlobRoutes {
  /** verwaiste, nie abgeschlossene Uploads entfernen (aus dem Aufräum-Takt des Servers) */
  sweep(): Promise<void>
}

export interface BlobDeps {
  blobs: BlobStore
  /** Speichergrenze für einen Bereich (wie beim Anhängen ans Log): bytes 0 = unbegrenzt, error = Meldung der Stufe */
  storageQuota(spaceId: string): Promise<{ bytes: number; error: Error | null }>
  /** größte Datei (Klartext) je Stufe der Besitzer des Bereichs (null = keine Stufen-Grenze); error = Meldung der Stufe */
  fileMax?(spaceId: string): Promise<{ bytes: number | null; error: Error | null }>
}

export function registerBlobRoutes(app: FastifyInstance, rc: RouteContext, deps: BlobDeps): BlobRoutes {
  const { config, store, now, requireAuth, ctx, rate, objectFor } = rc
  const { blobs, storageQuota } = deps
  const partMax = config.blobPartMaxBytes

  // Rohbytes für Teile; Grenze je Route (bodyLimit unten), nicht die allgemeine JSON-Grenze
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

  /** Blob samt Objekt und wirksamer Mitgliedschaft; Nicht-Mitglieder bekommen 404 (erfahren nicht, ob es ihn gibt) */
  async function blobFor(raw: string, accountId: string) {
    const b = await store.getBlob(blobId(raw))
    if (!b) throw notFound('Datei nicht gefunden')
    try {
      const { o, m } = await objectFor(b.object_id, accountId)
      return { b, o, m }
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) throw notFound('Datei nicht gefunden')
      throw e
    }
  }

  function partIdx(raw: string, parts: number): number {
    if (!/^\d{1,5}$/.test(raw)) throw invalid('Ungültige Teilnummer')
    const n = Number(raw)
    if (n >= parts) throw invalid('Teilnummer liegt außerhalb der Ankündigung')
    return n
  }

  app.post<{ Params: { id: string } }>('/v1/objects/:id/blobs', { preHandler: requireAuth }, async (req, reply) => {
    const c = ctx(req)
    const { o, m } = await objectFor(id(req.params.id, 'Objekt-ID'), c.accountId)
    if (!WRITE_ROLES.includes(m.role)) throw forbidden('Nur Lesezugriff in diesem Bereich')
    rate(`blob-new:${c.accountId}`, 300, 10 * 60_000)
    const b = bodyOf(req)
    const bid = blobId(b.id)
    const size = b.size
    const parts = b.parts
    if (!Number.isSafeInteger(size) || (size as number) < 1) throw invalid('„size“ muss eine positive ganze Zahl sein')
    if (!Number.isSafeInteger(parts) || (parts as number) < 1 || (parts as number) > MAX_PARTS) throw invalid(`„parts“ muss zwischen 1 und ${MAX_PARTS} liegen`)
    // Grenze des Betreibers (BLOB_MAX_BYTES, Standard: keine)
    if (config.blobMaxBytes !== null && (size as number) > config.blobMaxBytes)
      throw new HttpError(413, 'limit', `Datei ist zu groß (höchstens ${Math.floor(config.blobMaxBytes / 1024 / 1024)} MB)`)
    // Grenze der Stufe (gehostet): kleinste Grenze unter den Besitzern des Bereichs, wie beim Speicher. Die Stufe nennt die
    // Größe der Datei selbst – verglichen wird daher der Klartext (Chiffrat ohne Nonce und Prüfwert je Teil), sonst fiele
    // eine Datei von genau 100 MB bei „bis 100 MB“ durch
    const tierMax = deps.fileMax ? await deps.fileMax(o.space_id) : { bytes: null, error: null }
    const plain = (size as number) - (parts as number) * BLOB_PART_OVERHEAD
    if (tierMax.bytes !== null && plain > tierMax.bytes) throw tierMax.error ?? new HttpError(413, 'limit', 'Datei ist zu groß für diese Stufe')
    if ((parts as number) * partMax < (size as number)) throw invalid('Zu wenige Teile für diese Größe')
    if ((parts as number) > (size as number)) throw invalid('Mehr Teile als Bytes')
    const quota = await storageQuota(o.space_id)
    const r = await store.createBlob({ id: bid, objectId: o.id, accountId: c.accountId, size: size as number, parts: parts as number, now: now() }, quota.bytes)
    if (r === 'quota' && quota.error) throw quota.error
    if (r === 'quota') throw new HttpError(413, 'limit', 'Speicherkontingent ist erschöpft – die Datei passt nicht mehr hinein')
    if (r === 'conflict') throw conflict('Blob-ID ist schon vergeben')
    return reply.status(r === 'created' ? 201 : 200).send(await wire((await store.getBlob(bid))!))
  })

  app.put<{ Params: { id: string; n: string } }>(
    '/v1/blobs/:id/parts/:n',
    { preHandler: requireAuth, bodyLimit: partMax },
    async (req, reply) => {
      const c = ctx(req)
      rate(`blob-part:${c.accountId}`, BLOB_PART_MAX, 10 * 60_000)
      const { b, m } = await blobFor(req.params.id, c.accountId)
      if (!WRITE_ROLES.includes(m.role)) throw forbidden('Nur Lesezugriff in diesem Bereich')
      // Teile schreibt nur, wer den Blob angelegt hat: niemand sonst kann einen laufenden Upload verändern
      if (b.account_id !== c.accountId) throw forbidden('Nur das hochladende Konto kann Teile senden')
      if (Number(b.complete)) throw conflict('Die Datei ist schon abgeschlossen')
      const n = partIdx(req.params.n, Number(b.parts))
      const body = req.body
      if (!Buffer.isBuffer(body)) throw invalid('Rohbytes erwartet (Content-Type: application/octet-stream)')
      if (body.length === 0) throw invalid('Leeres Teil')
      if (body.length > partMax) throw new HttpError(413, 'limit', 'Teil ist zu groß')
      // Vorprüfung ohne Speicherzugriff; maßgeblich ist putBlobPart nach dem Schreiben
      if (Number(b.stored) + body.length > Number(b.size) + partMax) throw new HttpError(413, 'limit', 'Mehr Daten als angekündigt')
      await blobs.put(partKey(b.id, n), new Uint8Array(body.buffer, body.byteOffset, body.length))
      const r = await store.putBlobPart(b.id, n, body.length)
      if (r === 'size') throw new HttpError(413, 'limit', 'Mehr Daten als angekündigt')
      if (r === 'complete') throw conflict('Die Datei ist schon abgeschlossen')
      if (r === 'not_found') throw notFound('Datei nicht gefunden')
      return reply.status(204).send()
    },
  )

  app.post<{ Params: { id: string } }>('/v1/blobs/:id/complete', { preHandler: requireAuth }, async (req) => {
    const c = ctx(req)
    const { b, m } = await blobFor(req.params.id, c.accountId)
    if (!WRITE_ROLES.includes(m.role)) throw forbidden('Nur Lesezugriff in diesem Bereich')
    if (b.account_id !== c.accountId) throw forbidden('Nur das hochladende Konto kann die Datei abschließen')
    const r = await store.completeBlob(b.id, now())
    if (r === 'missing') throw conflict('Es fehlen noch Teile')
    if (r === 'size') throw conflict('Die Teile ergeben nicht die angekündigte Größe')
    if (r === 'not_found') throw notFound('Datei nicht gefunden')
    return wire((await store.getBlob(b.id))!)
  })

  app.get<{ Params: { id: string } }>('/v1/blobs/:id', { preHandler: requireAuth }, async (req) => {
    const { b } = await blobFor(req.params.id, ctx(req).accountId)
    return wire(b)
  })

  app.get<{ Params: { id: string; n: string } }>('/v1/blobs/:id/parts/:n', { preHandler: requireAuth }, async (req, reply) => {
    const { b } = await blobFor(req.params.id, ctx(req).accountId)
    if (!Number(b.complete)) throw conflict('Die Datei wird noch hochgeladen')
    const n = partIdx(req.params.n, Number(b.parts))
    const data = await blobs.get(partKey(b.id, n))
    if (!data) {
      req.log.error({ blob: b.id, part: n }, 'Teil fehlt im Blob-Speicher')
      throw notFound('Teil fehlt im Speicher')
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
    if (!mine && !MANAGE_ROLES.includes(m.role)) throw forbidden('Nur das hochladende Konto oder die Verwaltung des Bereichs kann die Datei löschen')
    await removeBlob(b.id)
    return reply.status(204).send()
  })

  /** Verwaltung zuerst löschen (danach ist der Blob unerreichbar), dann die Teile im Speicher */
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
          app.log.error({ err: { message: (e as Error).message }, blob: bid }, 'Verwaisten Upload nicht entfernt')
        }
      }
    },
  }
}
