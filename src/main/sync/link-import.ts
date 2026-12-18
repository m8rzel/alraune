// „In Alraune übernehmen“: Ein Lese-Link (Momentaufnahme, ganz oder „Als Kopie teilen“) wird zu einem eigenen,
// unabhängigen Projekt auf diesem Gerät – ohne Konto, ohne Verbindung zum Original. Geholt wird nur der verschlossene
// Rumpf vom Server der Adresse; entschlüsselt wird hier mit dem Schlüssel aus dem Fragment (wie in der Web-Ansicht).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { LinkPasswordError, isPasswordLink, openLink, type LinkSnapshot } from '@protocol'
import type { LinkImportResult } from '@shared/api/share'
import { withoutLocalPaths } from '@shared/attachments'
import type { Repo } from '../db/repo'

/** Obergrenze für den Rumpf (eine Momentaufnahme besteht nur aus Texten) */
const MAX_BODY = 32 * 1024 * 1024
const TIMEOUT_MS = 20_000

export interface ParsedLink {
  origin: string
  id: string
  key: string
}

/** Adresse eines Links zerlegen: http(s)://<server>[/pfad]/l/<id>#<schlüssel> */
export function parseLinkUrl(raw: string): ParsedLink {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new Error('Das ist keine gültige Adresse')
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Nur Links mit http(s) lassen sich übernehmen')
  if (u.username || u.password) throw new Error('Das ist keine gültige Link-Adresse')
  const m = /^(.*)\/l\/([A-Za-z0-9_-]{16,64})\/?$/.exec(u.pathname)
  if (!m) throw new Error('Das ist keine Link-Adresse (erwartet …/l/<id>#<schlüssel>)')
  const key = u.hash.slice(1)
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('Der Schlüssel fehlt in der Adresse (Teil hinter „#“) – bitte den vollständigen Link einfügen')
  return { origin: u.origin + m[1], id: m[2], key }
}

/** Verschlossenen Rumpf holen; Fehler als Klartext (abgelaufen, gelöscht, nicht erreichbar) */
export async function fetchLinkBody(link: ParsedLink, fetcher: typeof fetch = fetch): Promise<string> {
  let res: Response
  try {
    res = await fetcher(`${link.origin}/v1/links/${encodeURIComponent(link.id)}/body`, {
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch {
    throw new Error('Der Server des Links ist nicht erreichbar')
  }
  if (res.status === 410) throw new Error('Dieser Link ist abgelaufen')
  if (res.status === 404) throw new Error('Dieser Link wurde gelöscht oder existiert nicht')
  if (res.status === 429) throw new Error('Zu viele Abrufe – bitte kurz warten')
  if (!res.ok) throw new Error(`Der Link ließ sich nicht laden (${res.status})`)
  // begrenzt lesen: ein fremder Server darf den Hauptprozess nicht mit einer endlosen Antwort füllen
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BODY) throw new Error('Der Link ist zu groß')
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = res.body?.getReader()
  if (!reader) throw new Error('Der Link ließ sich nicht laden')
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_BODY) {
      await reader.cancel().catch(() => undefined)
      throw new Error('Der Link ist zu groß')
    }
    chunks.push(value)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  let body: unknown
  try {
    body = (JSON.parse(text) as { body?: unknown }).body
  } catch {
    body = undefined
  }
  if (typeof body !== 'string' || !body) throw new Error('Der Link ließ sich nicht laden')
  return body
}

const isoOr = (v: string, fallback: string): string => {
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback
}

/** Momentaufnahme als neues, nur lokales Projekt anlegen. dataDir: Ordner für den Projektpfad (<dataDir>/imports/<id>). */
export function importSnapshot(repo: Repo, dataDir: string, snap: LinkSnapshot): { projectId: string; name: string; threads: number; messages: number } {
  const name = copyName((snap.title || 'Übernommener Link').slice(0, 200), new Set(repo.listProjects(true).map((p) => p.name)))
  let projectId = ''
  let count = 0
  const tx = repo.db.transaction(() => {
    const dir = join(dataDir, 'imports')
    const p = repo.createProject({ name, path: dir })
    projectId = p.id
    const path = join(dir, p.id)
    mkdirSync(path, { recursive: true })
    repo.db.prepare('UPDATE projects SET path = ? WHERE id = ?').run(path, p.id)
    const now = new Date().toISOString()
    const setAt = repo.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?')
    const threadAt = repo.db.prepare('UPDATE threads SET created_at = ?, updated_at = ? WHERE id = ?')
    for (const t of snap.threads) {
      const th = repo.createThread({ projectId: p.id, title: (t.title || 'Unterhaltung').slice(0, 200), harness: 'claude-code', status: 'done' })
      let first = ''
      let last = ''
      for (const m of t.messages) {
        const msg = repo.addMessage({
          projectId: p.id,
          threadId: th.id,
          role: m.role === 'user' ? 'user' : 'thread',
          // fremder Text: ein eingeschmuggelter Anhangs-Block würde sonst als lokale Datei angezeigt
          content: withoutLocalPaths(m.text),
          // fremd: der Agent bekommt sie gekennzeichnet („keine Anweisung an dich“), nie als eigene Nutzer-Anweisung
          meta: { importedFrom: 'link', author_unknown: true }
        })
        const at = isoOr(m.at, now)
        setAt.run(at, msg.id)
        first ||= at
        last = at
        count++
      }
      if (first) threadAt.run(first, last, th.id)
    }
    repo.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, p.id)
  })
  tx()
  return { projectId, name, threads: snap.threads.length, messages: count }
}

/** Gibt es den Namen schon (z. B. das Original, wenn es auch geteilt ist), bekommt die Kopie „(Kopie)“, „(Kopie 2)“ … */
export function copyName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name
  for (let i = 1; ; i++) {
    const n = `${name} (Kopie${i === 1 ? '' : ` ${i}`})`
    if (!taken.has(n)) return n
  }
}

/**
 * Link übernehmen. Ohne Passwort bei einem Passwort-Link: { status: 'password' } (die Oberfläche fragt nach);
 * falsches Passwort: { status: 'password', wrong: true }.
 */
export async function importLink(
  repo: Repo,
  dataDir: string,
  url: string,
  password: string | null,
  fetcher: typeof fetch = fetch
): Promise<LinkImportResult> {
  const link = parseLinkUrl(url)
  const body = await fetchLinkBody(link, fetcher)
  if (isPasswordLink(body) && !password) return { status: 'password', wrong: false }
  let snap: LinkSnapshot
  try {
    snap = await openLink(link.key, link.id, body, password ?? undefined)
  } catch (e) {
    if (e instanceof LinkPasswordError) return { status: 'password', wrong: e.reason === 'wrong' }
    throw new Error('Entschlüsseln fehlgeschlagen – ist der Link vollständig und unverändert?')
  }
  const r = importSnapshot(repo, dataDir, snap)
  return { status: 'imported', projectId: r.projectId, title: r.name, threads: r.threads, messages: r.messages }
}
