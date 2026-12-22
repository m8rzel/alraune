// Lese-Links (Phase 2): verschlossene Momentaufnahme eines Projekts. Der Link-Schlüssel steht nur im Fragment der
// Adresse (#…) und liegt sonst nur im Tresor dieses Geräts – der Server sieht ihn nie.
// Die Momentaufnahme enthält Projekt-Titel, Thread-Titel, Nachrichtentext, dazu Docs (Markdown) und Designs (Board-HTML).
// Keine Pfade, keine Metadaten.
// Variante „Als Kopie teilen“: nur ein Thread (threadId) – welcher, merkt sich nur dieses Gerät (wie den Schlüssel).
// Daneben kann ein Link nur ein Doc oder nur ein Design zeigen; zum ganzen Projekt gehören Docs und Designs mit
// (link-content.ts: Markdown, Manifest + Board-HTML, Bilder bis zu Grenzen eingebettet).
// Ein einzelnes Artefakt jeder Art (Ziel 'artifact', link-artifact.ts): Designs wie 'design', sonst Seite, Markdown,
// PDF, Bild oder Text. „Link folgt der neuesten Version“ (follow): dieses Gerät lädt bei neuer Version selbst neu hoch;
// Live-Seiten nur mit erfasstem Stand aus der Vorschau, höchstens alle 15 Minuten und nur bei geändertem Inhalt.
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
  if (typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || !['thread', 'doc', 'design', 'artifact'].includes(raw.kind)) throw new Error(t('Invalid link target'))
  return { kind: raw.kind, id: raw.id }
}

const mb = (n: number): string => (n / 1_000_000).toLocaleString(localeTag(), { maximumFractionDigits: 1 })

/** Erfasster Stand aus der Oberfläche: nur Text und Zeitpunkt, sonst nichts (null = keiner) */
export function renderedOf(v: unknown): RenderedPage | null {
  const r = v as { html?: unknown; at?: unknown } | null | undefined
  return r && typeof r === 'object' && typeof r.html === 'string' && typeof r.at === 'string' ? { html: r.html, at: r.at } : null
}

/** Optionen beim Anlegen aus der Oberfläche prüfen; „Skripte ausführen“ ist an, solange nicht ausdrücklich false */
export function linkCreateOptionsOf(v: unknown): LinkCreateOptions {
  const o = (v && typeof v === 'object' ? v : {}) as { follow?: unknown; rendered?: unknown; scripts?: unknown }
  return { follow: o.follow === true, rendered: renderedOf(o.rendered), scripts: o.scripts !== false }
}

/**
 * Momentaufnahme: Titel, Threads mit fertigen Text-Nachrichten, beim ganzen Projekt auch Docs und Designs.
 * target: null = ganzes Projekt; Thread („Als Kopie teilen“), Doc oder Design = nur dieses, Titel ist dann dessen Titel.
 * dataDir: Datenordner (Designs liegen unter <dataDir>/artifacts); leer = ohne Designs.
 * Zu groß (LINK_SNAPSHOT_MAX_BYTES): erst ohne eingebettete Bilder, dann Fehler mit Hinweis.
 * Ziel 'artifact': ein Design ergibt scope 'design', alles andere scope 'artifact'; rendered = erfasster Stand der
 * Vorschau (nur für HTML-Seiten). scripts: Option „Skripte ausführen“ (Seiten ohne Live-Laufzeit und Boards behalten
 * ihre Skripte; die Web-Ansicht lässt sie in einem abgeschotteten Rahmen laufen).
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
  // large: Server nimmt große Links an (SERVER_FEATURE_LINK_FILES) – höhere Grenzen für alles, Dateien nur mit Skripten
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

/** Passt die Momentaufnahme? retry: es gibt noch eine Fassung ohne Bilder, die kleiner sein kann (dann false statt Fehler) */
function fits(snap: LinkSnapshot, retry: boolean, large = false): boolean {
  const size = Buffer.byteLength(JSON.stringify(snap), 'utf8')
  // mit Dateien nimmt der Server größere Links an (SERVER_FEATURE_LINK_FILES)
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

/** Threads und ihre fertigen Text-Nachrichten; threadId: nur dieser Thread („Als Kopie teilen“, copy: true) */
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
  if (days !== null && !(typeof days === 'number' && Number.isFinite(days) && days > 0 && days <= 3650)) throw new Error(t('Invalid expiry'))
}
/** Link → Thread, wenn der Link nur einen Thread als Kopie zeigt (nur dieses Gerät; keine Geheimnisse, daher nicht im Tresor) */
const THREADS_KEY = 'share.linkThreads'
/** Link → Doc bzw. Design, wenn der Link nur das zeigt (wie THREADS_KEY; Threads bleiben dort, damit ältere Einträge gelten) */
const TARGETS_KEY = 'share.linkTargets'
/** Link → Stand beim letzten Hochladen, wenn er der neuesten Version folgt (nur dieses Gerät) */
const FOLLOW_KEY = 'share.linkFollow'
/**
 * Links mit Option „Skripte ausführen“ (nur dieses Gerät). Neue Links bekommen sie standardmäßig; Links von vor der
 * Option stehen nicht in der Liste und bleiben beim Aktualisieren und Folgen ohne Skripte, wie angelegt.
 */
const SCRIPTS_KEY = 'share.linkScripts'
/** Live-Seiten: höchstens so oft neu hochladen */
export const FOLLOW_LIVE_INTERVAL_MS = 15 * 60_000
/** version: Version des Ziels beim letzten Hochladen; hash: Inhalt (ohne Zeitpunkte); at: letzter Abgleich (ms) */
interface FollowEntry {
  version: number
  hash: string
  at: number
  /** Letzter Versuch scheiterte vorübergehend (offline, Server-Fehler): nicht vor FOLLOW_RETRY_MS erneut */
  failedAt?: number
}
/** Nach einem vorübergehenden Fehler frühestens so spät erneut versuchen */
export const FOLLOW_RETRY_MS = 5 * 60_000

/**
 * Wie mit einem Fehler beim Nachziehen umgehen: 'drop' = Link gibt es nicht mehr oder er ist abgelaufen (Eintrag weg),
 * 'later' = vorübergehend (Netz, Server, Anmeldung), 'skip' = an diesem Stand liegt es (zu groß, verschoben) – erst die
 * nächste Version versucht es wieder.
 */
/** „Link nicht gefunden“ des Servers: ältere Server Deutsch, neuere Englisch (die App übersetzt es je nach Sprache) */
const LINK_NOT_FOUND = new Set(['Link nicht gefunden', 'Link not found'])

export function followFailure(e: unknown): 'drop' | 'later' | 'skip' {
  // Nur eine Antwort des Servers selbst zählt als „weg“: eine rohe 404 (Proxy, falsche Adresse) oder ein ruhender
  // Passwort-Link („… oder gelöscht“) kann wieder gelten. Andere Ablehnungen (fehlende Rechte, zu groß) liegen am Stand.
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

/** Prüfsumme des Inhalts einer Momentaufnahme ohne Zeitpunkte: gleich = nichts Neues hochzuladen */
export function snapshotHash(snap: LinkSnapshot): string {
  const copy: LinkSnapshot = { ...snap, createdAt: '' }
  if (copy.artifact) copy.artifact = { ...copy.artifact, renderedAt: undefined }
  return createHash('sha256').update(JSON.stringify(copy)).digest('hex')
}

/** Warum diese Rolle keinen Link anlegen darf – null, wenn sie darf. Gäste nie; sonst nur mit Schreibrecht (wie der Server). */
export function linkCreateBlock(role: SpaceRole | null | undefined): string | null {
  if (role === 'guest') return t('Guests can\'t create links')
  if (!canWrite(role)) return t('Only members with write access can create links')
  return null
}

export class LinkService {
  /**
   * dataDir: Datenordner (Designs unter <dataDir>/artifacts); leer = Links ohne Designs.
   * render: Skriptseite ohne Live-Laufzeit unsichtbar laufen lassen und den Stand erfassen (links-render.ts; fehlt in Tests)
   */
  constructor(
    private engine: SyncEngine,
    private repo: Repo,
    private emit: () => void,
    private dataDir = '',
    private render: ((artifactId: string, version: number) => Promise<RenderedPage | null>) | null = null
  ) {}

  /**
   * Stand für eine Skriptseite ohne mitgegebenen Stand: unsichtbar rendern (nur ohne Live-Laufzeit – deren Daten gibt es
   * nur in der geöffneten Vorschau). null = Quelltext ohne Skripte.
   */
  private async autoRender(t: LinkTarget | null, given: RenderedPage | null, scripts = false): Promise<RenderedPage | null> {
    if (given || t?.kind !== 'artifact' || !this.render) return given
    const info = artifactLinkInfo(this.repo, this.dataDir, t.id)
    // Mit „Skripte ausführen“ läuft eine Seite ohne Live-Laufzeit selbst – kein unsichtbares Rendern nötig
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

  /** Ziel eines Links (null = ganzes Projekt): Thread aus THREADS_KEY, Doc/Design aus TARGETS_KEY */
  private target(id: string): LinkTarget | null {
    const threadId = this.threads()[id]
    if (threadId) return { kind: 'thread', id: threadId }
    const t = this.repo.getSetting<TargetStore>(TARGETS_KEY, {})[id]
    return t && (t.kind === 'doc' || t.kind === 'design' || t.kind === 'artifact') && typeof t.id === 'string' ? t : null
  }

  /** Option „Skripte ausführen“ dieses Links (beim Anlegen gewählt; ältere Links ohne Eintrag: aus) */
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

  /** Aktuelle Version des Ziels (Artefakt oder Doc); 0 = unbekannt oder gelöscht */
  private targetVersion(t: LinkTarget | null): number {
    if (!t || t.kind === 'thread') return 0
    const row = (t.kind === 'doc' ? this.repo.db.prepare('SELECT version FROM hub_docs WHERE id = ?') : this.repo.db.prepare('SELECT version FROM artifacts WHERE id = ?')).get(t.id) as
      | { version: number }
      | undefined
    return row?.version ?? 0
  }

  /** Was ein Link dieses Artefakts zeigen würde (Link-Knopf im Artefakt-Kopf) */
  artifactInfo(artifactId: string): ArtifactLinkInfo {
    return artifactLinkInfo(this.repo, this.dataDir, artifactId)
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
    // Rechte je Artefakt bzw. Doc: wer dort nur lesen oder kommentieren darf, legt keinen Lese-Link dafür an
    if (target && target.kind !== 'thread') {
      const key: DocKey = target.kind === 'doc' ? `doc:${target.id}` : `design:${target.id}`
      if (this.engine.lockedDocs(projectId).get(key)) throw new Error(t('You only have limited rights for this item – read links can be created by those who can edit it.'))
    }
    // Einzelne Artefakte zeigt nur eine neuere Web-Ansicht: vor allem anderen (auch vor dem unsichtbaren Rendern) prüfen
    if (target?.kind === 'artifact') {
      const type = artifactLinkInfo(this.repo, this.dataDir, target.id).type
      if (type && type !== 'design') await this.requireArtifactLinks()
    }
    // Ein Link hängt an einem Objekt auf dem Server: Projekt dafür abgleichen (privat, falls noch lokal)
    // Erst die Momentaufnahme (prüft auch, ob Thread, Doc oder Design zum Projekt gehören), dann erst etwas auf dem Server anlegen
    const wanted = options?.scripts !== false
    const scripts = await this.scriptsUsable(wanted)
    const snapshot = buildSnapshot(this.repo, projectId, undefined, target, this.dataDir, await this.autoRender(target, options?.rendered ?? null, scripts), scripts, await this.largeLinks())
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
   * Skripte nur, wenn die Web-Ansicht des Servers sie sicher im abgeschotteten Rahmen zeigen kann (Fähigkeit
   * link-scripts). Ältere Server oder unbekannte Fähigkeiten (/v1/info gerade nicht erreichbar): gerenderter Stand wie bisher.
   */
  private async scriptsUsable(wanted: boolean): Promise<boolean> {
    return wanted && (await this.engine.serverFeature(SERVER_FEATURE_LINK_SCRIPTS)) === true
  }

  /**
   * Server nimmt große Links an und die Web-Ansicht bindet Dateien ein (SERVER_FEATURE_LINK_FILES): dann gelten die großen
   * Grenzen für jede Momentaufnahme (Bilder, PDFs, erfasste Stände), mit Skripten kommen die Dateien der Seite mit.
   */
  private async largeLinks(): Promise<boolean> {
    return (await this.engine.serverFeature(SERVER_FEATURE_LINK_FILES)) === true
  }

  /** Server zeigt Links auf einzelne Artefakte? Sonst klare Meldung statt eines Links, den die Web-Ansicht nicht kennt */
  private async requireArtifactLinks(): Promise<void> {
    const ok = await this.engine.serverFeature(SERVER_FEATURE_ARTIFACT_LINKS)
    if (ok === true) return
    if (ok === null) throw new Error(t('The server is not reachable right now – please try again in a moment'))
    throw new Error(t('Your server doesn\'t support read links to single pages, files and images yet. Please update the server – designs, docs and threads already work.'))
  }

  /** Projekt (lokale ID) eines Links auf dem Server; list: schon geholte Liste der eigenen Links */
  private async projectOf(linkId: string, list: LinkWire[] | null = null): Promise<string> {
    const cur = (list ?? (await this.engine.http().req<LinkWire[]>('GET', '/v1/links'))).find((l) => l.id === linkId)
    if (!cur) throw new Error(t('Link not found'))
    const row = this.repo.db.prepare('SELECT local_id FROM sync_objects WHERE object_id = ?').get(cur.object) as { local_id: string } | undefined
    if (!row) throw new Error(t('This link\'s project is not synced here'))
    return row.local_id
  }

  /** rendered: erfasster Stand der Vorschau (Live- und Skriptseiten); ohne ihn zeigt eine solche Seite den Quelltext ohne Skripte */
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

  /** Neue Momentaufnahme unter derselben Adresse hochladen */
  private async upload(linkId: string, snapshot: LinkSnapshot): Promise<ShareLink> {
    const e = this.keys()[linkId]
    if (!e) throw new Error(t('This link was created on another device – it can only be updated there'))
    let body: string
    if (typeof e === 'object') {
      // Passwort-Link: Salt und verschlossenes C bleiben, nur der Inhalt wird neu verschlossen
      const prev = await this.engine.http().req<{ body: string }>('GET', `/v1/links/${encodeURIComponent(linkId)}/body`)
      if (!isPasswordLink(prev.body)) throw new Error(t('The link on the server doesn\'t match the entry on this device'))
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
    this.setFollow(linkId, null)
    this.setScripts(linkId, false)
    this.emit()
    return true
  }

  // ---------- „Link folgt der neuesten Version“ ----------

  /** Ist das Ziel eine Live-Seite (Live-Laufzeit: Stand nur aus der geöffneten Vorschau)? */
  private isLiveTarget(t: LinkTarget | null): boolean {
    return t?.kind === 'artifact' && artifactLinkInfo(this.repo, this.dataDir, t.id).runtime
  }

  private following: Promise<void> = Promise.resolve()

  /**
   * Nach Änderungen (Ereignis project.updated): folgende Links, deren Ziel eine neue Version hat, neu hochladen –
   * nur wenn sich der Inhalt wirklich geändert hat. Live-Seiten nicht hier (followRendered, mit Stand aus der Vorschau).
   * Läuft nacheinander und still: Link weg oder abgelaufen → Eintrag entfernt; vorübergehender Fehler → frühestens
   * nach FOLLOW_RETRY_MS erneut; Fehler am Inhalt (zu groß, verschoben) → erst bei der nächsten Version wieder.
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

  /** Folgende Links auf diese Live-Seite, deren Intervall abgelaufen ist */
  private dueLive(artifactId: string, now: number): string[] {
    return Object.entries(this.follows())
      .filter(([linkId, f]) => {
        const t = this.target(linkId)
        return t?.kind === 'artifact' && t.id === artifactId && now - f.at >= FOLLOW_LIVE_INTERVAL_MS
      })
      .map(([linkId]) => linkId)
  }

  /** Ist für diese Live-Seite eine Aktualisierung fällig? (Die Vorschau erfasst ihren Stand nur dann.) */
  followDue(artifactId: string, now = Date.now()): boolean {
    return this.isLiveTarget({ kind: 'artifact', id: artifactId }) && this.dueLive(artifactId, now).length > 0
  }

  /** Erfasster Stand einer Live-Seite: fällige folgende Links neu hochladen, wenn sich der Inhalt geändert hat */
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
        // weg oder abgelaufen: Eintrag entfernen; sonst nicht erneut im Minutentakt versuchen
        if (followFailure(e) === 'drop') this.setFollow(linkId, null)
        else this.setFollow(linkId, { ...f, at: now })
      }
    }
    return done
  }
}
