// Peer server for the device handoff (node:http). Bound only to our own Tailscale IPv4
// (127.0.0.1 in tests), never to 0.0.0.0. Every request is checked by the verifier (default:
// `tailscale whois` → same login as this device).
//
// Endpoints (all under /leitstand):
//   GET  /hello                         → { app, version, protocol, deviceName, features, key }
//   POST /connectors/add                → { sealed } → add it here with its keys, paired computers only (connector-share.ts)
//   POST /connectors/ask                → { sealed } → which connectors are here, or hand over one chosen there; paired computers only
//   GET  /handoff/lock?projectId=       → lock info of the project on this device
//   POST /handoff/check                 → { data } (folders only) → what changed here since the last handoff (changes.ts)
//   POST /handoff/offer                 → { transferId, data, manifest } → missing contents (sha256, offset)
//   PUT  /handoff/blob?projectId&sha256&offset   (header x-chunk-sha256) → part of a large file
//   POST /handoff/blobs?projectId       → several small files in one go
//   POST /handoff/commit                → { projectId, transferId } → apply, resume threads
//   POST /handoff/request-return        → { projectId } → this device sends the project back
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { pipeline } from 'node:stream'
import type { Repo } from '../db/repo'
import { INBOX_PROJECT_ID } from '@shared/types'
import { checkFreeSpace, clearBlobDir, computeMissing, importBundle, planImport, schemaGaps, targetPathOf, type ImportResult } from './bundle'
import { currentRefs, HandoffChangesError, lostByManifest, saveBaseline, scanTarget, setAside, type ReplaceOrder, type TargetScan, type TargetState } from './changes'
import { formatBytes, sha256File } from './files'
import { CHUNK_SIZE, HANDOFF_PROTOCOL, type BundleData, type ImportPlan, type ManifestEntry, type PeerIdentity, type PeerVerifier, type TargetRoots } from './types'
import { PRODUCT_NAME } from '@shared/brand'
import { ARTIFACT_PREVIEW_PREFIX, MEDIA_PREFIX, type RemoteBridge } from './remote'
import { SIM_STREAM_PREFIX } from '../simulator/remote'
import { CONNECTOR_ADD_PATH, CONNECTOR_ASK_PATH, CONNECTOR_JSON_LIMIT, helloPart, type ConnectorReceiver } from './connector-share'
import { t, tn } from '@shared/i18n'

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
  /** Default folder for projects, read per offer (can change while the server runs). */
  projectsDir?: () => string | null
  /** After a successful import: resume threads, inform the UI. */
  onImported?: (r: ImportResult, from: PeerIdentity, sourceDevice: string) => Promise<void> | void
  /** The peer wants a project back that is active here. */
  /** threadIds only for chats without a project: send back exactly these. */
  /** replace: confirmed over there. onChecked: call as soon as nothing speaks against it; only then the other device gets its answer. */
  onReturnRequested?: (projectId: string, from: PeerIdentity, threadIds: string[] | undefined, opts: { replace?: string[]; onChecked: () => void }) => Promise<void> | void
  /** retry: with 'failed', the source starts over once by itself (startHandoff, movedOn) */
  onProgress?: (projectId: string, phase: 'transferring' | 'importing' | 'resuming' | 'done' | 'failed', percent: number, detail?: string, retry?: boolean) => void
  /** Remote control for the iPhone app under /leitstand/remote/… (remote.ts). Without it: 404. */
  remote?: RemoteBridge
  /** Add a connector from another own computer. Without it: not offered. */
  connectors?: ConnectorReceiver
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
  /** State of this device the source has checked (missing: older version, it can't ask) */
  state?: string
  /** Confirmed by the user: replace, after a backup */
  replace?: ReplaceOrder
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
/** Calls from the iPhone app are small (texts, IDs). */
const REMOTE_JSON_LIMIT = 256 * 1024
const SHA_RE = /^[0-9a-f]{64}$/
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/

export async function startPeerServer(opts: PeerServerOptions): Promise<PeerServer> {
  if (!opts.host || ['0.0.0.0', '::', '::0', '*'].includes(opts.host)) throw new Error('Peer server may only be bound to a specific address')
  const offers = new Map<string, Offer>()
  const busy = new Set<string>()
  const target: TargetRoots = { home: opts.home, dataDir: opts.dataDir, excludeDirs: opts.excludeDirs }
  const stagingDir = (projectId: string) => join(opts.dataDir, 'handoff', 'incoming', projectId)
  const blobDir = (projectId: string) => join(stagingDir(projectId), 'blobs')

  const getOffer = (projectId: string): Offer => {
    if (!ID_RE.test(projectId)) throw new HttpError(400, t('Invalid project ID'))
    const o = offers.get(projectId)
    if (o) return o
    // After a restart: load the stored offer (resumption)
    const file = join(stagingDir(projectId), 'offer.json')
    if (!existsSync(file)) throw new HttpError(404, t('No offer for this project'))
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Omit<Offer, 'sizeBySha'>
    const offer: Offer = { ...raw, sizeBySha: sizeMap(raw.manifest) }
    offers.set(projectId, offer)
    return offer
  }

  /** Same project already offered (abort/resumption): keep the target paths. */
  const choosePlan = (data: BundleData): ImportPlan => {
    let previous: Offer | null = null
    try {
      previous = getOffer(data.projectId)
    } catch {
      previous = null
    }
    const fresh = planImport(data, { ...target, projectsDir: opts.projectsDir?.() }, opts.repo)
    // Chats without a project: only the same selection may inherit the old plan (keys claude-N, att-N … count per selection)
    const sameScope = JSON.stringify([...(previous?.data.threadScope ?? [])].sort()) === JSON.stringify([...(data.threadScope ?? [])].sort())
    // Nothing written there yet: plan anew, so a default folder chosen in the meantime applies (received contents are kept)
    const started = !!previous && (!!data.threadScope || existsSync(previous.plan.projectPath))
    return previous && started && sameScope && previous.data.source.projectPath === data.source.projectPath ? previous.plan : fresh
  }

  /** Nothing here may be replaced that the source has not seen. */
  const guard = async (o: Pick<Offer, 'data' | 'manifest' | 'plan' | 'state'>): Promise<TargetScan> => {
    const scan = await scanTarget(opts.repo, opts.dataDir, o.data, o.plan, opts.excludeDirs)
    if (o.state !== undefined) {
      if (o.state !== scan.state) throw new HttpError(409, t('Something changed on {device} in the meantime. Nothing was replaced, please try again.', { device: opts.deviceName }), { movedOn: true })
      return scan
    }
    const lost = lostByManifest(scan, o.manifest)
    if (lost.files.length || lost.refs.length)
      throw new HttpError(409, t('There are changes on {device} that would be replaced. {source} has an older version that can’t ask about it. Please update {product} there and try again.', { device: opts.deviceName, source: o.data.sourceDevice, product: PRODUCT_NAME }))
    return scan
  }

  async function route(req: IncomingMessage, res: ServerResponse, who: PeerIdentity): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://peer')
    const p = url.pathname
    const m = req.method ?? 'GET'

    if (m === 'GET' && p === '/leitstand/hello') return send(res, 200, { app: 'leitstand', version: HANDOFF_PROTOCOL, protocol: HANDOFF_PROTOCOL, deviceName: opts.deviceName, checksChanges: true, ...(await helloPart(opts.connectors)) })

    if (m === 'POST' && (p === CONNECTOR_ADD_PATH || p === CONNECTOR_ASK_PATH) && opts.connectors) {
      const body = (await readJson(req, CONNECTOR_JSON_LIMIT)) as { sealed?: unknown } | null
      const answer = await opts.connectors.receive(body?.sealed, who, p === CONNECTOR_ASK_PATH)
      // Not the computer this one is paired with
      return answer === null ? send(res, 409, {}) : send(res, 200, { answer })
    }

    if (p.startsWith('/leitstand/remote/')) {
      if (!opts.remote) throw new HttpError(404, t('Remote control is off on this device'))
      const r = await opts.remote.handle(m, p, url.searchParams, () => readJson(req, REMOTE_JSON_LIMIT), who)
      return send(res, r.status, r.body)
    }

    if (m === 'GET' && p === '/leitstand/handoff/lock') {
      const id = url.searchParams.get('projectId') ?? ''
      const pr = opts.repo.getProject(id)
      return send(res, 200, { projectId: id, exists: !!pr, lockedByDevice: pr?.lockedByDevice ?? null, lockedAt: pr?.lockedAt ?? null, updatedAt: pr?.updatedAt ?? null })
    }

    if (m === 'POST' && p === '/leitstand/handoff/check') {
      const { data } = (await readJson(req)) as { data?: BundleData }
      if (!data || !ID_RE.test(data.projectId)) throw new HttpError(400, t('Offer incomplete'))
      const { state, files, refs, freeBytes } = await scanTarget(opts.repo, opts.dataDir, data, choosePlan(data), opts.excludeDirs)
      return send(res, 200, { state, files, refs, freeBytes } satisfies TargetState)
    }

    if (m === 'POST' && p === '/leitstand/handoff/offer') {
      const body = (await readJson(req)) as { transferId?: string; data?: BundleData; manifest?: ManifestEntry[]; state?: string; replace?: ReplaceOrder }
      const data = body.data
      const manifest = body.manifest
      if (!data || !Array.isArray(manifest) || !body.transferId || !ID_RE.test(data.projectId)) throw new HttpError(400, t('Offer incomplete'))
      if (busy.has(data.projectId)) throw new HttpError(409, t('An import is running for this project right now'))
      // Report rejections here too: after our own return request the UI would otherwise wait forever
      const refuse = (err: HttpError): never => {
        opts.onProgress?.(data.projectId, 'failed', 0, err.message, !!err.extra.movedOn)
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
          t('{product} on {device} is older than on {source} and can’t store everything ({gaps}). Please update {product} here first.', { product: PRODUCT_NAME, device: opts.deviceName, source: data.sourceDevice, gaps: `${gaps.slice(0, 6).join(', ')}${gaps.length > 6 ? ' …' : ''}` }),
          { schemaGaps: gaps }
        ))
      const plan = choosePlan(data)
      const { state, replace } = body
      await guard({ data, manifest, plan, state }).catch((err: unknown) => (err instanceof HttpError ? refuse(err) : Promise.reject(err)))
      mkdirSync(blobDir(data.projectId), { recursive: true })
      const offer: Offer = { transferId: body.transferId, data, manifest, plan, from: who, state, replace, sizeBySha: sizeMap(manifest) }
      const missing = await computeMissing(manifest, plan, blobDir(data.projectId))
      const missingBytes = missing.reduce((s, x) => s + x.size - x.offset, 0)
      const space = checkFreeSpace(plan, opts.dataDir, missingBytes)
      if (!space.ok)
        refuse(new HttpError(
          507,
          t('Not enough space on {device}: {needed} needed (including reserve), {free} free. Free up space and try again.', { device: opts.deviceName, needed: formatBytes(space.needed), free: formatBytes(space.free) }),
          { needed: space.needed, free: space.free }
        ))
      offers.set(data.projectId, offer)
      writeFileSync(join(stagingDir(data.projectId), 'offer.json'), JSON.stringify({ transferId: offer.transferId, data, manifest, plan, from: who, state, replace }))
      opts.onProgress?.(data.projectId, 'transferring', 0, t('Receiving from {device}', { device: data.sourceDevice }))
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
      if (!SHA_RE.test(sha) || size === undefined || !Number.isInteger(offset) || offset < 0) throw new HttpError(400, t('Invalid chunk'))
      const chunk = await readBody(req, CHUNK_SIZE + 1024 * 1024)
      if (createHash('sha256').update(chunk).digest('hex') !== String(req.headers['x-chunk-sha256'] ?? '')) throw new HttpError(422, t('Chunk checksum doesn’t match'))
      const dir = blobDir(offer.data.projectId)
      const final = join(dir, sha)
      if (existsSync(final)) return send(res, 200, { received: size, complete: true })
      const part = join(dir, `${sha}.part`)
      const have = existsSync(part) ? statSync(part).size : 0
      if (offset !== have) throw new HttpError(409, t('Offset doesn’t match'), { offset: have })
      if (offset + chunk.length > size) throw new HttpError(422, t('Chunk too large'))
      appendFileSync(part, chunk)
      const now = offset + chunk.length
      if (now < size) return send(res, 200, { received: now, complete: false })
      if ((await sha256File(part)) !== sha) {
        rmSync(part, { force: true })
        throw new HttpError(422, t('File checksum doesn’t match. Requesting the file again'))
      }
      renameSync(part, final)
      return send(res, 200, { received: size, complete: true })
    }

    if (m === 'POST' && p === '/leitstand/handoff/blobs') {
      const offer = getOffer(url.searchParams.get('projectId') ?? '')
      const buf = await readBody(req, CHUNK_SIZE * 2)
      if (buf.length < 4) throw new HttpError(400, t('Empty batch'))
      const idxLen = buf.readUInt32BE(0)
      const index = JSON.parse(buf.subarray(4, 4 + idxLen).toString('utf8')) as { sha256: string; size: number }[]
      let pos = 4 + idxLen
      const dir = blobDir(offer.data.projectId)
      for (const it of index) {
        if (!SHA_RE.test(it.sha256) || offer.sizeBySha.get(it.sha256) !== it.size) throw new HttpError(400, t('Unknown content in the batch'))
        const content = buf.subarray(pos, pos + it.size)
        pos += it.size
        if (content.length !== it.size || createHash('sha256').update(content).digest('hex') !== it.sha256) throw new HttpError(422, t('Checksum doesn’t match'))
        const tmp = join(dir, `${it.sha256}.tmp`)
        writeFileSync(tmp, content)
        renameSync(tmp, join(dir, it.sha256))
      }
      return send(res, 200, { stored: index.length })
    }

    if (m === 'POST' && p === '/leitstand/handoff/commit') {
      const body = (await readJson(req)) as { projectId?: string; transferId?: string }
      const offer = getOffer(body.projectId ?? '')
      if (offer.transferId !== body.transferId) throw new HttpError(409, t('Transfer doesn’t match the offer'))
      const pid = offer.data.projectId
      if (busy.has(pid)) throw new HttpError(409, t('Import already running'))
      busy.add(pid)
      try {
        checkConflict(opts.repo, offer.data)
        opts.onProgress?.(pid, 'importing', 92, t('Importing the work state'))
        const { data, manifest, plan, replace } = offer
        const scan = await guard(offer)
        const backup = replace?.backup ? await setAside(opts.dataDir, data, plan, scan, manifest, replace.repos) : null
        const result = await importBundle({ data, manifest, blobDir: blobDir(pid), plan }, target, opts.repo)
        backup?.finished()
        // Before the threads continue: this is what both devices have in common now
        saveBaseline(opts.dataDir, data, manifest, currentRefs(data, manifest, (path) => targetPathOf(plan, path)))
        offers.delete(pid)
        clearBlobDir(stagingDir(pid))
        opts.onProgress?.(pid, 'resuming', 97, t('Resuming threads'))
        await opts.onImported?.(result, who, offer.data.sourceDevice)
        // Only older versions send them; they stay there, and nobody was asked
        const sent = (offer.data.tables as Record<string, { enabled?: unknown }[] | undefined>).hub_schedules
        const waiting = Array.isArray(sent) ? sent.filter((x) => x.enabled).length : 0
        const notes = [
          t('Taken over from {device}', { device: offer.data.sourceDevice }),
          waiting && tn(waiting, '{count} scheduled task stays there, paused', '{count} scheduled tasks stay there, paused'),
          backup && t('Backup of the replaced files: {path}', { path: backup.path })
        ]
        opts.onProgress?.(pid, 'done', 100, notes.filter(Boolean).join('. '))
        return send(res, 200, { ok: true, projectPath: result.projectPath, resumed: result.resumeThreadIds, warnings: result.warnings, written: result.written, kept: result.kept, deleted: result.deleted, backupPath: backup?.path ?? null })
      } catch (err) {
        opts.onProgress?.(pid, 'failed', 0, (err as Error).message, err instanceof HttpError && !!err.extra.movedOn)
        throw err
      } finally {
        busy.delete(pid)
      }
    }

    if (m === 'POST' && p === '/leitstand/handoff/request-return') {
      const body = (await readJson(req)) as { projectId?: string; threadIds?: unknown; replace?: unknown }
      const pr = opts.repo.getProject(body.projectId ?? '')
      if (!pr) throw new HttpError(404, t('Project doesn’t exist on this device'))
      if (pr.lockedByDevice) throw new HttpError(409, t('Project is locked here (running on {device})', { device: pr.lockedByDevice }))
      let threadIds: string[] | undefined
      if (body.threadIds !== undefined || pr.id === INBOX_PROJECT_ID) {
        if (pr.id !== INBOX_PROJECT_ID || !Array.isArray(body.threadIds) || !body.threadIds.length || body.threadIds.some((id) => typeof id !== 'string'))
          throw new HttpError(400, t('Bring back chats without a project one by one only'))
        threadIds = body.threadIds as string[]
        for (const id of threadIds) {
          const th = opts.repo.getThread(id)
          if (!th || th.projectId !== INBOX_PROJECT_ID) throw new HttpError(404, t('Chat doesn’t exist on this device'))
          if (th.lockedByDevice) throw new HttpError(409, t('Chat is locked here (running on {device})', { device: th.lockedByDevice }))
        }
      }
      if (!opts.onReturnRequested) throw new HttpError(501, t('Bringing back isn’t supported here'))
      const { onReturnRequested } = opts
      const replace = Array.isArray(body.replace) ? body.replace.filter((x): x is string => typeof x === 'string') : undefined
      // Answers once the check is through: the question about replacing files belongs to the device that asked for the project
      try {
        await new Promise<void>((resolve, reject) => {
          Promise.resolve(onReturnRequested(pr.id, who, threadIds, { replace, onChecked: resolve })).then(resolve, (err) => {
            console.error('[handoff] Return failed:', err)
            reject(err)
          })
        })
      } catch (err) {
        throw new HttpError(409, (err as Error).message, err instanceof HandoffChangesError ? { changes: err.changes } : {})
      }
      return send(res, 202, { accepted: true })
    }

    throw new HttpError(404, t('Unknown endpoint'))
  }

  const server: Server = createServer((req, res) => {
    void (async () => {
      try {
        // Artifact preview of the iPhone app: the WebView sets no header, a short-lived token applies instead (remote.ts)
        const preview = req.method === 'GET' && !!opts.remote && (req.url ?? '').startsWith(ARTIFACT_PREVIEW_PREFIX)
        // Live image of the simulator: likewise a WebView, with a one-time token
        const picture = req.method === 'GET' && !!opts.remote && (req.url ?? '').startsWith(SIM_STREAM_PREFIX)
        // Video of the chat: the player sets no header either, token as with the preview
        const media = req.method === 'GET' && !!opts.remote && (req.url ?? '').startsWith(MEDIA_PREFIX)
        // Reject browser requests (CSRF from a web page in the tailnet)
        if (!preview && !picture && !media && (req.headers.origin || req.headers['x-leitstand'] !== '1')) throw new HttpError(403, t('Not allowed'))
        const who = await opts.verifier(req.socket.remoteAddress ?? '')
        if (!who) throw new HttpError(403, t('The other device doesn’t belong to your Tailscale account'))
        if (preview && opts.remote) {
          const r = await opts.remote.artifact(new URL(req.url ?? '/', 'http://peer').pathname, who)
          res.writeHead(r.status, { ...r.headers, 'content-length': Buffer.byteLength(r.body) })
          res.end(r.body)
          return
        }
        if (picture && opts.remote) return await opts.remote.simStream(new URL(req.url ?? '/', 'http://peer').pathname, who, res)
        if (media && opts.remote) {
          const r = await opts.remote.media(new URL(req.url ?? '/', 'http://peer').pathname, req.headers.range ?? null, who)
          res.writeHead(r.status, r.headers)
          if (!r.stream) return void res.end()
          // Closes the file too when the player stops in the middle
          pipeline(r.stream, res, () => undefined)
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

/** The target refuses if it has the project actively unlocked itself and its state is newer. */
export function checkConflict(repo: Repo, data: BundleData): void {
  if (data.threadScope) {
    // Chats without a project: check per chat; one that is active here and newer (or meanwhile in a project) wins
    for (const row of data.tables.threads ?? []) {
      const local = repo.getThread(String(row.id))
      if (!local) continue
      if (local.projectId !== INBOX_PROJECT_ID)
        throw new HttpError(409, t('Conflict: “{title}” is now in a project on this device.', { title: local.title }), { conflict: true })
      if (!local.lockedByDevice && String(local.updatedAt) > String(row.updated_at ?? ''))
        throw new HttpError(409, t('Conflict: “{title}” is active on the target device and newer there. Hand it off or bring it back from there first.', { title: local.title }), { conflict: true })
    }
    return
  }
  const local = repo.getProject(data.projectId)
  const incoming = data.tables.projects?.[0]
  if (!local || local.lockedByDevice || !incoming) return
  if (String(local.updatedAt) > String(incoming.updated_at ?? '')) {
    throw new HttpError(409, t('Conflict: The project is active on the target device and newer there than the state sent. Hand it off or bring it back from there first.'), { conflict: true })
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
        rej(new HttpError(413, t('Request too large')))
        req.destroy()
        return
      }
      parts.push(c)
    })
    req.on('end', () => res(Buffer.concat(parts)))
    req.on('error', rej)
    req.on('aborted', () => rej(new HttpError(400, t('Transfer aborted'))))
  })
}

async function readJson(req: IncomingMessage, limit = JSON_LIMIT): Promise<unknown> {
  const b = await readBody(req, limit)
  try {
    return JSON.parse(b.toString('utf8'))
  } catch {
    throw new HttpError(400, t('Invalid JSON'))
  }
}

export const newTransferId = (): string => randomUUID().replace(/-/g, '')
