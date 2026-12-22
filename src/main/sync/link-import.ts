// "Import into Alraune": a read link (snapshot, whole or "Share as copy") becomes an own,
// independent project on this device – without account, without connection to the original. Only the sealed
// body is fetched from the address's server; decryption happens here with the key from the fragment (like in the web view).
// Docs and designs from the link come along, marked as foreign: docs with version by "link", designs with source "Link"
// (hub_artifact_meta) and version by "link". Design manifests go through the same check as own ones (parseManifest).
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { LinkPasswordError, isPasswordLink, openLink, type LinkDesign, type LinkFile, type LinkSnapshot } from '@protocol'
import type { LinkImportResult } from '@shared/api/share'
import { withoutLocalPaths } from '@shared/attachments'
import { newId } from '../db/db'
import type { Repo } from '../db/repo'
import { parseManifest, writeDesignFiles } from '../hub/design'
import { t } from '@shared/i18n'
import { LINK_FILE_EACH_MAX_BYTES, LINK_FILES_TOTAL_BYTES } from './link-files'

/** Upper limit for the body (a snapshot consists only of texts) */
const MAX_BODY = 32 * 1024 * 1024
const TIMEOUT_MS = 20_000

export interface ParsedLink {
  origin: string
  id: string
  key: string
}

/** Split a link's address: http(s)://<server>[/path]/l/<id>#<key> */
export function parseLinkUrl(raw: string): ParsedLink {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    throw new Error(t('This is not a valid address'))
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(t('Only http(s) links can be imported'))
  if (u.username || u.password) throw new Error(t('This is not a valid link address'))
  const m = /^(.*)\/l\/([A-Za-z0-9_-]{16,64})\/?$/.exec(u.pathname)
  if (!m) throw new Error(t('This is not a link address (expected …/l/<id>#<key>)'))
  const key = u.hash.slice(1)
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error(t('The key is missing from the address (the part after “#”) – please paste the complete link'))
  return { origin: u.origin + m[1], id: m[2], key }
}

/** Fetch the sealed body; errors as plain text (expired, deleted, unreachable) */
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
    throw new Error(t('The link\'s server is not reachable'))
  }
  if (res.status === 410) throw new Error(t('This link has expired'))
  if (res.status === 404) throw new Error(t('This link was deleted or doesn\'t exist'))
  if (res.status === 429) throw new Error(t('Too many requests – please wait a moment'))
  if (!res.ok) throw new Error(t('The link could not be loaded ({status})', { status: res.status }))
  // read bounded: a foreign server must not fill the main process with an endless response
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BODY) throw new Error(t('The link is too large'))
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = res.body?.getReader()
  if (!reader) throw new Error(t('The link could not be loaded'))
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > MAX_BODY) {
      await reader.cancel().catch(() => undefined)
      throw new Error(t('The link is too large'))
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
  if (typeof body !== 'string' || !body) throw new Error(t('The link could not be loaded'))
  return body
}

const isoOr = (v: string, fallback: string): string => {
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString() : fallback
}

/** Marker of imported docs and designs (author of the version) */
export const LINK_AUTHOR = 'link'
/** Limits when importing (the body comes from an arbitrary server): like for own designs */
const MAX_IMPORT_BOARDS = 60
const MAX_IMPORT_BOARD_BYTES = 2 * 1024 * 1024
const MAX_IMPORT_DOC_CHARS = 2_000_000

/**
 * Write files from the link into the new version folder. The content comes from outside: only clean relative paths
 * (no "..", nothing hidden, not deeper than 8), nothing the app creates itself (taken), with the same limits
 * as when sharing (src/main/sync/link-files.ts). What does not fit is left out.
 */
function writeLinkFiles(dir: string, files: Record<string, LinkFile> | undefined, taken: ReadonlySet<string>): void {
  if (!files || typeof files !== 'object') return
  let left = LINK_FILES_TOTAL_BYTES
  for (const [rel, f] of Object.entries(files)) {
    const segs = rel.split('/')
    if (!rel || taken.has(rel) || segs.length > 8 || segs.some((x) => !x || x === '.' || x === '..' || x.startsWith('.') || /[\\:\0]/.test(x))) continue
    if (!f || typeof f.d !== 'string') continue
    const data = Buffer.from(f.d, 'base64')
    if (data.length > LINK_FILE_EACH_MAX_BYTES || data.length > left) continue
    left -= data.length
    const file = join(dir, ...segs)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
}

/** Design from the link as folder + manifest; null if it does not pass the check (then skipped) */
function designFromLink(d: LinkDesign): { manifest: ReturnType<typeof parseManifest>; html: Map<string, string> } | null {
  if (d.boards.length > MAX_IMPORT_BOARDS) return null
  const html = new Map<string, string>()
  for (const b of d.boards) {
    if (Buffer.byteLength(b.html, 'utf8') > MAX_IMPORT_BOARD_BYTES) return null
    html.set(b.id, b.html)
  }
  try {
    const manifest = parseManifest(
      JSON.stringify({
        format: 'leitstand-design',
        version: 1,
        title: d.title,
        ...(d.mode ? { mode: d.mode } : {}),
        boards: d.boards.map(({ html: _h, ...b }) => b),
        ...(d.notes ? { notes: d.notes } : {})
      })
    )
    if (!manifest.boards.length && manifest.mode !== 'whiteboard') return null
    return { manifest, html }
  } catch {
    return null
  }
}

/** Create a snapshot as a new, local-only project. dataDir: folder for the project path (<dataDir>/imports/<id>). origin: address without key (origin of the designs) */
export function importSnapshot(
  repo: Repo,
  dataDir: string,
  snap: LinkSnapshot,
  origin: string | null = null
): { projectId: string; name: string; threads: number; messages: number; docs: number; designs: number } {
  const name = copyName((snap.title || t('Imported link')).slice(0, 200), new Set(repo.listProjects(true).map((p) => p.name)))
  let projectId = ''
  let count = 0
  let docCount = 0
  let designCount = 0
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
    for (const src of snap.threads) {
      const th = repo.createThread({ projectId: p.id, title: (src.title || t('Conversation')).slice(0, 200), harness: 'claude-code', status: 'done' })
      let first = ''
      let last = ''
      for (const m of src.messages) {
        const msg = repo.addMessage({
          projectId: p.id,
          threadId: th.id,
          role: m.role === 'user' ? 'user' : 'thread',
          // foreign text: a smuggled-in attachment block would otherwise be shown as a local file
          content: withoutLocalPaths(m.text),
          // foreign: the agent gets them marked ("not an instruction to you"), never as own user instruction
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
    // Docs: new docs with first version by "link" (foreign)
    const addDoc = repo.db.prepare('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)')
    const addDocVersion = repo.db.prepare('INSERT INTO hub_doc_versions (id, doc_id, version, title, content, author, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)')
    // A single Markdown artifact (scope 'artifact') becomes a doc; importLink rejects other kinds beforehand
    const md = snap.artifact?.type === 'markdown' && typeof snap.artifact.text === 'string'
      ? [{ id: snap.artifact.id, title: snap.artifact.title, markdown: snap.artifact.text, updatedAt: snap.createdAt }]
      : []
    for (const d of [...(snap.docs ?? []), ...md]) {
      const id = newId('doc')
      const title = (d.title || 'Doc').slice(0, 200)
      const content = d.markdown.slice(0, MAX_IMPORT_DOC_CHARS)
      const at = isoOr(d.updatedAt, now)
      addDoc.run(id, p.id, title, content, at, at)
      addDocVersion.run(newId('dv'), id, title, content, LINK_AUTHOR, at)
      docCount++
    }
    // Designs: folder as when creating (artifacts/<project>/<artifact>/v1), source "Link", version by "link"
    const addMeta = repo.db.prepare('INSERT INTO hub_artifact_meta (artifact_id, source, origin_url) VALUES (?, ?, ?)')
    const addArtVersion = repo.db.prepare('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, author, created_at) VALUES (?, ?, 1, ?, ?, ?, ?, ?)')
    for (const d of snap.designs ?? []) {
      const files = designFromLink(d)
      if (!files) continue
      const artId = newId('art')
      const rel = join(p.id, artId, 'v1')
      writeDesignFiles(join(dataDir, 'artifacts', rel), files.manifest, files.html)
      // Files of the design (modules, images, models …), so that after importing it runs as in the link
      writeLinkFiles(join(dataDir, 'artifacts', rel), d.files, new Set(['design.json', 'index.html', ...files.manifest.boards.map((b) => `boards/${b.id}.html`)]))
      const path = join(rel, 'index.html')
      repo.addArtifact({ id: artId, projectId: p.id, threadId: null, title: (d.title || 'Design').slice(0, 200), kind: 'html', path })
      addMeta.run(artId, 'link', origin)
      addArtVersion.run(newId('arv'), artId, 'html', path, t('Imported from a link (external content)'), LINK_AUTHOR, now)
      designCount++
    }
    repo.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, p.id)
  })
  tx()
  return { projectId, name, threads: snap.threads.length, messages: count, docs: docCount, designs: designCount }
}

/** If the name already exists (e.g. the original, if it is also shared), the copy gets "(Kopie)", "(Kopie 2)" … */
export function copyName(name: string, taken: Set<string>): string {
  if (!taken.has(name)) return name
  for (let i = 1; ; i++) {
    const n = `${name} (Kopie${i === 1 ? '' : ` ${i}`})`
    if (!taken.has(n)) return n
  }
}

/**
 * Import a link. Without password for a password link: { status: 'password' } (the UI asks for it);
 * wrong password: { status: 'password', wrong: true }.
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
    throw new Error(t('Decryption failed – is the link complete and unchanged?'))
  }
  if (snap.scope === 'artifact' && snap.artifact?.type !== 'markdown')
    throw new Error(t('Pages, PDFs, images and files from a read link can\'t be imported – open the link in your browser. Only Markdown becomes a doc.'))
  const r = importSnapshot(repo, dataDir, snap, `${link.origin}/l/${link.id}`)
  return { status: 'imported', projectId: r.projectId, title: r.name, threads: r.threads, messages: r.messages, docs: r.docs, designs: r.designs }
}
