// Peer-Server für den Gerätewechsel (node:http). Gebunden nur an die eigene Tailscale-IPv4
// (in Tests 127.0.0.1), nie an 0.0.0.0. Jede Anfrage wird per Verifier geprüft (Standard:
// `tailscale whois` → gleicher Login wie dieses Gerät).
//
// Endpunkte (alle unter /leitstand):
//   GET  /hello                         → { app, version, protocol, deviceName }
//   GET  /handoff/lock?projectId=       → Sperr-Info des Projekts auf diesem Gerät
//   POST /handoff/offer                 → { transferId, data, manifest } → fehlende Inhalte (sha256, offset)
//   PUT  /handoff/blob?projectId&sha256&offset   (Header x-chunk-sha256) → Teil einer großen Datei
//   POST /handoff/blobs?projectId       → mehrere kleine Dateien in einem Rutsch
//   POST /handoff/commit                → { projectId, transferId } → einspielen, Threads fortsetzen
//   POST /handoff/request-return        → { projectId } → dieses Gerät schickt das Projekt zurück
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import type { Repo } from '../db/repo'
import { INBOX_PROJECT_ID } from '@shared/types'
import { checkFreeSpace, clearBlobDir, computeMissing, importBundle, planImport, schemaGaps, type ImportResult } from './bundle'
import { formatBytes, sha256File } from './files'
import { CHUNK_SIZE, HANDOFF_PROTOCOL, type BundleData, type ImportPlan, type ManifestEntry, type PeerIdentity, type PeerVerifier, type TargetRoots } from './types'
import { PRODUCT_NAME } from '@shared/brand'
import { ARTIFACT_PREVIEW_PREFIX, type RemoteBridge } from './remote'

export interface PeerServerOptions {
  /** Eigene Tailscale-IPv4 (Tests: 127.0.0.1). */
  host: string
  port: number
  repo: Repo
  dataDir: string
  home: string
  deviceName: string
  verifier: PeerVerifier
  excludeDirs?: string[]
  /** Nach erfolgreichem Import: Threads fortsetzen, Oberfläche informieren. */
  onImported?: (r: ImportResult, from: PeerIdentity, sourceDevice: string) => Promise<void> | void
  /** Gegenstelle möchte ein Projekt zurück, das hier aktiv ist. */
  /** threadIds nur bei Chats ohne Projekt: genau diese zurückschicken. */
  onReturnRequested?: (projectId: string, from: PeerIdentity, threadIds?: string[]) => Promise<void> | void
  onProgress?: (projectId: string, phase: 'transferring' | 'importing' | 'resuming' | 'done' | 'failed', percent: number, detail?: string) => void
  /** Fernsteuerung für die iPhone-App unter /leitstand/remote/… (remote.ts). Ohne: 404. */
  remote?: RemoteBridge
}

export interface PeerServer {
  host: string
  port: number
  close(): Promise<void>
}

interface Offer {
  transferId: string
  data: BundleData
  manifest: ManifestEntry[]
  plan: ImportPlan
  from: PeerIdentity
  sizeBySha: Map<string, number>
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message)
  }
}

const JSON_LIMIT = 512 * 1024 * 1024
/** Aufrufe der iPhone-App sind klein (Texte, IDs). */
const REMOTE_JSON_LIMIT = 256 * 1024
const SHA_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/

export async function startPeerServer(opts: PeerServerOptions): Promise<PeerServer> {
  if (!opts.host || ['0.0.0.0', '::', '::0', '*'].includes(opts.host)) throw new Error('Peer-Server darf nur an eine konkrete Adresse gebunden werden')
  const offers = new Map<string, Offer>()
  const busy = new Set<string>()
  const target: TargetRoots = { home: opts.home, dataDir: opts.dataDir, excludeDirs: opts.excludeDirs }
  const stagingDir = (projectId: string) => join(opts.dataDir, 'handoff', 'incoming', projectId)
  const blobDir = (projectId: string) => join(stagingDir(projectId), 'blobs')

  const getOffer = (projectId: string): Offer => {
    if (!ID_RE.test(projectId)) throw new HttpError(400, 'Ungültige Projekt-ID')
    const o = offers.get(projectId)
    if (o) return o
    // Nach Neustart: gespeichertes Angebot laden (Wiederaufnahme)
    const file = join(stagingDir(projectId), 'offer.json')
    if (!existsSync(file)) throw new HttpError(404, 'Kein Angebot für dieses Projekt')
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Omit<Offer, 'sizeBySha'>
    const offer: Offer = { ...raw, sizeBySha: sizeMap(raw.manifest) }
    offers.set(projectId, offer)
    return offer
  }

  async function route(req: IncomingMessage, res: ServerResponse, who: PeerIdentity): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://peer')
    const p = url.pathname
    const m = req.method ?? 'GET'

    if (m === 'GET' && p === '/leitstand/hello') return send(res, 200, { app: 'leitstand', version: HANDOFF_PROTOCOL, protocol: HANDOFF_PROTOCOL, deviceName: opts.deviceName })

    if (p.startsWith('/leitstand/remote/')) {
      if (!opts.remote) throw new HttpError(404, 'Fernsteuerung ist auf diesem Gerät aus')
      const r = await opts.remote.handle(m, p, url.searchParams, () => readJson(req, REMOTE_JSON_LIMIT), who)
      return send(res, r.status, r.body)
    }

    if (m === 'GET' && p === '/leitstand/handoff/lock') {
      const id = url.searchParams.get('projectId') ?? ''
      const pr = opts.repo.getProject(id)
      return send(res, 200, { projectId: id, exists: !!pr, lockedByDevice: pr?.lockedByDevice ?? null, lockedAt: pr?.lockedAt ?? null, updatedAt: pr?.updatedAt ?? null })
    }

    if (m === 'POST' && p === '/leitstand/handoff/offer') {
      const body = (await readJson(req)) as { transferId?: string; data?: BundleData; manifest?: ManifestEntry[] }
      const data = body.data
      const manifest = body.manifest
      if (!data || !Array.isArray(manifest) || !body.transferId || !ID_RE.test(data.projectId)) throw new HttpError(400, 'Angebot unvollständig')
      if (busy.has(data.projectId)) throw new HttpError(409, 'Für dieses Projekt läuft gerade ein Import')
      // Ablehnungen auch hier melden: nach einer eigenen Rückhol-Anfrage wartet die Oberfläche sonst ewig
      const refuse = (err: HttpError): never => {
        opts.onProgress?.(data.projectId, 'failed', 0, err.message)
        throw err
      }
      try {
        checkConflict(opts.repo, data)
      } catch (err) {
        if (err instanceof HttpError) refuse(err)
        throw err
      }
      const gaps = schemaGaps(opts.repo, data)
      if (gaps.length)
        refuse(new HttpError(
          409,
          `${PRODUCT_NAME} auf ${opts.deviceName} ist älter als auf ${data.sourceDevice} und kann nicht alles speichern (${gaps.slice(0, 6).join(', ')}${gaps.length > 6 ? ' …' : ''}). Bitte ${PRODUCT_NAME} hier zuerst aktualisieren.`,
          { schemaGaps: gaps }
        ))
      // Gleiches Projekt schon angeboten (Abbruch/Wiederaufnahme): Zielpfade beibehalten.
      let previous: Offer | null = null
      try {
        previous = getOffer(data.projectId)
      } catch {
        previous = null
      }
      const fresh = planImport(data, target, opts.repo)
      // Chats ohne Projekt: nur dieselbe Auswahl darf den alten Plan erben (Schlüssel claude-N, att-N … zählen je Auswahl)
      const sameScope = JSON.stringify([...(previous?.data.threadScope ?? [])].sort()) === JSON.stringify([...(data.threadScope ?? [])].sort())
      const plan = previous && sameScope && previous.data.source.projectPath === data.source.projectPath ? previous.plan : fresh
      mkdirSync(blobDir(data.projectId), { recursive: true })
      const offer: Offer = { transferId: body.transferId, data, manifest, plan, from: who, sizeBySha: sizeMap(manifest) }
      const missing = await computeMissing(manifest, plan, blobDir(data.projectId))
      const missingBytes = missing.reduce((s, x) => s + x.size - x.offset, 0)
      const space = checkFreeSpace(plan, opts.dataDir, missingBytes)
      if (!space.ok)
        refuse(new HttpError(
          507,
          `Zu wenig Platz auf ${opts.deviceName}: gebraucht ${formatBytes(space.needed)} (inkl. Reserve), frei ${formatBytes(space.free)}. Platz schaffen und erneut versuchen.`,
          { needed: space.needed, free: space.free }
        ))
      offers.set(data.projectId, offer)
      writeFileSync(join(stagingDir(data.projectId), 'offer.json'), JSON.stringify({ transferId: offer.transferId, data, manifest, plan, from: who }))
      opts.onProgress?.(data.projectId, 'transferring', 0, `Empfange von ${data.sourceDevice}`)
      return send(res, 200, {
        missing,
        totalBytes: manifest.reduce((s, e) => s + (e.type === 'file' ? e.size : 0), 0),
        missingBytes,
        projectPath: plan.projectPath
      })
    }

    if (m === 'PUT' && p === '/leitstand/handoff/blob') {
      const offer = getOffer(url.searchParams.get('projectId') ?? '')
      const sha = url.searchParams.get('sha256') ?? ''
      const offset = Number(url.searchParams.get('offset'))
      const size = offer.sizeBySha.get(sha)
      if (!SHA_RE.test(sha) || size === undefined || !Number.isInteger(offset) || offset < 0) throw new HttpError(400, 'Ungültiger Teil')
      const chunk = await readBody(req, CHUNK_SIZE + 1024 * 1024)
      if (createHash('sha256').update(chunk).digest('hex') !== String(req.headers['x-chunk-sha256'] ?? '')) throw new HttpError(422, 'Prüfsumme des Teils stimmt nicht')
      const dir = blobDir(offer.data.projectId)
      const final = join(dir, sha)
      if (existsSync(final)) return send(res, 200, { received: size, complete: true })
      const part = join(dir, `${sha}.part`)
      const have = existsSync(part) ? statSync(part).size : 0
      if (offset !== have) throw new HttpError(409, 'Versatz passt nicht', { offset: have })
      if (offset + chunk.length > size) throw new HttpError(422, 'Teil zu groß')
      appendFileSync(part, chunk)
      const now = offset + chunk.length
      if (now < size) return send(res, 200, { received: now, complete: false })
      if ((await sha256File(part)) !== sha) {
        rmSync(part, { force: true })
        throw new HttpError(422, 'Prüfsumme der Datei stimmt nicht – Datei wird neu angefordert')
      }
      renameSync(part, final)
      return send(res, 200, { received: size, complete: true })
    }

    if (m === 'POST' && p === '/leitstand/handoff/blobs') {
      const offer = getOffer(url.searchParams.get('projectId') ?? '')
      const buf = await readBody(req, CHUNK_SIZE * 2)
      if (buf.length < 4) throw new HttpError(400, 'Leerer Stapel')
      const idxLen = buf.readUInt32BE(0)
      const index = JSON.parse(buf.subarray(4, 4 + idxLen).toString('utf8')) as { sha256: string; size: number }[]
      let pos = 4 + idxLen
      const dir = blobDir(offer.data.projectId)
      for (const it of index) {
        if (!SHA_RE.test(it.sha256) || offer.sizeBySha.get(it.sha256) !== it.size) throw new HttpError(400, 'Unbekannter Inhalt im Stapel')
        const content = buf.subarray(pos, pos + it.size)
        pos += it.size
        if (content.length !== it.size || createHash('sha256').update(content).digest('hex') !== it.sha256) throw new HttpError(422, 'Prüfsumme stimmt nicht')
        const tmp = join(dir, `${it.sha256}.tmp`)
        writeFileSync(tmp, content)
        renameSync(tmp, join(dir, it.sha256))
      }
      return send(res, 200, { stored: index.length })
    }

    if (m === 'POST' && p === '/leitstand/handoff/commit') {
      const body = (await readJson(req)) as { projectId?: string; transferId?: string }
      const offer = getOffer(body.projectId ?? '')
      if (offer.transferId !== body.transferId) throw new HttpError(409, 'Übertragung passt nicht zum Angebot')
      const pid = offer.data.projectId
      if (busy.has(pid)) throw new HttpError(409, 'Import läuft bereits')
      busy.add(pid)
      try {
        checkConflict(opts.repo, offer.data)
        opts.onProgress?.(pid, 'importing', 92, 'Arbeitsstand wird eingespielt')
        const result = await importBundle({ data: offer.data, manifest: offer.manifest, blobDir: blobDir(pid), plan: offer.plan }, target, opts.repo)
        offers.delete(pid)
        clearBlobDir(stagingDir(pid))
        opts.onProgress?.(pid, 'resuming', 97, 'Threads werden fortgesetzt')
        await opts.onImported?.(result, who, offer.data.sourceDevice)
        opts.onProgress?.(pid, 'done', 100, `Von ${offer.data.sourceDevice} übernommen`)
        return send(res, 200, { ok: true, projectPath: result.projectPath, resumed: result.resumeThreadIds, warnings: result.warnings, written: result.written, kept: result.kept, deleted: result.deleted })
      } catch (err) {
        opts.onProgress?.(pid, 'failed', 0, (err as Error).message)
        throw err
      } finally {
        busy.delete(pid)
      }
    }

    if (m === 'POST' && p === '/leitstand/handoff/request-return') {
      const body = (await readJson(req)) as { projectId?: string; threadIds?: unknown }
      const pr = opts.repo.getProject(body.projectId ?? '')
      if (!pr) throw new HttpError(404, 'Projekt ist auf diesem Gerät nicht vorhanden')
      if (pr.lockedByDevice) throw new HttpError(409, `Projekt ist hier gesperrt (läuft auf ${pr.lockedByDevice})`)
      let threadIds: string[] | undefined
      if (body.threadIds !== undefined || pr.id === INBOX_PROJECT_ID) {
        if (pr.id !== INBOX_PROJECT_ID || !Array.isArray(body.threadIds) || !body.threadIds.length || body.threadIds.some((id) => typeof id !== 'string'))
          throw new HttpError(400, 'Chats ohne Projekt nur einzeln zurückholen')
        threadIds = body.threadIds as string[]
        for (const id of threadIds) {
          const t = opts.repo.getThread(id)
          if (!t || t.projectId !== INBOX_PROJECT_ID) throw new HttpError(404, 'Chat ist auf diesem Gerät nicht vorhanden')
          if (t.lockedByDevice) throw new HttpError(409, `Chat ist hier gesperrt (läuft auf ${t.lockedByDevice})`)
        }
      }
      if (!opts.onReturnRequested) throw new HttpError(501, 'Zurückholen wird hier nicht unterstützt')
      void Promise.resolve(opts.onReturnRequested(pr.id, who, threadIds)).catch((err) => console.error('[handoff] Rückgabe fehlgeschlagen:', err))
      return send(res, 202, { accepted: true })
    }

    throw new HttpError(404, 'Unbekannter Endpunkt')
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        // Artefakt-Vorschau der iPhone-App: die WebView setzt keinen Header, dafür gilt ein kurzlebiges Token (remote.ts)
        const preview = req.method === 'GET' && !!opts.remote && (req.url ?? '').startsWith(ARTIFACT_PREVIEW_PREFIX)
        // Browser-Anfragen (CSRF aus einer Webseite im Tailnet) abweisen
        if (!preview && (req.headers.origin || req.headers['x-leitstand'] !== '1')) throw new HttpError(403, 'Nicht erlaubt')
        const who = await opts.verifier(req.socket.remoteAddress ?? '')
        if (!who) throw new HttpError(403, 'Gegenstelle gehört nicht zu deinem Tailscale-Konto')
        if (preview && opts.remote) {
          const r = await opts.remote.artifact(new URL(req.url ?? '/', 'http://peer').pathname, who)
          res.writeHead(r.status, { ...r.headers, 'content-length': Buffer.byteLength(r.body) })
          res.end(r.body)
          return
        }
        await route(req, res, who)
      } catch (err) {
        const e = err instanceof HttpError ? err : new HttpError(500, (err as Error).message)
        if (!res.headersSent) send(res, e.status, { error: e.message, ...e.extra })
        else res.destroy()
        req.resume()
      }
    })()
  })
  server.requestTimeout = 15 * 60_000
  await new Promise<void>((res, rej) => {
    server.once('error', rej)
    server.listen(opts.port, opts.host, () => {
      server.off('error', rej)
      res()
    })
  })
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : opts.port
  return {
    host: opts.host,
    port,
    close: () => new Promise<void>((res) => {
      server.closeAllConnections?.()
      server.close(() => res())
    })
  }
}

/** Ziel lehnt ab, wenn es das Projekt selbst ungesperrt aktiv hat und sein Stand neuer ist. */
export function checkConflict(repo: Repo, data: BundleData): void {
  if (data.threadScope) {
    // Chats ohne Projekt: je Chat prüfen; einer, der hier aktiv und neuer ist (oder inzwischen in einem Projekt), gewinnt
    for (const row of data.tables.threads ?? []) {
      const local = repo.getThread(String(row.id))
      if (!local) continue
      if (local.projectId !== INBOX_PROJECT_ID)
        throw new HttpError(409, `Konflikt: „${local.title}“ liegt auf diesem Gerät inzwischen in einem Projekt.`, { conflict: true })
      if (!local.lockedByDevice && String(local.updatedAt) > String(row.updated_at ?? ''))
        throw new HttpError(409, `Konflikt: „${local.title}“ ist auf dem Zielgerät aktiv und dort neuer. Erst dort abgeben oder zurückholen.`, { conflict: true })
    }
    return
  }
  const local = repo.getProject(data.projectId)
  const incoming = data.tables.projects?.[0]
  if (!local || local.lockedByDevice || !incoming) return
  if (String(local.updatedAt) > String(incoming.updated_at ?? '')) {
    throw new HttpError(409, 'Konflikt: Das Projekt ist auf dem Zielgerät aktiv und dort neuer als der gesendete Stand. Erst dort abgeben oder zurückholen.', { conflict: true })
  }
}

function sizeMap(manifest: ManifestEntry[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const e of manifest) if (e.type === 'file') m.set(e.sha256, e.size)
  return m
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(s) })
  res.end(s)
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((res, rej) => {
    const parts: Buffer[] = []
    let n = 0
    req.on('data', (c: Buffer) => {
      n += c.length
      if (n > limit) {
        rej(new HttpError(413, 'Anfrage zu groß'))
        req.destroy()
        return
      }
      parts.push(c)
    })
    req.on('end', () => res(Buffer.concat(parts)))
    req.on('error', rej)
    req.on('aborted', () => rej(new HttpError(400, 'Übertragung abgebrochen')))
  })
}

async function readJson(req: IncomingMessage, limit = JSON_LIMIT): Promise<unknown> {
  const b = await readBody(req, limit)
  try {
    return JSON.parse(b.toString('utf8'))
  } catch {
    throw new HttpError(400, 'Ungültiges JSON')
  }
}

export const newTransferId = (): string => randomUUID().replace(/-/g, '')
