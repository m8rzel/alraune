// Read links (phase 2): sealed snapshot of a project. The link key is only in the fragment of the
// address (#…) and otherwise only in this device's vault – the server never sees it.
// The snapshot contains project title, thread titles, message text, plus docs (Markdown) and designs (board HTML).
// No paths, no metadata.
// Variant "Share as copy": only one thread (threadId) – which one is remembered only by this device (like the key).
// Besides that, a link can show only a doc or only a design; for the whole project, docs and designs go along
// (link-content.ts: Markdown, manifest + board HTML, images embedded up to limits).
// A single artifact of any kind (target 'artifact', link-artifact.ts): designs like 'design', otherwise page, Markdown,
// PDF, image or text. "Link follows the latest version" (follow): this device re-uploads by itself on a new version;
// live pages only with a captured state from the preview, at most every 15 minutes and only on changed content.
import { createHash, randomBytes } from 'node:crypto'
import {
  b64, isPasswordLink, linkUrl as protocolLinkUrl, newKey, resealPasswordLink, sealLink, sealLinkWithPassword, SERVER_FEATURE_ARTIFACT_LINKS,
  SERVER_FEATURE_LINK_SCRIPTS, SERVER_FEATURE_LINK_FILES, LINK_FILES_SNAPSHOT_MAX_BYTES, unb64,
  type LinkSnapshot, type LinkWire, type SpaceRole
} from '@protocol'
import type { ArtifactLinkInfo, LinkCreateOptions, LinkTarget, LinkTargetOption, RenderedPage, ShareLink } from '@shared/api/share'
import { neutralizePaths, withoutLocalPaths } from '@shared/attachments'
import type { Repo } from '../db/repo'
import type { DocKey } from './collab-local'
import type { SyncEngine } from './engine'
import { SyncHttpError } from './client'
import { canWrite } from './keyring'
import { artifactFor, artifactLinkInfo, artifactRow } from './link-artifact'
import { newFileBudget, type FileBudget } from './link-files'
import { LINK_SNAPSHOT_MAX_BYTES, designDir, docsFor, designsFor, linkTargetOptions, newImageBudget, targetTitle } from './link-content'
import { vaultGet, vaultSet } from './vault'
import { localeTag, t } from '@shared/i18n'

/** A link's address: key only in the fragment (never goes to the server) */
export function linkUrl(server: string, id: string, key: Uint8Array): string {
  return protocolLinkUrl(server, id, b64(key))
}

export const newLinkId = (): string => 'lnk_' + b64(randomBytes(12))

const ROLE_MAP: Record<string, 'user' | 'assistant'> = { user: 'user', thread: 'assistant', coordinator: 'assistant', assistant: 'assistant' }

const isStreaming = (meta: string): boolean => {
  try {
    return (JSON.parse(meta || '{}') as { streaming?: unknown }).streaming === true
  } catch {
    return false
  }
}


/** A link's target from the call: text = thread ID (older call), null = whole project */
export function toTarget(raw: string | LinkTarget | null | undefined): LinkTarget | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'string') return { kind: 'thread', id: raw }
  if (typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || !['thread', 'doc', 'design', 'artifact'].includes(raw.kind)) throw new Error(t('Invalid link target'))
  return { kind: raw.kind, id: raw.id }
}

const mb = (n: number): string => (n / 1_000_000).toLocaleString(localeTag(), { maximumFractionDigits: 1 })

/** Captured state from the UI: only text and timestamp, nothing else (null = none) */
export function renderedOf(v: unknown): RenderedPage | null {
  const r = v as { html?: unknown; at?: unknown } | null | undefined
  return r && typeof r === 'object' && typeof r.html === 'string' && typeof r.at === 'string' ? { html: r.html, at: r.at } : null
}

/** Check options when creating from the UI; "Run scripts" is on unless explicitly false */
export function linkCreateOptionsOf(v: unknown): LinkCreateOptions {
  const o = (v && typeof v === 'object' ? v : {}) as { follow?: unknown; rendered?: unknown; scripts?: unknown }
  return { follow: o.follow === true, rendered: renderedOf(o.rendered), scripts: o.scripts !== false }
}

/**
 * Snapshot: title, threads with finished text messages, for the whole project also docs and designs.
 * target: null = whole project; thread ("Share as copy"), doc or design = only that one, the title is then its title.
 * dataDir: data folder (designs live under <dataDir>/artifacts); empty = without designs.
 * Too large (LINK_SNAPSHOT_MAX_BYTES): first without embedded images, then an error with a note.
 * Target 'artifact': a design yields scope 'design', everything else scope 'artifact'; rendered = captured state of the
 * preview (only for HTML pages). scripts: option "Run scripts" (pages without live runtime and boards keep
 * their scripts; the web view runs them in an isolated frame).
 */
export function buildSnapshot(
  repo: Repo,
  projectId: string,
  now = new Date().toISOString(),
  target: string | LinkTarget | null = null,
  dataDir = '',
  rendered: RenderedPage | null = null,
  scripts = false,
  large = false
): LinkSnapshot {
  // large: server accepts large links (SERVER_FEATURE_LINK_FILES) – higher limits for everything, files only with scripts
  const files = (): FileBudget | null => (scripts && large ? newFileBudget() : null)
  let tgt = toTarget(target)
  const p = repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name: string } | undefined
  if (!p) throw new Error(t('Project not found'))
  if (tgt?.kind === 'artifact') {
    const a = artifactRow(repo, tgt.id)
    if (!a || a.project_id !== projectId) throw new Error(t('Artifact not found'))
    if (a.kind === 'html' && designDir(dataDir, a)) tgt = { kind: 'design', id: tgt.id }
    else {
      for (const images of [true, false]) {
        const artifact = artifactFor(repo, dataDir, projectId, tgt.id, rendered, newImageBudget(images, large), scripts, files())
        const snap: LinkSnapshot = { v: 1, title: artifact.title, createdAt: now, threads: [], scope: 'artifact', artifact }
        if (fits(snap, images && artifact.type === 'html', large)) return snap
      }
      throw new Error(t('The snapshot is too large'))
    }
  }
  if (tgt?.kind === 'doc') {
    const docs = docsFor(repo, projectId, tgt.id)
    return checkSize({ v: 1, title: docs[0].title, createdAt: now, threads: [], scope: 'doc', docs }, large)
  }
  if (tgt?.kind === 'design') {
    for (const images of [true, false]) {
      const designs = designsFor(repo, dataDir, projectId, tgt.id, newImageBudget(images, large), scripts, files())
      const snap: LinkSnapshot = { v: 1, title: designs[0].title, createdAt: now, threads: [], scope: 'design', designs }
      if (fits(snap, images, large)) return snap
    }
    throw new Error(t('The snapshot is too large'))
  }
  const base = threadSnapshot(repo, projectId, p.name, now, tgt?.id ?? null)
  if (tgt) return checkSize(base, large)
  const docs = docsFor(repo, projectId)
  if (docs.length) base.docs = docs
  for (const images of [true, false]) {
    const designs = designsFor(repo, dataDir, projectId, null, newImageBudget(images, large), scripts, files())
    const snap: LinkSnapshot = designs.length ? { ...base, designs } : base
    if (fits(snap, images && designs.length > 0, large)) return snap
  }
  throw new Error(t('The snapshot is too large'))
}

/** Does the snapshot fit? retry: there is still a version without images that can be smaller (then false instead of an error) */
function fits(snap: LinkSnapshot, retry: boolean, large = false): boolean {
  const size = Buffer.byteLength(JSON.stringify(snap), 'utf8')
  // with files the server accepts larger links (SERVER_FEATURE_LINK_FILES)
  const max = large || snapshotHasFiles(snap) ? LINK_FILES_SNAPSHOT_MAX_BYTES : LINK_SNAPSHOT_MAX_BYTES
  if (size <= max) return true
  if (retry) return false
  throw new Error(
    snap.scope === 'doc' || snap.scope === 'design' || snap.scope === 'artifact' || snap.copy
      ? t('The snapshot is too large ({size} MB, at most {max} MB). Please shorten the content.', { size: mb(size), max: mb(max) })
      : t('The snapshot is too large ({size} MB, at most {max} MB). Please share just one thread, doc or design.', { size: mb(size), max: mb(max) })
  )
}

const snapshotHasFiles = (snap: LinkSnapshot): boolean => !!snap.artifact?.files || !!snap.designs?.some((d) => d.files)

function checkSize(snap: LinkSnapshot, large = false): LinkSnapshot {
  fits(snap, false, large)
  return snap
}

/** Threads and their finished text messages; threadId: only this thread ("Share as copy", copy: true) */
function threadSnapshot(repo: Repo, projectId: string, projectName: string, now: string, threadId: string | null): LinkSnapshot {
  const p = { name: projectName }
  const threads = (
    threadId
      ? repo.db.prepare('SELECT id, title FROM threads WHERE project_id = ? AND id = ?').all(projectId, threadId)
      : repo.db.prepare('SELECT id, title FROM threads WHERE project_id = ? ORDER BY created_at').all(projectId)
  ) as { id: string; title: string }[]
  if (threadId && !threads.length) throw new Error(t('Thread not found'))
  const msgs = repo.db
    .prepare("SELECT thread_id, role, content, meta, created_at FROM messages WHERE project_id = ? AND kind = 'text' AND thread_id IS NOT NULL ORDER BY created_at")
    .all(projectId) as { thread_id: string; role: string; content: string; meta: string; created_at: string }[]
  const by = new Map<string, LinkSnapshot['threads'][number]['messages']>()
  for (const m of msgs) {
    if (threadId && m.thread_id !== threadId) continue
    const role = ROLE_MAP[m.role]
    // as when sharing with people: attachment block removed, paths in the text shortened to the file name
    const text = neutralizePaths(withoutLocalPaths(m.content))
    if (!role || isStreaming(m.meta) || !text.trim()) continue
    const list = by.get(m.thread_id) ?? []
    list.push({ role, text, at: m.created_at })
    by.set(m.thread_id, list)
  }
  const title = threadId ? threads[0].title : p.name
  const snap: LinkSnapshot = { v: 1, title, createdAt: now, threads: threads.map((t) => ({ id: t.id, title: t.title, messages: by.get(t.id) ?? [] })) }
  if (threadId) snap.copy = true
  return snap
}

/** Vault entry per link: fragment key, for password links as { k, c } with the content key C for updating */
type KeyEntry = string | { k: string; c: string }
type KeyStore = Record<string, KeyEntry>
const fragmentKey = (e: KeyEntry | undefined): string | undefined => (typeof e === 'object' && e ? e.k : e)
/** Minimum length of a link password (the fragment remains the actual key; the password is the second hurdle) */
export const MIN_LINK_PASSWORD = 8
type ThreadStore = Record<string, string>
type TargetStore = Record<string, LinkTarget>
function checkDays(days: number | null): void {
  if (days !== null && !(typeof days === 'number' && Number.isFinite(days) && days > 0 && days <= 3650)) throw new Error(t('Invalid expiry'))
}
/** Link → thread, if the link only shows one thread as a copy (this device only; no secrets, hence not in the vault) */
const THREADS_KEY = 'share.linkThreads'
/** Link → doc or design, if the link only shows that (like THREADS_KEY; threads stay there so older entries remain valid) */
const TARGETS_KEY = 'share.linkTargets'
/** Link → state at the last upload, if it follows the latest version (this device only) */
const FOLLOW_KEY = 'share.linkFollow'
/**
 * Links with the option "Run scripts" (this device only). New links get it by default; links from before the
 * option are not in the list and stay without scripts when updating and following, as created.
 */
const SCRIPTS_KEY = 'share.linkScripts'
/** Live pages: re-upload at most this often */
export const FOLLOW_LIVE_INTERVAL_MS = 15 * 60_000
/** version: version of the target at the last upload; hash: content (without timestamps); at: last sync (ms) */
interface FollowEntry {
  version: number
  hash: string
  at: number
  /** Last attempt failed temporarily (offline, server error): not again before FOLLOW_RETRY_MS */
  failedAt?: number
}
/** After a temporary error, retry this late at the earliest */
export const FOLLOW_RETRY_MS = 5 * 60_000

/**
 * How to handle an error when catching up: 'drop' = the link no longer exists or has expired (entry gone),
 * 'later' = temporary (network, server, sign-in), 'skip' = it is due to this state (too large, moved) – only the
 * next version tries again.
 */
/** The server's "link not found": older servers German, newer ones English (the app translates it per language) */
const LINK_NOT_FOUND = new Set(['Link nicht gefunden', 'Link not found'])

export function followFailure(e: unknown): 'drop' | 'later' | 'skip' {
  // Only a response from the server itself counts as "gone": a raw 404 (proxy, wrong address) or a dormant
  // password link ("… or deleted") can become valid again. Other rejections (missing permissions, too large) are due to the state.
  if (e instanceof SyncHttpError) {
    if (e.status === 410 || (e.status === 404 && LINK_NOT_FOUND.has(e.message))) return 'drop'
    if (e.status >= 400 && e.status < 500 && ![401, 404, 408, 426, 429].includes(e.status)) return 'skip'
    return 'later'
  }
  if (e instanceof Error && LINK_NOT_FOUND.has(e.message)) return 'drop'
  if (e instanceof TypeError) return 'later'
  return 'skip'
}
type FollowStore = Record<string, FollowEntry>

/** Checksum of a snapshot's content without timestamps: equal = nothing new to upload */
export function snapshotHash(snap: LinkSnapshot): string {
  const copy: LinkSnapshot = { ...snap, createdAt: '' }
  if (copy.artifact) copy.artifact = { ...copy.artifact, renderedAt: undefined }
  return createHash('sha256').update(JSON.stringify(copy)).digest('hex')
}

/** Why this role may not create a link – null if it may. Guests never; otherwise only with write permission (like the server). */
export function linkCreateBlock(role: SpaceRole | null | undefined): string | null {
  if (role === 'guest') return t('Guests can\'t create links')
  if (!canWrite(role)) return t('Only members with write access can create links')
  return null
}

export class LinkService {
  /**
   * dataDir: data folder (designs under <dataDir>/artifacts); empty = links without designs.
   * render: run a script page without live runtime invisibly and capture the state (links-render.ts; missing in tests)
   */
  constructor(
    private engine: SyncEngine,
    private repo: Repo,
    private emit: () => void,
    private dataDir = '',
    private render: ((artifactId: string, version: number) => Promise<RenderedPage | null>) | null = null
  ) {}

  /**
   * State for a script page without a given state: render invisibly (only without live runtime – its data is only
   * available in the open preview). null = source without scripts.
   */
  private async autoRender(t: LinkTarget | null, given: RenderedPage | null, scripts = false): Promise<RenderedPage | null> {
    if (given || t?.kind !== 'artifact' || !this.render) return given
    const info = artifactLinkInfo(this.repo, this.dataDir, t.id)
    // With "Run scripts" a page without live runtime runs by itself – no invisible rendering needed
    if (info.type !== 'html' || !info.live || info.runtime || scripts) return null
    return this.render(t.id, this.targetVersion(t)).catch(() => null)
  }

  private keys(): KeyStore {
    const raw = vaultGet(this.repo, 'links')
    try {
      return raw ? (JSON.parse(raw) as KeyStore) : {}
    } catch {
      return {}
    }
  }

  private setKey(id: string, key: KeyEntry | null): void {
    const all = this.keys()
    if (key) all[id] = key
    else delete all[id]
    vaultSet(this.repo, 'links', JSON.stringify(all))
  }

  private threads(): ThreadStore {
    return this.repo.getSetting<ThreadStore>(THREADS_KEY, {})
  }

  private setThread(id: string, threadId: string | null): void {
    const all = this.threads()
    if (threadId) all[id] = threadId
    else if (id in all) delete all[id]
    else return
    this.repo.setSetting(THREADS_KEY, all)
  }

  /** A link's target (null = whole project): thread from THREADS_KEY, doc/design from TARGETS_KEY */
  private target(id: string): LinkTarget | null {
    const threadId = this.threads()[id]
    if (threadId) return { kind: 'thread', id: threadId }
    const t = this.repo.getSetting<TargetStore>(TARGETS_KEY, {})[id]
    return t && (t.kind === 'doc' || t.kind === 'design' || t.kind === 'artifact') && typeof t.id === 'string' ? t : null
  }

  /** This link's "Run scripts" option (chosen when creating; older links without entry: off) */
  scriptsOf(id: string): boolean {
    return !!this.repo.getSetting<Record<string, true>>(SCRIPTS_KEY, {})[id]
  }

  private setScripts(id: string, on: boolean): void {
    const all = this.repo.getSetting<Record<string, true>>(SCRIPTS_KEY, {})
    if (on) all[id] = true
    else if (id in all) delete all[id]
    else return
    this.repo.setSetting(SCRIPTS_KEY, all)
  }

  private setTarget(id: string, target: LinkTarget | null): void {
    this.setThread(id, target?.kind === 'thread' ? target.id : null)
    const all = this.repo.getSetting<TargetStore>(TARGETS_KEY, {})
    if (target && target.kind !== 'thread') all[id] = target
    else if (id in all) delete all[id]
    else return
    this.repo.setSetting(TARGETS_KEY, all)
  }

  private toShare(l: LinkWire): ShareLink {
    const e = this.keys()[l.id]
    const k = fragmentKey(e)
    const server = this.engine.serverUrl()
    const target = this.target(l.id)
    const title = target ? targetTitle(this.repo, target.kind, target.id) : null
    return {
      id: l.id, url: k && server ? linkUrl(server, l.id, unb64(k)) : null, createdAt: l.createdAt, updatedAt: l.updatedAt, expiresAt: l.expiresAt,
      hasPassword: typeof e === 'object' && e !== null,
      threadId: target?.kind === 'thread' ? target.id : null,
      threadTitle: target?.kind === 'thread' ? title : null,
      target: target ? { kind: target.kind, id: target.id, title } : null,
      follow: l.id in this.follows()
    }
  }

  private follows(): FollowStore {
    return this.repo.getSetting<FollowStore>(FOLLOW_KEY, {})
  }

  private setFollow(id: string, entry: FollowEntry | null): void {
    const all = this.follows()
    if (entry) all[id] = entry
    else if (id in all) delete all[id]
    else return
    this.repo.setSetting(FOLLOW_KEY, all)
  }

  /** Current version of the target (artifact or doc); 0 = unknown or deleted */
  private targetVersion(t: LinkTarget | null): number {
    if (!t || t.kind === 'thread') return 0
    const row = (t.kind === 'doc' ? this.repo.db.prepare('SELECT version FROM hub_docs WHERE id = ?') : this.repo.db.prepare('SELECT version FROM artifacts WHERE id = ?')).get(t.id) as
      | { version: number }
      | undefined
    return row?.version ?? 0
  }

  /** What a link of this artifact would show (link button in the artifact header) */
  artifactInfo(artifactId: string): ArtifactLinkInfo {
    return artifactLinkInfo(this.repo, this.dataDir, artifactId)
  }

  /** What a link of this project can show (selection in the share dialog) */
  targets(projectId: string): LinkTargetOption[] {
    return linkTargetOptions(this.repo, this.dataDir, projectId)
  }

  async listFor(objectId: string): Promise<ShareLink[]> {
    const all = await this.engine.http().req<LinkWire[]>('GET', '/v1/links')
    return all.filter((l) => l.object === objectId).map((l) => this.toShare(l))
  }

  /**
   * target: null = whole project; text = only this thread as a copy (older call); { kind, id } = only this thread,
   * this doc or this design. password: optional, then the recipient additionally needs the password
   */
  async create(
    projectId: string,
    expiresInDays: number | null,
    rawTarget: string | LinkTarget | null = null,
    password: string | null = null,
    options: LinkCreateOptions | null = null
  ): Promise<ShareLink> {
    checkDays(expiresInDays)
    if (password && password.length < MIN_LINK_PASSWORD) throw new Error(t('The password needs at least {count} characters', { count: MIN_LINK_PASSWORD }))
    const target = toTarget(rawTarget)
    const follow = options?.follow === true && !!target && target.kind !== 'thread'
    // Permissions per artifact or doc: whoever may only read or comment there does not create a read link for it
    if (target && target.kind !== 'thread') {
      const key: DocKey = target.kind === 'doc' ? `doc:${target.id}` : `design:${target.id}`
      if (this.engine.lockedDocs(projectId).get(key)) throw new Error(t('You only have limited rights for this item – read links can be created by those who can edit it.'))
    }
    // Only a newer web view shows single artifacts: check before everything else (also before the invisible rendering)
    if (target?.kind === 'artifact') {
      const type = artifactLinkInfo(this.repo, this.dataDir, target.id).type
      if (type && type !== 'design') await this.requireArtifactLinks()
    }
    // A link hangs on an object on the server: sync the project for it (private, if still local)
    // First the snapshot (also checks whether thread, doc or design belong to the project), only then create something on the server
    const wanted = options?.scripts !== false
    const scripts = await this.scriptsUsable(wanted)
    const snapshot = buildSnapshot(this.repo, projectId, undefined, target, this.dataDir, await this.autoRender(target, options?.rendered ?? null, scripts), scripts, await this.largeLinks())
    const row = await this.engine.ensureObject(projectId)
    // Role in the space known (shared project): check up front instead of letting the server reject it first
    const role = this.engine.space(row.space_id)?.role
    const blocked = role ? linkCreateBlock(role) : null
    if (blocked) throw new Error(blocked)
    const id = newLinkId()
    const key = await newKey()
    let body: string
    let entry: KeyEntry = b64(key)
    if (password) {
      const sealed = await sealLinkWithPassword(b64(key), id, snapshot, password)
      body = sealed.body
      entry = { k: b64(key), c: sealed.contentKey }
    } else body = await sealLink(b64(key), id, snapshot)
    const expiresAt = expiresInDays === null ? null : new Date(this.engine.serverNow() + expiresInDays * 86_400_000).toISOString()
    // Secure the key before uploading: otherwise there would be a link whose address nobody knows anymore
    this.setKey(id, entry)
    this.setTarget(id, target)
    this.setScripts(id, wanted)
    if (follow) this.setFollow(id, { version: this.targetVersion(target), hash: snapshotHash(snapshot), at: Date.now() })
    let l: LinkWire
    try {
      l = await this.engine.http().req<LinkWire>('POST', '/v1/links', { id, object: row.object_id, body, expiresAt })
    } catch (e) {
      this.setKey(id, null)
      this.setTarget(id, null)
      this.setScripts(id, false)
      this.setFollow(id, null)
      throw e
    }
    this.emit()
    return this.toShare(l)
  }

  /**
   * Scripts only if the server's web view can show them safely in the isolated frame (capability
   * link-scripts). Older servers or unknown capabilities (/v1/info currently unreachable): rendered state as before.
   */
  private async scriptsUsable(wanted: boolean): Promise<boolean> {
    return wanted && (await this.engine.serverFeature(SERVER_FEATURE_LINK_SCRIPTS)) === true
  }

  /**
   * Server accepts large links and the web view embeds files (SERVER_FEATURE_LINK_FILES): then the large
   * limits apply to every snapshot (images, PDFs, captured states), with scripts the page's files go along.
   */
  private async largeLinks(): Promise<boolean> {
    return (await this.engine.serverFeature(SERVER_FEATURE_LINK_FILES)) === true
  }

  /** Does the server show links to single artifacts? Otherwise a clear message instead of a link the web view does not know */
  private async requireArtifactLinks(): Promise<void> {
    const ok = await this.engine.serverFeature(SERVER_FEATURE_ARTIFACT_LINKS)
    if (ok === true) return
    if (ok === null) throw new Error(t('The server is not reachable right now – please try again in a moment'))
    throw new Error(t('Your server doesn\'t support read links to single pages, files and images yet. Please update the server – designs, docs and threads already work.'))
  }

  /** Project (local ID) of a link on the server; list: already fetched list of own links */
  private async projectOf(linkId: string, list: LinkWire[] | null = null): Promise<string> {
    const cur = (list ?? (await this.engine.http().req<LinkWire[]>('GET', '/v1/links'))).find((l) => l.id === linkId)
    if (!cur) throw new Error(t('Link not found'))
    const row = this.repo.db.prepare('SELECT local_id FROM sync_objects WHERE object_id = ?').get(cur.object) as { local_id: string } | undefined
    if (!row) throw new Error(t('This link\'s project is not synced here'))
    return row.local_id
  }

  /** rendered: captured state of the preview (live and script pages); without it such a page shows the source without scripts */
  async refresh(linkId: string, rendered: RenderedPage | null = null): Promise<ShareLink> {
    if (!this.keys()[linkId]) throw new Error(t('This link was created on another device – it can only be updated there'))
    const target = this.target(linkId)
    const projectId = await this.projectOf(linkId)
    const scripts = await this.scriptsUsable(this.scriptsOf(linkId))
    const snapshot = buildSnapshot(this.repo, projectId, undefined, target, this.dataDir, await this.autoRender(target, rendered, scripts), scripts, await this.largeLinks())
    if (snapshot.scope === 'artifact') await this.requireArtifactLinks()
    const l = await this.upload(linkId, snapshot)
    const f = this.follows()[linkId]
    if (f) this.setFollow(linkId, { version: this.targetVersion(target), hash: snapshotHash(snapshot), at: Date.now() })
    return l
  }

  /** Upload a new snapshot under the same address */
  private async upload(linkId: string, snapshot: LinkSnapshot): Promise<ShareLink> {
    const e = this.keys()[linkId]
    if (!e) throw new Error(t('This link was created on another device – it can only be updated there'))
    let body: string
    if (typeof e === 'object') {
      // Password link: salt and sealed C stay, only the content is sealed anew
      const prev = await this.engine.http().req<{ body: string }>('GET', `/v1/links/${encodeURIComponent(linkId)}/body`)
      if (!isPasswordLink(prev.body)) throw new Error(t('The link on the server doesn\'t match the entry on this device'))
      body = await resealPasswordLink(prev.body, e.c, linkId, snapshot)
    } else body = await sealLink(e, linkId, snapshot)
    const l = await this.engine.http().req<LinkWire>('PUT', `/v1/links/${encodeURIComponent(linkId)}`, { body })
    this.emit()
    return this.toShare(l)
  }

  /** Change expiry afterwards (expiresInDays from now; null = no expiry). The server rejects expired links (410). */
  async setExpiry(linkId: string, expiresInDays: number | null): Promise<ShareLink> {
    checkDays(expiresInDays)
    const expiresAt = expiresInDays === null ? null : new Date(this.engine.serverNow() + expiresInDays * 86_400_000).toISOString()
    const l = await this.engine.http().req<LinkWire>('PUT', `/v1/links/${encodeURIComponent(linkId)}`, { expiresAt })
    this.emit()
    return this.toShare(l)
  }

  async remove(linkId: string): Promise<boolean> {
    await this.engine.http().req('DELETE', `/v1/links/${encodeURIComponent(linkId)}`)
    this.setKey(linkId, null)
    this.setTarget(linkId, null)
    this.setFollow(linkId, null)
    this.setScripts(linkId, false)
    this.emit()
    return true
  }

  // ---------- "Link follows the latest version" ----------

  /** Is the target a live page (live runtime: state only from the open preview)? */
  private isLiveTarget(t: LinkTarget | null): boolean {
    return t?.kind === 'artifact' && artifactLinkInfo(this.repo, this.dataDir, t.id).runtime
  }

  private following: Promise<void> = Promise.resolve()

  /**
   * After changes (event project.updated): re-upload following links whose target has a new version –
   * only if the content really changed. Not live pages here (followRendered, with state from the preview).
   * Runs sequentially and quietly: link gone or expired → entry removed; temporary error → retry at the earliest
   * after FOLLOW_RETRY_MS; content error (too large, moved) → only again on the next version.
   */
  followChanges(now = Date.now()): Promise<void> {
    this.following = this.following.then(async () => {
      let list: LinkWire[] | null = null
      for (const [linkId, f] of Object.entries(this.follows())) {
        const t = this.target(linkId)
        if (!t) {
          this.setFollow(linkId, null)
          continue
        }
        const version = this.targetVersion(t)
        if (!version || version === f.version || this.isLiveTarget(t)) continue
        if (f.failedAt && now - f.failedAt < FOLLOW_RETRY_MS) continue
        try {
          list ??= await this.engine.http().req<LinkWire[]>('GET', '/v1/links')
          const projectId = await this.projectOf(linkId, list)
          const scripts = await this.scriptsUsable(this.scriptsOf(linkId))
          const snapshot = buildSnapshot(this.repo, projectId, undefined, t, this.dataDir, await this.autoRender(t, null, scripts), scripts, await this.largeLinks())
          const hash = snapshotHash(snapshot)
          if (hash !== f.hash) await this.upload(linkId, snapshot)
          this.setFollow(linkId, { version, hash, at: now })
        } catch (e) {
          const how = followFailure(e)
          if (how === 'drop') this.setFollow(linkId, null)
          else if (how === 'later') this.setFollow(linkId, { ...f, failedAt: now })
          else this.setFollow(linkId, { ...f, version, at: now })
        }
      }
    })
    return this.following
  }

  /** Following links to this live page whose interval has elapsed */
  private dueLive(artifactId: string, now: number): string[] {
    return Object.entries(this.follows())
      .filter(([linkId, f]) => {
        const t = this.target(linkId)
        return t?.kind === 'artifact' && t.id === artifactId && now - f.at >= FOLLOW_LIVE_INTERVAL_MS
      })
      .map(([linkId]) => linkId)
  }

  /** Is an update due for this live page? (The preview only captures its state then.) */
  followDue(artifactId: string, now = Date.now()): boolean {
    return this.isLiveTarget({ kind: 'artifact', id: artifactId }) && this.dueLive(artifactId, now).length > 0
  }

  /** Captured state of a live page: re-upload due following links if the content changed */
  async followRendered(artifactId: string, rendered: RenderedPage, now = Date.now()): Promise<number> {
    let done = 0
    for (const linkId of this.dueLive(artifactId, now)) {
      const t = this.target(linkId)
      const f = this.follows()[linkId]
      if (!t || !f) continue
      try {
        const scripts = await this.scriptsUsable(this.scriptsOf(linkId))
        const snapshot = buildSnapshot(this.repo, await this.projectOf(linkId), undefined, t, this.dataDir, rendered, scripts, await this.largeLinks())
        const hash = snapshotHash(snapshot)
        if (hash !== f.hash) {
          await this.upload(linkId, snapshot)
          done++
        }
        this.setFollow(linkId, { version: this.targetVersion(t), hash, at: now })
      } catch (e) {
        // gone or expired: remove entry; otherwise do not retry every minute
        if (followFailure(e) === 'drop') this.setFollow(linkId, null)
        else this.setFollow(linkId, { ...f, at: now })
      }
    }
    return done
  }
}
