// Broker of the live artifacts: every request of a page passes through here, in this order –
// check request → manifest of the version → declared? → writing? → consent → connector in the project →
// project locks → limits → call (read-only tools only) → response size → storage and log.
// Artifact, version and project never come from the page: the UI adds version/artifact, the project comes
// from the database.
import { join } from 'node:path'
import { connectorPolicy } from '@shared/connector-policy'
import type { RuntimeConsent, RuntimeConsentDecision, RuntimeErrorCode, RuntimeInfo, RuntimeLogEntry, RuntimeManifest, RuntimeMcpServer, RuntimePush, RuntimeReply, RuntimeRequest } from '@shared/api/runtime'
import { emitUi } from '../bus'
import { askAvailability, cancelAsk, cancelAsksOf, cleanAskMessages, runAsk, ASK_LIMITS } from './ask'
import { emitRoom, joinRoom, leaveAllRooms, leaveRoom, RoomError, setPresence, startRoomTicker } from './room'
import { getCtx, getRepo } from '../context'
import { artifactPolicyFor, autoWriteFor, hostAllowed } from '../sync/artifact-policy'
import { commentAuthority } from '../sync/artifact-guard'
import { connectorDisabledTools, connectorUpstream, listConnectors } from '../hub/connectors'
import { effectivePermissions } from '../permissions/store'
import { callRemoteTool, listRemoteTools, TimeoutError, type RemoteTool } from './client'
import { manifestChecksum, readManifestFor } from './manifest'
import { storeAdd, storeDelete, storeGet, storeLevel, storeQuery, storeSet, storeUserId, type StoreCtx } from './datastore'
import { StoreError } from './store-model'
import { cleanHeaders, doFetch, entryFor, FETCH_LIMITS, FETCH_METHODS, FetchError, READ_METHODS, type FetchDeps, type FetchMethod } from './fetch'
import { missingSecrets, vaultSource } from './secrets'
import { allConsents, appendLog, cacheKey, getConsent, readCache, readWatched, recordWatched, revokeConsent, setConsent, writeCache } from './store'
import { t } from '@shared/i18n'

export const LIMITS = {
  callsPerMinute: 30,
  maxInputBytes: 64 * 1024,
  maxResultBytes: 256 * 1024,
  timeoutMs: 15_000,
  downloadsPerMinute: 10,
  maxDownloadBytes: 25 * 1024 * 1024
}

/** File extensions a page may save (no programs, scripts or shortcuts). */
export const DOWNLOAD_EXTENSIONS = ['txt', 'csv', 'tsv', 'json', 'md', 'xml', 'ics', 'vcf', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'xlsx', 'docx', 'pptx']

/** Replaceable for tests; otherwise the real clients from client.ts. */
export interface RuntimeDeps {
  listTools: (connectorId: string, projectId: string) => Promise<RemoteTool[]>
  callTool: (connectorId: string, projectId: string, tool: string, input: Record<string, unknown>, timeoutMs: number) => Promise<unknown>
  now: () => number
  /** Save dialog and writing (null: cancelled) */
  saveFile?: (filename: string, data: Uint8Array) => Promise<string | null>
  /** Network for fetch (tests: DNS and responses simulated) */
  fetch?: FetchDeps
}
const realDeps: RuntimeDeps = {
  listTools: listRemoteTools,
  callTool: callRemoteTool,
  now: () => Date.now(),
  saveFile: async (name, data) => (await import('../hub/download')).savePageFile(name, data)
}

const err = (code: RuntimeErrorCode, message: string, server?: string): RuntimeReply => ({ ok: false, code, message, ...(server ? { server } : {}) })

interface VersionCtx {
  artifactId: string
  version: number
  projectId: string
  manifest: RuntimeManifest
  checksum: string
  author: string | null
  /** 'local' or 'team:<author>' (the version came via sync from someone else) */
  origin: string
}

/** Note with which collab-local.ts creates versions from the team sync. */
const TEAM_NOTE = 'Gemeinsam bearbeitet'

/** Manifest of a specific version (null: no artifact, no version, no or invalid manifest). */
function versionCtx(artifactId: string, version: number): VersionCtx | null {
  if (typeof artifactId !== 'string' || !Number.isInteger(version) || version < 1) return null
  const repo = getRepo()
  const a = repo.getArtifact(artifactId)
  if (!a || !a.projectId) return null
  // Guests and pages taken over from a read link: no capabilities (use() → null)
  if (commentAuthority(a.projectId).guest) return null
  const meta = repo.db.prepare('SELECT source FROM hub_artifact_meta WHERE artifact_id = ?').get(artifactId) as { source: string | null } | undefined
  if (meta?.source === 'link') return null
  const v = repo.db.prepare('SELECT kind, path, author, note FROM hub_artifact_versions WHERE artifact_id = ? AND version = ?').get(artifactId, version) as
    | { kind: string; path: string; author: string | null; note: string | null }
    | undefined
  // Old artifacts without a version list: current state
  const row = v ?? (version === a.version ? { kind: a.kind, path: a.path, author: null, note: null } : null)
  if (!row || row.kind !== 'html') return null
  const root = join(getCtx().dataDir, 'artifacts')
  const file = join(root, row.path)
  if (!file.startsWith(root)) return null
  const declared = readManifestFor(file)
  if (!declared) return null
  // Org policy "off": no connectors and no network (use('mcp'/'fetch') → null); the checksum stays that of the declared manifest
  const policy = artifactPolicyFor(repo, a.projectId)
  const manifest = policy?.mode === 'off' ? withoutMcp(declared) : declared
  if (!manifest) return null
  const origin = originOf(artifactId, row)
  return { artifactId, version, projectId: a.projectId, manifest, checksum: manifestChecksum(declared), author: row.author ?? null, origin }
}

function withoutMcp(m: RuntimeManifest): RuntimeManifest | null {
  const { mcp: _mcp, fetch: _fetch, ...rest } = m.capabilities
  return Object.keys(rest).length ? { ...m, capabilities: rest } : null
}

/**
 * Origin of a version. Restored ("Wiederhergestellt aus Version n") counts like the source – otherwise a
 * team version would become one's own by restoring and inherit the local consent.
 */
function originOf(artifactId: string, row: { author: string | null; note: string | null }): string {
  let cur = row
  for (let i = 0; i < 50; i++) {
    if (cur.note === TEAM_NOTE) return `team:${cur.author ?? 'Abgleich'}`
    const from = /^Wiederhergestellt aus Version (\d+)$/.exec(cur.note ?? '')
    if (!from) return 'local'
    const prev = getRepo().db.prepare('SELECT author, note FROM hub_artifact_versions WHERE artifact_id = ? AND version = ?').get(artifactId, Number(from[1])) as
      | { author: string | null; note: string | null }
      | undefined
    if (!prev) return 'local'
    cur = prev
  }
  return 'local'
}

/** Connector ID per declared server, as far as found in the project. */
function resolvedConnectors(c: VersionCtx): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of c.manifest.capabilities.mcp?.servers ?? []) {
    const conn = resolveConnector(s, c.projectId)
    if (conn) out[s.server] = conn.id
  }
  return out
}

/**
 * Valid consent for this version: same manifest (checksum), origin already confirmed (a version from someone
 * else on the team asks anew) and the same connectors as when consenting (a different or newly found one asks anew).
 */
function consentFor(c: VersionCtx): { consent: RuntimeConsent | null; askAgain: 'author' | 'connector' | 'account' | null } {
  const stored = getConsent(c.artifactId, c.checksum)
  if (!stored) return { consent: null, askAgain: null }
  // Consent applies per person (account in the sync); older ones without an account apply to the person signed in now
  if (stored.account && stored.account !== storeUserId(c.projectId)) return { consent: null, askAgain: 'account' }
  // older consent without origin: simply ask again
  if (!stored.origins) return { consent: null, askAgain: null }
  if (!stored.origins.includes(c.origin)) return { consent: null, askAgain: 'author' }
  const known = stored.connectors ?? {}
  for (const [server, id] of Object.entries(resolvedConnectors(c))) if (known[server] !== id) return { consent: null, askAgain: 'connector' }
  return { consent: stored, askAgain: null }
}

const hostOf = (url: string | null): string | null => {
  try {
    return url ? new URL(url).hostname.toLowerCase() : null
  } catch {
    return null
  }
}

/** Matching connector active in the project: first by name, then via match (host of the address). */
export function resolveConnector(entry: RuntimeMcpServer, projectId: string): { id: string; name: string; url: string | null } | null {
  return findConnector(entry, listConnectors().filter((c) => connectorUpstream(c.id, projectId)))
}

/** Does the connector exist on this device, just not enabled in this project? (Hint instead of "connect") */
function connectorInactive(entry: RuntimeMcpServer): boolean {
  return !!findConnector(entry, listConnectors())
}

function findConnector(entry: RuntimeMcpServer, active: ReturnType<typeof listConnectors>): { id: string; name: string; url: string | null } | null {
  const byName = active.find((c) => c.name === entry.server)
  if (byName) return { id: byName.id, name: byName.name, url: byName.url ?? null }
  if (!entry.match) return null
  const m = entry.match.toLowerCase()
  const hit = active.find((c) => {
    const h = hostOf(c.url)
    if (!h) return false
    return m.startsWith('*.') ? h.endsWith(m.slice(1)) : h === m
  })
  return hit ? { id: hit.id, name: hit.name, url: hit.url ?? null } : null
}

// Calls per artifact in the last minute (in memory only)
const recent = new Map<string, number[]>()
function overLimit(artifactId: string, now: number): boolean {
  const list = (recent.get(artifactId) ?? []).filter((t) => now - t < 60_000)
  if (list.length >= LIMITS.callsPerMinute) {
    recent.set(artifactId, list)
    return true
  }
  list.push(now)
  recent.set(artifactId, list)
  return false
}
export function resetRuntimeLimits(): void {
  recent.clear()
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
}

/** Shape of the request from the page (via the UI): only expected fields and types. */
export function cleanRequest(raw: unknown): RuntimeRequest | null {
  if (!isPlainObject(raw)) return null
  if (raw.op === 'listTools') {
    if (raw.server !== undefined && typeof raw.server !== 'string') return null
    return { op: 'listTools', ...(typeof raw.server === 'string' ? { server: raw.server.slice(0, 40) } : {}) }
  }
  if (raw.op === 'callTool') {
    if (typeof raw.server !== 'string' || typeof raw.tool !== 'string' || raw.server.length > 40 || raw.tool.length > 64) return null
    const input = raw.input === undefined || raw.input === null ? {} : raw.input
    if (!isPlainObject(input)) return null
    let size: number
    try {
      size = Buffer.byteLength(JSON.stringify(input))
    } catch {
      return null
    }
    if (size > LIMITS.maxInputBytes) return null
    const cache = raw.cache === 'only' ? 'only' : raw.cache === 'watch' ? 'watch' : 'fresh'
    return { op: 'callTool', server: raw.server, tool: raw.tool, input: input as Record<string, unknown>, cache }
  }
  // Storage: datastore.ts checks paths, data and query more closely
  const str = (v: unknown, max = 600): v is string => typeof v === 'string' && v.length <= max
  if (raw.op === 'store.get' || raw.op === 'store.delete') return str(raw.path) ? { op: raw.op, path: raw.path } : null
  if (raw.op === 'store.query') return str(raw.collection) ? { op: 'store.query', collection: raw.collection, query: raw.query } : null
  if (raw.op === 'store.set')
    return str(raw.path) && isPlainObject(raw.data) ? { op: 'store.set', path: raw.path, data: raw.data, merge: raw.merge === true } : null
  if (raw.op === 'store.add') return str(raw.collection) && isPlainObject(raw.data) ? { op: 'store.add', collection: raw.collection, data: raw.data } : null
  // Room and answers: the UI sets instance (never the page)
  const inst = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(v)
  if (raw.op === 'room.join' || raw.op === 'room.leave')
    return inst(raw.instance) && str(raw.room, 64) ? { op: raw.op, instance: raw.instance, room: raw.room } : null
  if (raw.op === 'room.emit') return inst(raw.instance) && str(raw.room, 64) && str(raw.event, 64) ? { op: 'room.emit', instance: raw.instance, room: raw.room, event: raw.event, data: raw.data } : null
  if (raw.op === 'room.presence')
    return inst(raw.instance) && str(raw.room, 64) && isPlainObject(raw.state) ? { op: 'room.presence', instance: raw.instance, room: raw.room, state: raw.state } : null
  if (raw.op === 'ask') {
    const messages = cleanAskMessages(raw.messages)
    if (!inst(raw.instance) || !str(raw.askId, 64) || !messages) return null
    if (raw.system !== undefined && !str(raw.system, ASK_LIMITS.inputChars)) return null
    return { op: 'ask', instance: raw.instance, askId: raw.askId, messages, ...(typeof raw.system === 'string' ? { system: raw.system } : {}) }
  }
  if (raw.op === 'ask.cancel') return inst(raw.instance) && str(raw.askId, 64) ? { op: 'ask.cancel', instance: raw.instance, askId: raw.askId } : null
  if (raw.op === 'ask.limits') return { op: 'ask.limits' }
  if (raw.op === 'fetch') {
    if (!str(raw.url, FETCH_LIMITS.maxUrlLength) || typeof raw.method !== 'string') return null
    const method = raw.method.toUpperCase()
    if (!(FETCH_METHODS as readonly string[]).includes(method)) return null
    const headers = cleanHeaders(raw.headers)
    if (!headers) return null
    if (raw.body !== undefined && (typeof raw.body !== 'string' || Buffer.byteLength(raw.body) > FETCH_LIMITS.maxBodyBytes)) return null
    if (raw.body !== undefined && (method === 'GET' || method === 'HEAD')) return null
    return { op: 'fetch', url: raw.url, method, headers, ...(typeof raw.body === 'string' ? { body: raw.body } : {}) }
  }
  if (raw.op === 'download') {
    if (!str(raw.filename, 120) || !(typeof raw.data === 'string' || raw.data instanceof Uint8Array)) return null
    if (raw.mimeType !== undefined && !str(raw.mimeType, 100)) return null
    return { op: 'download', filename: raw.filename, data: raw.data, ...(typeof raw.mimeType === 'string' ? { mimeType: raw.mimeType } : {}) }
  }
  return null
}

/** File name from the page: without path and control characters, allowed extension (otherwise null). */
export function safeDownloadName(name: string): string | null {
  const base = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^\.+/, '').trim().slice(0, 100)
  const dot = base.lastIndexOf('.')
  if (dot < 1) return null
  return DOWNLOAD_EXTENSIONS.includes(base.slice(dot + 1).toLowerCase()) ? base : null
}

/** Descriptions of the declared tools from the connector's last check (without connecting). */
function toolDescriptions(s: RuntimeMcpServer, projectId: string): Record<string, string> {
  const conn = resolveConnector(s, projectId)
  if (!conn) return {}
  const view = listConnectors().find((x) => x.id === conn.id)
  const out: Record<string, string> = {}
  for (const t of view?.toolInfo ?? []) if (s.tools.includes(t.name) && t.description) out[t.name] = t.description.slice(0, 200)
  return out
}

export function runtimeInfo(artifactId: string, version: number): RuntimeInfo | null {
  const c = versionCtx(artifactId, version)
  if (!c) return null
  return {
    artifactId,
    version,
    checksum: c.checksum,
    author: c.author,
    autoWrite: autoWriteFor(getRepo(), c.projectId),
    servers: (c.manifest.capabilities.mcp?.servers ?? []).map((s) => ({
      server: s.server,
      ...(s.match ? { match: s.match } : {}),
      tools: s.tools,
      write: s.write ?? [],
      connector: resolveConnector(s, c.projectId)?.name ?? null,
      descriptions: toolDescriptions(s, c.projectId)
    })),
    ...consentFor(c),
    fromTeam: c.origin !== 'local',
    store: c.manifest.capabilities.store ? { rules: c.manifest.capabilities.store.rules ?? {} } : null,
    downloads: !!c.manifest.capabilities.downloads,
    room: c.manifest.capabilities.room ? { topics: c.manifest.capabilities.room.topics ?? {} } : null,
    ask: c.manifest.capabilities.ask ? askAvailability(c.projectId) : null,
    fetch: c.manifest.capabilities.fetch ? fetchHosts(c) : null,
    watched: readWatched(artifactId, c.checksum).length,
    userId: storeUserId(c.projectId)
  }
}

/** fetch grouped per host (for the consent dialog) */
function fetchHosts(c: VersionCtx): NonNullable<RuntimeInfo['fetch']> {
  const by = new Map<string, { host: string; paths: string[]; methods: Set<string>; secrets: Set<string> }>()
  for (const e of c.manifest.capabilities.fetch?.allow ?? []) {
    const u = new URL(e.url)
    const h = by.get(u.hostname) ?? { host: u.hostname, paths: [], methods: new Set<string>(), secrets: new Set<string>() }
    h.paths.push(u.pathname)
    for (const m of e.methods ?? ['GET']) h.methods.add(m)
    for (const s of e.secrets ?? []) h.secrets.add(s)
    by.set(u.hostname, h)
  }
  return [...by.values()].map((h) => ({ host: h.host, paths: h.paths, methods: [...h.methods], secrets: [...h.secrets], missing: missingSecrets([...h.secrets], h.host) }))
}

/** Store consent to the version's manifest; only declared, read-only tools can be allowed. */
export function saveRuntimeConsent(artifactId: string, version: number, decision: RuntimeConsentDecision): RuntimeInfo | null {
  const c = versionCtx(artifactId, version)
  if (!c) return null
  const declared = new Set((c.manifest.capabilities.mcp?.servers ?? []).flatMap((s) => [...s.tools, ...(s.write ?? [])].map((t) => `${s.server}/${t}`)))
  const tools = decision.allow && Array.isArray(decision.tools) ? [...new Set(decision.tools.filter((t) => typeof t === 'string' && declared.has(t)))] : []
  // Plus origin: earlier confirmations of the same checksum stay (e.g. own version and Anna's)
  const prev = getConsent(artifactId, c.checksum)
  const origins = [...new Set([...(prev?.origins ?? []), c.origin])]
  const ask = !!decision.allow && decision.ask === true && !!c.manifest.capabilities.ask
  const declaredHosts = new Set((c.manifest.capabilities.fetch?.allow ?? []).map((e) => new URL(e.url).hostname))
  const hosts = decision.allow && Array.isArray(decision.hosts) ? [...new Set(decision.hosts.filter((h) => typeof h === 'string' && declaredHosts.has(h)))] : []
  // Checkbox "without asking" only if it is currently allowed here (otherwise it isn't stored)
  const autoWrite = !!decision.allow && decision.autoWrite === true && autoWriteFor(getRepo(), c.projectId)
  setConsent(artifactId, c.checksum, {
    allow: !!decision.allow && (tools.length > 0 || ask || hosts.length > 0),
    tools,
    ...(ask ? { ask: true } : {}),
    ...(hosts.length ? { hosts } : {}),
    ...(autoWrite ? { autoWrite: true } : {}),
    at: new Date().toISOString(),
    origins,
    connectors: resolvedConnectors(c),
    account: storeUserId(c.projectId)
  })
  return runtimeInfo(artifactId, version)
}

export function revokeRuntimeConsent(artifactId: string): void {
  revokeConsent(artifactId)
  lastRefresh.delete(artifactId)
}

// ---------- iPhone (remote control, handoff/remote.ts): read-only, run on the Mac ----------

/** Capabilities of a live page in the iPhone preview: only the read-only ones (no downloads, rooms, answers). */
export function remoteRuntimeOpen(artifactId: string): { version: number; capabilities: string[]; userId: string | null } | null {
  const a = getRepo().getArtifact(artifactId)
  if (!a) return null
  const info = runtimeInfo(artifactId, a.version)
  if (!info) return null
  const capabilities = [...(info.servers.length ? ['mcp'] : []), ...(info.store ? ['store'] : []), ...(info.fetch?.length ? ['fetch'] : [])]
  return capabilities.length ? { version: a.version, capabilities, userId: info.userId } : null
}

const READONLY_OPS = new Set(['listTools', 'callTool', 'store.get', 'store.query', 'fetch'])

/**
 * Request from the iPhone preview. Read only: declared write tools, writing methods and storage changes
 * are rejected (even with "without asking" on the Mac). Consent is only possible on the Mac.
 */
export async function remoteRuntimeCall(artifactId: string, version: number, raw: unknown, deps: RuntimeDeps = realDeps): Promise<RuntimeReply> {
  const req = cleanRequest(raw)
  if (!req) return err('invalid_request', t('Invalid request', undefined, 'runtime'))
  if (!READONLY_OPS.has(req.op)) return err('not_granted', t('Read-only on the iPhone. Make changes on the Mac'))
  const c = versionCtx(artifactId, version)
  if (!c) return err('no_manifest', t('This page has no declared capabilities'))
  if (req.op === 'callTool') {
    const entry = (c.manifest.capabilities.mcp?.servers ?? []).find((s) => s.server === req.server)
    if (entry?.write?.includes(req.tool)) return err('write_not_allowed', t('Read-only on the iPhone. Make changes on the Mac'), req.server)
  }
  if (req.op === 'fetch' && !(READ_METHODS as readonly string[]).includes(req.method)) return err('write_not_allowed', t('Read-only on the iPhone. Send from the Mac'))
  // Remember 'watch' only on the Mac (the refreshing belongs to the consent there)
  const r = await runtimeCall(artifactId, version, req.op === 'callTool' && req.cache === 'watch' ? { ...req, cache: 'fresh' } : req, deps)
  if (!r.ok && r.code === 'consent_required') return { ...r, message: t('Open the page once on the Mac and give your consent there') }
  return r
}

// ---------- Geplantes Auffrischen ----------

export const REFRESH_MIN_MINUTES = 15
export const REFRESH_MAX_MINUTES = 24 * 60
const lastRefresh = new Map<string, number>()

/** Refresh on/off. Only with valid consent (allow) to this version; applies until revoked or a new manifest. */
export function setRuntimeRefresh(artifactId: string, version: number, everyMin: number | null, now = Date.now()): RuntimeInfo | null {
  const c = versionCtx(artifactId, version)
  if (!c) return null
  const { consent } = consentFor(c)
  if (!consent?.allow) throw new Error(t('Allow the live data first'))
  const { refresh: _old, ...rest } = consent
  if (everyMin === null) setConsent(artifactId, c.checksum, rest)
  else {
    if (!Number.isInteger(everyMin) || everyMin < REFRESH_MIN_MINUTES || everyMin > REFRESH_MAX_MINUTES)
      throw new Error(t('Interval between {min} minutes and 24 hours', { min: REFRESH_MIN_MINUTES }))
    setConsent(artifactId, c.checksum, { ...rest, refresh: { everyMin } })
    lastRefresh.set(artifactId, now)
  }
  return runtimeInfo(artifactId, version)
}

/** Project currently on another device (handed off): it refreshes there, not here. */
function lockedElsewhere(projectId: string): boolean {
  return !!getRepo().getProject(projectId)?.lockedByDevice
}

/**
 * One tick (from hub/scheduler.ts): for every artifact with refreshing turned on and a due interval, repeat the
 * watched calls of the current version via runtimeCall – with all checks (consent, org,
 * locks, read-only, limits); results land only in the encrypted storage. No catching up: the first interval
 * runs from turning it on or from app start.
 */
export async function refreshLiveArtifacts(now = Date.now(), deps: RuntimeDeps = realDeps): Promise<string[]> {
  const done: string[] = []
  for (const [artifactId, byChecksum] of Object.entries(allConsents())) {
    if (!Object.values(byChecksum).some((x) => x.refresh)) continue
    const a = getRepo().getArtifact(artifactId)
    if (!a) continue
    const c = versionCtx(artifactId, a.version)
    if (!c || lockedElsewhere(c.projectId)) continue
    const { consent } = consentFor(c)
    if (!consent?.allow || !consent.refresh) continue
    const last = lastRefresh.get(artifactId)
    if (last === undefined) {
      lastRefresh.set(artifactId, now)
      continue
    }
    if (now - last < consent.refresh.everyMin * 60_000) continue
    lastRefresh.set(artifactId, now)
    for (const w of readWatched(artifactId, c.checksum)) {
      await runtimeCall(artifactId, a.version, { op: 'callTool', server: w.server, tool: w.tool, input: w.input, cache: 'fresh' }, deps).catch(() => null)
    }
    done.push(artifactId)
  }
  return done
}

export function resetRefreshState(): void {
  lastRefresh.clear()
}

export async function runtimeCall(artifactId: string, version: number, rawReq: unknown, deps: RuntimeDeps = realDeps): Promise<RuntimeReply> {
  const req = cleanRequest(rawReq)
  if (!req) return err('invalid_request', t('Invalid request (pass server, tool and input as an object; input at most 64 KB)'))
  const c = versionCtx(artifactId, version)
  if (!c) return err('no_manifest', t('This page has no declared capabilities'))
  if (req.op.startsWith('store.') || req.op === 'download') return pageOp(c, req, deps)
  if (req.op.startsWith('room.')) return roomOp(c, req as RoomRequest, deps)
  if (req.op === 'ask' || req.op === 'ask.cancel' || req.op === 'ask.limits') return askOp(c, req as AskRequest, deps)
  if (req.op === 'fetch') return fetchOp(c, req as FetchRequest, deps)
  const servers = c.manifest.capabilities.mcp?.servers ?? []
  const { consent } = consentFor(c)

  if (req.op === 'listTools') {
    if (!consent) return err('consent_required', t('Consent missing'))
    if (!consent.allow) return err('consent_denied', t('Access was denied'))
    // counts too: opens connections (with stdio a process)
    if (overLimit(artifactId, deps.now())) return err('rate_limited', t('Too many calls (at most {count} per minute)', { count: LIMITS.callsPerMinute }))
    const pick = req.server ? servers.filter((s) => s.server === req.server) : servers
    if (req.server && !pick.length) return err('not_declared', t('“{name}” isn’t declared in the manifest', { name: req.server }), req.server)
    const out = []
    for (const s of pick) {
      const conn = resolveConnector(s, c.projectId)
      let live: RemoteTool[] = []
      if (conn) live = await deps.listTools(conn.id, c.projectId).catch(() => [])
      out.push({
        server: s.server,
        connected: !!conn,
        tools: s.tools.map((t) => {
          const l = live.find((x) => x.name === t)
          return { name: t, description: l?.description ?? '', readOnly: l?.readOnly ?? false, allowed: consent.tools.includes(`${s.server}/${t}`) }
        })
      })
    }
    return { ok: true, result: out }
  }

  if (req.op !== 'callTool') return err('invalid_request', t('Unknown request'))
  const { server, tool } = req
  const input = req.input ?? {}
  const started = deps.now()
  const log = (status: RuntimeLogEntry['status'], bytes = 0) =>
    appendLog(artifactId, { at: new Date(started).toISOString(), server, tool, status, ms: Math.max(0, deps.now() - started), bytes })
  const fail = (code: RuntimeErrorCode, message: string): RuntimeReply => {
    log(code)
    return err(code, message, server)
  }

  const entry = servers.find((s) => s.server === server)
  if (!entry) return fail('not_declared', t('“{name}” isn’t declared in the manifest', { name: server }))
  const declaredWrite = entry.write?.includes(tool) ?? false
  if (!declaredWrite && !entry.tools.includes(tool)) return fail('not_declared', t('“{tool}” from “{server}” isn’t declared in the manifest', { tool, server }))
  if (!consent) return err('consent_required', t('Consent missing'), server)
  if (!consent.allow) return fail('consent_denied', t('Access was denied'))
  if (!consent.tools.includes(`${server}/${tool}`)) return fail('consent_denied', t('“{tool}” was deselected when consenting', { tool }))

  const conn = resolveConnector(entry, c.projectId)
  if (!conn) {
    if (connectorInactive(entry)) {
      log('server_not_connected')
      return { ok: false, code: 'server_not_connected', message: t('“{server}” isn’t turned on in this project', { server }), server, inactive: true }
    }
    return fail('server_not_connected', t('“{server}” isn’t connected in this project', { server }))
  }
  // Org policy "artifact connectors" (sync/artifact-policy.ts): read-only and/or only certain hosts
  const org = artifactPolicyFor(getRepo(), c.projectId)
  if (org?.hosts && !hostAllowed(org.hosts, hostOf(conn.url))) return fail('blocked', t('Your organization doesn’t allow “{name}” in live pages', { name: conn.name }))
  if (declaredWrite && !orgAllowsWrite(org)) return fail('write_not_allowed', t('Your organization only allows live pages to read'))
  const perms = effectivePermissions(c.projectId)
  if (connectorPolicy({ allowTools: perms.allowTools, denyTools: perms.denyTools }, conn.name, tool).policy === 'deny' || connectorDisabledTools(conn.id).includes(tool))
    return fail('blocked', t('“{tool}” from “{server}” is blocked for this project', { tool, server: conn.name }))

  // Answers belong to the connector, not to the name in the manifest
  const key = cacheKey(conn.id, tool, input)
  if (req.cache === 'only' && !declaredWrite) {
    const hit = readCache(artifactId, key, deps.now())
    return hit ? { ok: true, result: hit.result, cachedAt: hit.at } : { ok: true, result: null }
  }
  if (overLimit(artifactId, deps.now())) return fail('rate_limited', t('Too many calls (at most {count} per minute)', { count: LIMITS.callsPerMinute }))

  let live: RemoteTool[]
  try {
    live = await deps.listTools(conn.id, c.projectId)
  } catch (e) {
    return fail('unavailable', (e as Error).message)
  }
  const liveTool = live.find((x) => x.name === tool)
  if (!liveTool) return fail('tool_error', t('“{server}” has no tool “{tool}”', { server: conn.name, tool }))
  // Without an explicit readOnlyHint a tool counts as writing (MCP default). Under `tools` (read-only, preselected
  // when consenting) it stays rejected – modifying tools belong under `write`, where every call asks
  if (!declaredWrite && !liveTool.readOnly) return fail('write_not_allowed', t('“{tool}” isn’t marked as read-only. Tools that change data belong under “write”', { tool }))
  if (declaredWrite) {
    if (req.cache === 'only') return { ok: true, result: null }
    const k = `${server}/${tool}`
    if (!writesWithoutAsking(c, consent, k) && !takeWriteGrant(artifactId, c.checksum, server, tool, input, deps.now()))
      return err('confirm_required', t('“{tool}” changes data in “{server}”. Please confirm', { tool, server: conn.name }), server)
  }

  let raw: unknown
  try {
    raw = await deps.callTool(conn.id, c.projectId, tool, input, LIMITS.timeoutMs)
  } catch (e) {
    if (e instanceof TimeoutError) return fail('timeout', t('No answer from “{server}” after {seconds} s', { server: conn.name, seconds: LIMITS.timeoutMs / 1000 }))
    return fail('unavailable', (e as Error).message)
  }
  const r = (raw ?? {}) as { content?: unknown; structuredContent?: unknown; isError?: unknown }
  const result = {
    content: Array.isArray(r.content) ? r.content : [],
    ...(r.structuredContent !== undefined ? { structuredContent: r.structuredContent } : {}),
    ...(r.isError === true ? { isError: true } : {})
  }
  const text = JSON.stringify(result)
  const bytes = Buffer.byteLength(text)
  if (bytes > LIMITS.maxResultBytes) return fail('too_large', t('Answer is too large ({size} KB, at most {max} KB)', { size: Math.round(bytes / 1024), max: LIMITS.maxResultBytes / 1024 }))
  if (result.isError) {
    log('tool_error', bytes)
    return { ok: true, result }
  }
  if (!declaredWrite) {
    writeCache(artifactId, key, result, deps.now())
    // watchTool: remember the call so scheduled refreshing can repeat it (read-only only, only with consent up to here)
    if (req.cache === 'watch') recordWatched(artifactId, c.checksum, { server, tool, input })
  }
  log(declaredWrite ? 'write' : 'ok', bytes)
  return { ok: true, result }
}

type FetchRequest = Extract<RuntimeRequest, { op: 'fetch' }>

/**
 * Network: list in the manifest → consent per host → org policy (off/read-only/hosts) → limits → confirm writing
 * methods individually → request (runtime/fetch.ts: SSRF, redirects, secrets, redaction).
 * Responses are not cached; the log gets method and host, never path or query.
 */
async function fetchOp(c: VersionCtx, req: FetchRequest, deps: RuntimeDeps): Promise<RuntimeReply> {
  const entries = c.manifest.capabilities.fetch?.allow
  if (!entries) return err('not_declared', t('Network access isn’t declared in the manifest'))
  let url: URL
  try {
    url = new URL(req.url)
  } catch {
    return err('invalid_request', t('Invalid address'))
  }
  const host = url.hostname.toLowerCase()
  const method = req.method as FetchMethod
  const started = deps.now()
  const log = (status: RuntimeLogEntry['status'], bytes = 0) =>
    appendLog(c.artifactId, { at: new Date(started).toISOString(), server: 'fetch', tool: `${method} ${host}`, status, ms: Math.max(0, deps.now() - started), bytes })
  const fail = (code: RuntimeErrorCode, message: string): RuntimeReply => {
    log(code)
    return err(code, message)
  }
  const write = !READ_METHODS.includes(method)
  // the list first: an undeclared address or method never asks for consent or confirmation
  const entry = entryFor(entries, url)
  if (!entry) return fail('not_declared', t('“{name}” isn’t declared in the manifest', { name: `${host}${url.pathname}` }))
  if (!(entry.methods ?? ['GET']).includes(method)) return fail('not_declared', t('{method} isn’t declared for this address in the manifest', { method }))
  const { consent } = consentFor(c)
  if (!consent) return err('consent_required', t('Consent missing'))
  if (!consent.allow || !consent.hosts?.includes(host)) return fail('consent_denied', t('Access to “{host}” wasn’t allowed', { host }))
  const org = artifactPolicyFor(getRepo(), c.projectId)
  if (org?.hosts && !hostAllowed(org.hosts, host)) return fail('blocked', t('Your organization doesn’t allow “{name}” in live pages', { name: host }))
  if (write && !orgAllowsWrite(org)) return fail('write_not_allowed', t('Your organization only allows live pages to read'))
  if (overLimit(c.artifactId, deps.now())) return fail('rate_limited', t('Too many calls (at most {count} per minute)', { count: LIMITS.callsPerMinute }))
  if (write) {
    // like writing tools: every call with a preview (address and body, placeholders instead of values)
    const tool = `${method} ${host}`
    // with query: "?id=5" and "?id=*" are different grants
    const input = { Adresse: `${url.origin}${url.pathname}${url.search}`, ...(req.body !== undefined ? { Inhalt: req.body } : {}) }
    if (!writesWithoutAsking(c, consent, `fetch/${tool}`) && !takeWriteGrant(c.artifactId, c.checksum, 'fetch', tool, input, deps.now())) {
      return { ok: false, code: 'confirm_required', message: t('{method} to “{host}” may change data. Please confirm', { method, host }), server: 'fetch', confirm: { server: 'fetch', tool, input } }
    }
  }
  try {
    // Consent and org hosts apply to every hop, also after redirects
    const hostCheck = (h: string): string | null =>
      !consent.hosts?.includes(h) ? t('Access to “{host}” wasn’t allowed', { host: h }) : org?.hosts && !hostAllowed(org.hosts, h) ? t('Your organization doesn’t allow “{name}” in live pages', { name: h }) : null
    const r = await doFetch(entries, { url: req.url, method, headers: req.headers ?? {}, ...(req.body !== undefined ? { body: req.body } : {}) }, vaultSource(), deps.fetch, hostCheck)
    log(r.status >= 400 ? 'tool_error' : write ? 'write' : 'ok', Buffer.byteLength(r.body))
    return { ok: true, result: r }
  } catch (e) {
    if (e instanceof FetchError) return fail(e.code, e.message)
    return fail('unavailable', (e as Error).message)
  }
}

const downloads = new Map<string, number[]>()

/** Storage and files: no consent needed (the page's own data; saving only via the dialog), but declared. */
async function pageOp(c: VersionCtx, req: RuntimeRequest, deps: RuntimeDeps): Promise<RuntimeReply> {
  if (req.op === 'download') {
    if (!c.manifest.capabilities.downloads) return err('not_declared', t('Saving files isn’t declared in the manifest'))
    const name = safeDownloadName(req.filename)
    if (!name) return err('invalid_request', t('File name not allowed (allowed extensions: {extensions})', { extensions: DOWNLOAD_EXTENSIONS.join(', ') }))
    const data = typeof req.data === 'string' ? Buffer.from(req.data, 'utf8') : Buffer.from(req.data.buffer, req.data.byteOffset, req.data.byteLength)
    if (data.byteLength > LIMITS.maxDownloadBytes) return err('too_large', t('File too large (at most {max} MB)', { max: LIMITS.maxDownloadBytes / 1024 / 1024 }))
    const now = deps.now()
    const recent = (downloads.get(c.artifactId) ?? []).filter((t) => now - t < 60_000)
    if (recent.length >= LIMITS.downloadsPerMinute) return err('rate_limited', t('Too many files (at most {count} per minute)', { count: LIMITS.downloadsPerMinute }))
    recent.push(now)
    downloads.set(c.artifactId, recent)
    const saved = await (deps.saveFile ?? realDeps.saveFile!)(name, data)
    appendLog(c.artifactId, { at: new Date(now).toISOString(), server: 'downloads', tool: name, status: saved ? 'ok' : 'cancelled', ms: Math.max(0, deps.now() - now), bytes: data.byteLength })
    // The page doesn't learn the storage location
    return { ok: true, result: { saved: !!saved } }
  }
  if (!c.manifest.capabilities.store) return err('not_declared', t('Storage isn’t declared in the manifest'))
  const sc: StoreCtx = { artifactId: c.artifactId, projectId: c.projectId, rules: c.manifest.capabilities.store.rules }
  try {
    switch (req.op) {
      case 'store.get':
        return { ok: true, result: storeGet(sc, req.path) }
      case 'store.query':
        return { ok: true, result: storeQuery(sc, req.collection, req.query) }
      case 'store.set':
        return { ok: true, result: storeSet(sc, req.path, req.data, !!req.merge, deps.now()) }
      case 'store.add':
        return { ok: true, result: storeAdd(sc, req.collection, req.data, deps.now()) }
      case 'store.delete':
        return { ok: true, result: storeDelete(sc, req.path, deps.now()) }
      default:
        return err('invalid_request', t('Unknown request'))
    }
  } catch (e) {
    if (e instanceof StoreError) return err(e.code, e.message)
    throw e
  }
}

type RoomRequest = Extract<RuntimeRequest, { op: `room.${string}` }>
type AskRequest = Extract<RuntimeRequest, { op: 'ask' | 'ask.cancel' | 'ask.limits' }>

const pushTo = (instance: string) => (push: RuntimePush) => emitUi({ type: 'artifact.push', instance, push })

/** Room: whoever sees the page is in it (presence); only editors send events (topics per manifest) */
function roomOp(c: VersionCtx, req: RoomRequest, deps: RuntimeDeps): RuntimeReply {
  const cap = c.manifest.capabilities.room
  if (!cap) return err('not_declared', t('Rooms aren’t declared in the manifest'))
  const a = { projectId: c.projectId, artifactId: c.artifactId, room: req.room }
  try {
    if (req.op === 'room.join') {
      startRoomTicker()
      joinRoom({ ...a, instance: req.instance, user: storeUserId(c.projectId), level: storeLevel(c.projectId, c.artifactId), topics: cap.topics ?? {}, push: pushTo(req.instance) })
    } else if (req.op === 'room.leave') leaveRoom(a, req.instance)
    else if (req.op === 'room.emit') emitRoom(a, req.instance, req.event, req.data, deps.now())
    else setPresence(a, req.instance, req.state, deps.now())
    return { ok: true, result: null }
  } catch (e) {
    if (e instanceof RoomError) return err(e.code, e.message)
    throw e
  }
}

/** Short answer: its own consent (checkbox "Generate answers"), limits in ask.ts */
async function askOp(c: VersionCtx, req: AskRequest, deps: RuntimeDeps): Promise<RuntimeReply> {
  if (!c.manifest.capabilities.ask) return err('not_declared', t('Answers aren’t declared in the manifest'))
  if (req.op === 'ask.limits') {
    const a = askAvailability(c.projectId)
    return { ok: true, result: { available: !!a.harness, images: false, webSearch: false, maxInputChars: ASK_LIMITS.inputChars, maxOutputChars: ASK_LIMITS.outputChars } }
  }
  if (req.op === 'ask.cancel') {
    cancelAsk(c.artifactId, `${req.instance}:${req.askId}`)
    return { ok: true, result: null }
  }
  const avail = askAvailability(c.projectId)
  if (!avail.harness) return err('not_granted', avail.reason ?? t('Not available'))
  const { consent } = consentFor(c)
  if (!consent) return err('consent_required', t('Consent missing'))
  if (!consent.allow || !consent.ask) return err('not_granted', t('Answers weren’t allowed for this page'))
  const started = deps.now()
  const r = await runAsk(
    { artifactId: c.artifactId, projectId: c.projectId, key: `${req.instance}:${req.askId}`, askId: req.askId, messages: req.messages, system: req.system, now: started },
    pushTo(req.instance)
  )
  const text = r.ok ? r.text : (r.text ?? '')
  appendLog(c.artifactId, { at: new Date(started).toISOString(), server: 'ask', tool: avail.harness, status: r.ok ? 'ok' : r.code === 'cancelled' ? 'cancelled' : r.code, ms: deps.now() - started, bytes: Buffer.byteLength(text) })
  if (r.ok) return { ok: true, result: { text: r.text, truncated: r.truncated } }
  return { ok: false, code: r.code, message: r.message, ...(r.text ? { text: r.text } : {}) } as RuntimeReply
}

/** Page instance closed (channel gone, new page loaded): leave rooms, cancel running answers */
export function closeRuntimeInstance(instance: unknown): void {
  if (typeof instance !== 'string') return
  leaveAllRooms(instance)
  cancelAsksOf(instance)
}

export function resetDownloadLimits(): void {
  downloads.clear()
}

/** Org policy allows changes (with or without asking); no org project = yes */
function orgAllowsWrite(org: { mode: string } | null): boolean {
  return !org || org.mode === 'on' || org.mode === 'auto'
}

/**
 * May this writing call run without confirmation? Only with the checkbox at consent (or the older
 * "always allow" per tool) and only as long as the setting and org policy currently allow it – if one of them gets
 * stricter, every call asks again. The call goes into the log either way.
 */
function writesWithoutAsking(c: VersionCtx, consent: RuntimeConsent, key: string): boolean {
  if (!consent.autoWrite && !consent.alwaysWrite?.includes(key)) return false
  return autoWriteFor(getRepo(), c.projectId)
}

// One-time grants for writing calls (UI → confirmWrite), per artifact, manifest, tool and input
const WRITE_GRANT_MS = 60_000
const writeGrants = new Map<string, number>()
const grantKey = (artifactId: string, checksum: string, server: string, tool: string, input: Record<string, unknown>) =>
  `${artifactId}|${checksum}|${server}/${tool}|${cacheKey('', tool, input)}`

function takeWriteGrant(artifactId: string, checksum: string, server: string, tool: string, input: Record<string, unknown>, now: number): boolean {
  const k = grantKey(artifactId, checksum, server, tool, input)
  const until = writeGrants.get(k)
  writeGrants.delete(k)
  return until !== undefined && until >= now
}

/**
 * The UI's answer to confirm_required. Only for tools that were allowed at consent. "always" turns on
 * "without asking" for the whole page (stored in the consent, revoking deletes it too) – only if that is
 * allowed here; otherwise the grant applies once, as without "always".
 */
export function confirmRuntimeWrite(artifactId: string, version: number, d: unknown, now = Date.now()): void {
  const c = versionCtx(artifactId, version)
  if (!c || !isPlainObject(d) || typeof d.server !== 'string' || typeof d.tool !== 'string' || !isPlainObject(d.input ?? {})) return
  const { consent } = consentFor(c)
  const k = `${d.server}/${d.tool}`
  // fetch: tool = "METHOD host", the host must have been allowed at consent
  const fetchHost = d.server === 'fetch' ? /^[A-Z]+ ([a-z0-9.-]+)$/.exec(d.tool)?.[1] : null
  if (!consent?.allow || !(fetchHost ? consent.hosts?.includes(fetchHost) : consent.tools.includes(k))) return
  if (d.always === true && autoWriteFor(getRepo(), c.projectId)) {
    setConsent(artifactId, c.checksum, { ...consent, autoWrite: true })
    return
  }
  for (const [key, until] of writeGrants) if (until < now) writeGrants.delete(key)
  writeGrants.set(grantKey(artifactId, c.checksum, d.server, d.tool, (d.input ?? {}) as Record<string, unknown>), now + WRITE_GRANT_MS)
}
