// Lese-Links (Phase 2): verschlossene Momentaufnahme eines Projekts. Der Link-Schlüssel steht nur im Fragment der
// Adresse (#…) und liegt sonst nur im Tresor dieses Geräts – der Server sieht ihn nie.
// Die Momentaufnahme enthält nur Texte: Projekt-Titel, Thread-Titel, Nachrichtentext. Keine Pfade, keine Metadaten.
import { randomBytes } from 'node:crypto'
import { b64, linkUrl as protocolLinkUrl, newKey, sealLink, unb64, type LinkSnapshot, type LinkWire } from '@protocol'
import type { ShareLink } from '@shared/api/share'
import type { Repo } from '../db/repo'
import type { SyncEngine } from './engine'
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

/** Momentaufnahme nur aus Texten (Titel, Thread-Titel, fertige Text-Nachrichten von Mensch und Agent) */
export function buildSnapshot(repo: Repo, projectId: string, now = new Date().toISOString()): LinkSnapshot {
  const p = repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name: string } | undefined
  if (!p) throw new Error('Projekt nicht gefunden')
  const threads = repo.db.prepare('SELECT id, title FROM threads WHERE project_id = ? ORDER BY created_at').all(projectId) as { id: string; title: string }[]
  const msgs = repo.db
    .prepare("SELECT thread_id, role, content, meta, created_at FROM messages WHERE project_id = ? AND kind = 'text' AND thread_id IS NOT NULL ORDER BY created_at")
    .all(projectId) as { thread_id: string; role: string; content: string; meta: string; created_at: string }[]
  const by = new Map<string, LinkSnapshot['threads'][number]['messages']>()
  for (const m of msgs) {
    const role = ROLE_MAP[m.role]
    if (!role || isStreaming(m.meta) || !m.content.trim()) continue
    const list = by.get(m.thread_id) ?? []
    list.push({ role, text: m.content, at: m.created_at })
    by.set(m.thread_id, list)
  }
  return { v: 1, title: p.name, createdAt: now, threads: threads.map((t) => ({ id: t.id, title: t.title, messages: by.get(t.id) ?? [] })) }
}

type KeyStore = Record<string, string>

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

  private setKey(id: string, key: string | null): void {
    const all = this.keys()
    if (key) all[id] = key
    else delete all[id]
    vaultSet(this.repo, 'links', JSON.stringify(all))
  }

  private toShare(l: LinkWire): ShareLink {
    const k = this.keys()[l.id]
    const server = this.engine.serverUrl()
    return { id: l.id, url: k && server ? linkUrl(server, l.id, unb64(k)) : null, createdAt: l.createdAt, updatedAt: l.updatedAt, expiresAt: l.expiresAt }
  }

  async listFor(objectId: string): Promise<ShareLink[]> {
    const all = await this.engine.http().req<LinkWire[]>('GET', '/v1/links')
    return all.filter((l) => l.object === objectId).map((l) => this.toShare(l))
  }

  async create(projectId: string, expiresInDays: number | null): Promise<ShareLink> {
    if (expiresInDays !== null && !(Number.isFinite(expiresInDays) && expiresInDays > 0 && expiresInDays <= 3650)) throw new Error('Ungültige Laufzeit')
    // Ein Link hängt an einem Objekt auf dem Server: Projekt dafür abgleichen (privat, falls noch lokal)
    const row = await this.engine.ensureObject(projectId)
    const id = newLinkId()
    const key = await newKey()
    const body = await sealLink(b64(key), id, buildSnapshot(this.repo, projectId))
    const expiresAt = expiresInDays === null ? null : new Date(Date.now() + expiresInDays * 86_400_000).toISOString()
    // Schlüssel vor dem Hochladen sichern: sonst gäbe es einen Link, dessen Adresse niemand mehr kennt
    this.setKey(id, b64(key))
    let l: LinkWire
    try {
      l = await this.engine.http().req<LinkWire>('POST', '/v1/links', { id, object: row.object_id, body, expiresAt })
    } catch (e) {
      this.setKey(id, null)
      throw e
    }
    this.emit()
    return this.toShare(l)
  }

  async refresh(linkId: string): Promise<ShareLink> {
    const k = this.keys()[linkId]
    if (!k) throw new Error('Dieser Link wurde auf einem anderen Gerät angelegt – nur dort lässt er sich aktualisieren')
    const cur = (await this.engine.http().req<LinkWire[]>('GET', '/v1/links')).find((l) => l.id === linkId)
    if (!cur) throw new Error('Link nicht gefunden')
    const row = this.repo.db.prepare('SELECT local_id FROM sync_objects WHERE object_id = ?').get(cur.object) as { local_id: string } | undefined
    if (!row) throw new Error('Das Projekt zu diesem Link wird hier nicht abgeglichen')
    const body = await sealLink(k, linkId, buildSnapshot(this.repo, row.local_id))
    const l = await this.engine.http().req<LinkWire>('PUT', `/v1/links/${encodeURIComponent(linkId)}`, { body })
    this.emit()
    return this.toShare(l)
  }

  async remove(linkId: string): Promise<boolean> {
    await this.engine.http().req('DELETE', `/v1/links/${encodeURIComponent(linkId)}`)
    this.setKey(linkId, null)
    this.emit()
    return true
  }
}
