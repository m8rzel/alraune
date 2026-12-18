// Lese-Links (Phase 2): verschlossene Momentaufnahme eines Projekts. Der Link-Schlüssel steht nur im Fragment der
// Adresse (#…) und liegt sonst nur im Tresor dieses Geräts – der Server sieht ihn nie.
// Die Momentaufnahme enthält nur Texte: Projekt-Titel, Thread-Titel, Nachrichtentext. Keine Pfade, keine Metadaten.
// Variante „Als Kopie teilen“: nur ein Thread (threadId) – welcher, merkt sich nur dieses Gerät (wie den Schlüssel).
import { randomBytes } from 'node:crypto'
import { b64, isPasswordLink, linkUrl as protocolLinkUrl, newKey, resealPasswordLink, sealLink, sealLinkWithPassword, unb64, type LinkSnapshot, type LinkWire, type SpaceRole } from '@protocol'
import type { ShareLink } from '@shared/api/share'
import { neutralizePaths, withoutLocalPaths } from '@shared/attachments'
import type { Repo } from '../db/repo'
import type { SyncEngine } from './engine'
import { canWrite } from './keyring'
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


/**
 * Momentaufnahme nur aus Texten (Titel, Thread-Titel, fertige Text-Nachrichten von Mensch und Agent).
 * threadId: nur dieser Thread („Als Kopie teilen“); Titel ist dann der Thread-Titel.
 */
export function buildSnapshot(repo: Repo, projectId: string, now = new Date().toISOString(), threadId: string | null = null): LinkSnapshot {
  const p = repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name: string } | undefined
  if (!p) throw new Error('Projekt nicht gefunden')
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
function checkDays(days: number | null): void {
  if (days !== null && !(typeof days === 'number' && Number.isFinite(days) && days > 0 && days <= 3650)) throw new Error('Ungültige Laufzeit')
}
/** Link → Thread, wenn der Link nur einen Thread als Kopie zeigt (nur dieses Gerät; keine Geheimnisse, daher nicht im Tresor) */
const THREADS_KEY = 'share.linkThreads'

/** Warum diese Rolle keinen Link anlegen darf – null, wenn sie darf. Gäste nie; sonst nur mit Schreibrecht (wie der Server). */
export function linkCreateBlock(role: SpaceRole | null | undefined): string | null {
  if (role === 'guest') return 'Gäste können keine Links anlegen'
  if (!canWrite(role)) return 'Links dürfen nur Mitglieder mit Schreibrecht anlegen'
  return null
}

export class LinkService {
  constructor(private engine: SyncEngine, private repo: Repo, private emit: () => void) {}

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

  private toShare(l: LinkWire): ShareLink {
    const e = this.keys()[l.id]
    const k = fragmentKey(e)
    const server = this.engine.serverUrl()
    const threadId = this.threads()[l.id] ?? null
    const t = threadId ? (this.repo.db.prepare('SELECT title FROM threads WHERE id = ?').get(threadId) as { title: string } | undefined) : undefined
    return {
      id: l.id, url: k && server ? linkUrl(server, l.id, unb64(k)) : null, createdAt: l.createdAt, updatedAt: l.updatedAt, expiresAt: l.expiresAt,
      hasPassword: typeof e === 'object' && e !== null,
      threadId, threadTitle: t?.title ?? null
    }
  }

  async listFor(objectId: string): Promise<ShareLink[]> {
    const all = await this.engine.http().req<LinkWire[]>('GET', '/v1/links')
    return all.filter((l) => l.object === objectId).map((l) => this.toShare(l))
  }

  /** threadId: nur dieser Thread als Kopie; password: optional, dann braucht der Empfänger zusätzlich das Passwort */
  async create(projectId: string, expiresInDays: number | null, threadId: string | null = null, password: string | null = null): Promise<ShareLink> {
    checkDays(expiresInDays)
    if (password && password.length < MIN_LINK_PASSWORD) throw new Error(`Das Passwort braucht mindestens ${MIN_LINK_PASSWORD} Zeichen`)
    // Ein Link hängt an einem Objekt auf dem Server: Projekt dafür abgleichen (privat, falls noch lokal)
    // Erst die Momentaufnahme (prüft auch, ob der Thread zum Projekt gehört), dann erst etwas auf dem Server anlegen
    const snapshot = buildSnapshot(this.repo, projectId, undefined, threadId)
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
    const expiresAt = expiresInDays === null ? null : new Date(Date.now() + expiresInDays * 86_400_000).toISOString()
    // Schlüssel vor dem Hochladen sichern: sonst gäbe es einen Link, dessen Adresse niemand mehr kennt
    this.setKey(id, entry)
    this.setThread(id, threadId)
    let l: LinkWire
    try {
      l = await this.engine.http().req<LinkWire>('POST', '/v1/links', { id, object: row.object_id, body, expiresAt })
    } catch (e) {
      this.setKey(id, null)
      this.setThread(id, null)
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
    const snapshot = buildSnapshot(this.repo, row.local_id, undefined, this.threads()[linkId] ?? null)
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
    const expiresAt = expiresInDays === null ? null : new Date(Date.now() + expiresInDays * 86_400_000).toISOString()
    const l = await this.engine.http().req<LinkWire>('PUT', `/v1/links/${encodeURIComponent(linkId)}`, { expiresAt })
    this.emit()
    return this.toShare(l)
  }

  async remove(linkId: string): Promise<boolean> {
    await this.engine.http().req('DELETE', `/v1/links/${encodeURIComponent(linkId)}`)
    this.setKey(linkId, null)
    this.setThread(linkId, null)
    this.emit()
    return true
  }
}
