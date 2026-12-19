// Lese-Links (Phase 2): verschlossene Momentaufnahme eines Projekts. Der Link-Schlüssel steht nur im Fragment der
// Adresse (#…) und liegt sonst nur im Tresor dieses Geräts – der Server sieht ihn nie.
// Die Momentaufnahme enthält Projekt-Titel, Thread-Titel, Nachrichtentext, dazu Docs (Markdown) und Designs (Board-HTML).
// Keine Pfade, keine Metadaten.
// Variante „Als Kopie teilen“: nur ein Thread (threadId) – welcher, merkt sich nur dieses Gerät (wie den Schlüssel).
// Daneben kann ein Link nur ein Doc oder nur ein Design zeigen; zum ganzen Projekt gehören Docs und Designs mit
// (link-content.ts: Markdown, Manifest + Board-HTML, Bilder bis zu Grenzen eingebettet).
import { randomBytes } from 'node:crypto'
import { b64, isPasswordLink, linkUrl as protocolLinkUrl, newKey, resealPasswordLink, sealLink, sealLinkWithPassword, unb64, type LinkSnapshot, type LinkWire, type SpaceRole } from '@protocol'
import type { LinkTarget, LinkTargetOption, ShareLink } from '@shared/api/share'
import { neutralizePaths, withoutLocalPaths } from '@shared/attachments'
import type { Repo } from '../db/repo'
import type { SyncEngine } from './engine'
import { canWrite } from './keyring'
import { LINK_SNAPSHOT_MAX_BYTES, docsFor, designsFor, linkTargetOptions, newImageBudget, targetTitle } from './link-content'
import { vaultGet, vaultSet } from './vault'

/** Adresse eines Links: Schlüssel nur im Fragment (geht nie an den Server) */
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


/** Ziel eines Links aus dem Aufruf: Text = Thread-ID (älterer Aufruf), null = ganzes Projekt */
export function toTarget(raw: string | LinkTarget | null | undefined): LinkTarget | null {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'string') return { kind: 'thread', id: raw }
  if (typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || !['thread', 'doc', 'design'].includes(raw.kind)) throw new Error('Ungültiges Ziel für den Link')
  return { kind: raw.kind, id: raw.id }
}

const mb = (n: number): string => (n / 1_000_000).toLocaleString('de-DE', { maximumFractionDigits: 1 })

/**
 * Momentaufnahme: Titel, Threads mit fertigen Text-Nachrichten, beim ganzen Projekt auch Docs und Designs.
 * target: null = ganzes Projekt; Thread („Als Kopie teilen“), Doc oder Design = nur dieses, Titel ist dann dessen Titel.
 * dataDir: Datenordner (Designs liegen unter <dataDir>/artifacts); leer = ohne Designs.
 * Zu groß (LINK_SNAPSHOT_MAX_BYTES): erst ohne eingebettete Bilder, dann Fehler mit Hinweis.
 */
export function buildSnapshot(
  repo: Repo,
  projectId: string,
  now = new Date().toISOString(),
  target: string | LinkTarget | null = null,
  dataDir = ''
): LinkSnapshot {
  const t = toTarget(target)
  const p = repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name: string } | undefined
  if (!p) throw new Error('Projekt nicht gefunden')
  if (t?.kind === 'doc') {
    const docs = docsFor(repo, projectId, t.id)
    return checkSize({ v: 1, title: docs[0].title, createdAt: now, threads: [], scope: 'doc', docs })
  }
  if (t?.kind === 'design') {
    for (const images of [true, false]) {
      const designs = designsFor(repo, dataDir, projectId, t.id, newImageBudget(images))
      const snap: LinkSnapshot = { v: 1, title: designs[0].title, createdAt: now, threads: [], scope: 'design', designs }
      if (fits(snap, images)) return snap
    }
    throw new Error('Die Momentaufnahme ist zu groß')
  }
  const base = threadSnapshot(repo, projectId, p.name, now, t?.id ?? null)
  if (t) return checkSize(base)
  const docs = docsFor(repo, projectId)
  if (docs.length) base.docs = docs
  for (const images of [true, false]) {
    const designs = designsFor(repo, dataDir, projectId, null, newImageBudget(images))
    const snap: LinkSnapshot = designs.length ? { ...base, designs } : base
    if (fits(snap, images && designs.length > 0)) return snap
  }
  throw new Error('Die Momentaufnahme ist zu groß')
}

/** Passt die Momentaufnahme? retry: es gibt noch eine Fassung ohne Bilder, die kleiner sein kann (dann false statt Fehler) */
function fits(snap: LinkSnapshot, retry: boolean): boolean {
  const size = Buffer.byteLength(JSON.stringify(snap), 'utf8')
  if (size <= LINK_SNAPSHOT_MAX_BYTES) return true
  if (retry) return false
  throw new Error(
    `Die Momentaufnahme ist zu groß (${mb(size)} MB, höchstens ${mb(LINK_SNAPSHOT_MAX_BYTES)} MB). ` +
      (snap.scope === 'doc' || snap.scope === 'design' || snap.copy ? 'Bitte Inhalt kürzen.' : 'Bitte nur einen Thread, ein Doc oder ein Design teilen.')
  )
}

function checkSize(snap: LinkSnapshot): LinkSnapshot {
  fits(snap, false)
  return snap
}

/** Threads und ihre fertigen Text-Nachrichten; threadId: nur dieser Thread („Als Kopie teilen“, copy: true) */
function threadSnapshot(repo: Repo, projectId: string, projectName: string, now: string, threadId: string | null): LinkSnapshot {
  const p = { name: projectName }
  const threads = (
    threadId
      ? repo.db.prepare('SELECT id, title FROM threads WHERE project_id = ? AND id = ?').all(projectId, threadId)
      : repo.db.prepare('SELECT id, title FROM threads WHERE project_id = ? ORDER BY created_at').all(projectId)
  ) as { id: string; title: string }[]
  if (threadId && !threads.length) throw new Error('Thread nicht gefunden')
  const msgs = repo.db
    .prepare("SELECT thread_id, role, content, meta, created_at FROM messages WHERE project_id = ? AND kind = 'text' AND thread_id IS NOT NULL ORDER BY created_at")
    .all(projectId) as { thread_id: string; role: string; content: string; meta: string; created_at: string }[]
  const by = new Map<string, LinkSnapshot['threads'][number]['messages']>()
  for (const m of msgs) {
    if (threadId && m.thread_id !== threadId) continue
    const role = ROLE_MAP[m.role]
    // wie beim Teilen mit Personen: Anhangs-Block weg, Pfade im Text auf den Dateinamen kürzen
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

/** Tresor-Eintrag je Link: Fragment-Schlüssel, bei Passwort-Links als { k, c } mit dem Inhalts-Schlüssel C fürs Aktualisieren */
type KeyEntry = string | { k: string; c: string }
type KeyStore = Record<string, KeyEntry>
const fragmentKey = (e: KeyEntry | undefined): string | undefined => (typeof e === 'object' && e ? e.k : e)
/** Mindestlänge eines Link-Passworts (das Fragment bleibt der eigentliche Schlüssel; das Passwort ist die zweite Hürde) */
export const MIN_LINK_PASSWORD = 8
type ThreadStore = Record<string, string>
type TargetStore = Record<string, LinkTarget>
function checkDays(days: number | null): void {
  if (days !== null && !(typeof days === 'number' && Number.isFinite(days) && days > 0 && days <= 3650)) throw new Error('Ungültige Laufzeit')
}
/** Link → Thread, wenn der Link nur einen Thread als Kopie zeigt (nur dieses Gerät; keine Geheimnisse, daher nicht im Tresor) */
const THREADS_KEY = 'share.linkThreads'
/** Link → Doc bzw. Design, wenn der Link nur das zeigt (wie THREADS_KEY; Threads bleiben dort, damit ältere Einträge gelten) */
const TARGETS_KEY = 'share.linkTargets'

/** Warum diese Rolle keinen Link anlegen darf – null, wenn sie darf. Gäste nie; sonst nur mit Schreibrecht (wie der Server). */
export function linkCreateBlock(role: SpaceRole | null | undefined): string | null {
  if (role === 'guest') return 'Gäste können keine Links anlegen'
  if (!canWrite(role)) return 'Links dürfen nur Mitglieder mit Schreibrecht anlegen'
  return null
}

export class LinkService {
  /** dataDir: Datenordner (Designs unter <dataDir>/artifacts); leer = Links ohne Designs */
  constructor(private engine: SyncEngine, private repo: Repo, private emit: () => void, private dataDir = '') {}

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

  /** Ziel eines Links (null = ganzes Projekt): Thread aus THREADS_KEY, Doc/Design aus TARGETS_KEY */
  private target(id: string): LinkTarget | null {
    const threadId = this.threads()[id]
    if (threadId) return { kind: 'thread', id: threadId }
    const t = this.repo.getSetting<TargetStore>(TARGETS_KEY, {})[id]
    return t && (t.kind === 'doc' || t.kind === 'design') && typeof t.id === 'string' ? t : null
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
      target: target ? { kind: target.kind, id: target.id, title } : null
    }
  }

  /** Was ein Link dieses Projekts zeigen kann (Auswahl im Teilen-Dialog) */
  targets(projectId: string): LinkTargetOption[] {
    return linkTargetOptions(this.repo, this.dataDir, projectId)
  }

  async listFor(objectId: string): Promise<ShareLink[]> {
    const all = await this.engine.http().req<LinkWire[]>('GET', '/v1/links')
    return all.filter((l) => l.object === objectId).map((l) => this.toShare(l))
  }

  /**
   * target: null = ganzes Projekt; Text = nur dieser Thread als Kopie (älterer Aufruf); { kind, id } = nur dieser Thread,
   * dieses Doc oder dieses Design. password: optional, dann braucht der Empfänger zusätzlich das Passwort
   */
  async create(projectId: string, expiresInDays: number | null, rawTarget: string | LinkTarget | null = null, password: string | null = null): Promise<ShareLink> {
    checkDays(expiresInDays)
    if (password && password.length < MIN_LINK_PASSWORD) throw new Error(`Das Passwort braucht mindestens ${MIN_LINK_PASSWORD} Zeichen`)
    const target = toTarget(rawTarget)
    // Ein Link hängt an einem Objekt auf dem Server: Projekt dafür abgleichen (privat, falls noch lokal)
    // Erst die Momentaufnahme (prüft auch, ob Thread, Doc oder Design zum Projekt gehören), dann erst etwas auf dem Server anlegen
    const snapshot = buildSnapshot(this.repo, projectId, undefined, target, this.dataDir)
    const row = await this.engine.ensureObject(projectId)
    // Rolle im Bereich bekannt (geteiltes Projekt): vorab prüfen, statt erst den Server ablehnen zu lassen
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
    // Schlüssel vor dem Hochladen sichern: sonst gäbe es einen Link, dessen Adresse niemand mehr kennt
    this.setKey(id, entry)
    this.setTarget(id, target)
    let l: LinkWire
    try {
      l = await this.engine.http().req<LinkWire>('POST', '/v1/links', { id, object: row.object_id, body, expiresAt })
    } catch (e) {
      this.setKey(id, null)
      this.setTarget(id, null)
      throw e
    }
    this.emit()
    return this.toShare(l)
  }

  async refresh(linkId: string): Promise<ShareLink> {
    const e = this.keys()[linkId]
    if (!e) throw new Error('Dieser Link wurde auf einem anderen Gerät angelegt – nur dort lässt er sich aktualisieren')
    const cur = (await this.engine.http().req<LinkWire[]>('GET', '/v1/links')).find((l) => l.id === linkId)
    if (!cur) throw new Error('Link nicht gefunden')
    const row = this.repo.db.prepare('SELECT local_id FROM sync_objects WHERE object_id = ?').get(cur.object) as { local_id: string } | undefined
    if (!row) throw new Error('Das Projekt zu diesem Link wird hier nicht abgeglichen')
    const snapshot = buildSnapshot(this.repo, row.local_id, undefined, this.target(linkId), this.dataDir)
    let body: string
    if (typeof e === 'object') {
      // Passwort-Link: Salt und verschlossenes C bleiben, nur der Inhalt wird neu verschlossen
      const prev = await this.engine.http().req<{ body: string }>('GET', `/v1/links/${encodeURIComponent(linkId)}/body`)
      if (!isPasswordLink(prev.body)) throw new Error('Der Link auf dem Server passt nicht zum Eintrag in diesem Gerät')
      body = await resealPasswordLink(prev.body, e.c, linkId, snapshot)
    } else body = await sealLink(e, linkId, snapshot)
    const l = await this.engine.http().req<LinkWire>('PUT', `/v1/links/${encodeURIComponent(linkId)}`, { body })
    this.emit()
    return this.toShare(l)
  }

  /** Ablauf nachträglich ändern (expiresInDays ab jetzt; null = ohne Ablauf). Abgelaufene Links lehnt der Server ab (410). */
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
    this.emit()
    return true
  }
}
