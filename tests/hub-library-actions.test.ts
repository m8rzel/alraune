// Bibliothek: Duplizieren (alle Versionen und Dateien), Verschieben in ein anderes Projekt, Im Finder zeigen,
// Docs löschen sowie Pin/Ordner in settings (ziehen beim Gerätewechsel mit).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { addDocComment, createDoc, deleteDoc, listDocs, saveDoc } from '../src/main/hub/docs'
import { addComment, getHubArtifact, importFile, importLink, listComments, listVersions, uploadVersion, versionPreview } from '../src/main/hub/library'
import { deleteArtifact, duplicateArtifact, moveArtifact, revealPath } from '../src/main/hub/library-browse'
import { getLibraryPrefs, importLocalLibraryPrefs, setLibraryFolder, setLibraryPin } from '../src/main/hub/library-prefs'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { publishArtifact } from '../src/main/mcp/tools'

let projectId: string
let otherId: string
let threadId: string
let files: string
const root = () => join(getCtx().dataDir, 'artifacts')

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-hub-actions-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  otherId = getRepo().createProject({ name: 'Anderes', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'Landingpage', harness: 'claude-code', status: 'review' }).id
  files = mkdtempSync(join(tmpdir(), 'leitstand-hub-actions-files-'))
  setDispatcherForTests({ sendToThread: async () => undefined, sendChat: async () => undefined, startThread: async () => Promise.reject(new Error('nicht erwartet')) })
})

/** Thread-Artefakt: v1 per MCP (Markdown direkt im Artefakt-Ordner), v2 HTML mit Nachbardatei im Versionsordner. */
function threadArtifact(title: string) {
  const art = publishArtifact({ projectId, threadId }, { title, markdown: '# Erste Fassung', newArtifact: true })
  const f = join(files, `${title}.html`)
  writeFileSync(f, '<img src="bild.png"><h1>v2</h1>')
  const v2 = uploadVersion(art.id, f, 'zweite')
  writeFileSync(join(root(), dirname(v2.path), 'bild.png'), 'PNG')
  return getHubArtifact(art.id)
}

describe('Duplizieren', () => {
  it('Markdown aus fremdem Ordner: nur die eine .md-Quelle, kein README daneben', () => {
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-md-'))
    writeFileSync(join(dir, 'notiz.md'), '# Notiz')
    const art = importFile({ projectId, filePath: join(dir, 'notiz.md') })
    writeFileSync(join(dir, 'README.md'), 'fremd')
    const c = duplicateArtifact(art.id)
    const cdir = join(root(), dirname(c.path))
    expect(readdirSync(cdir).filter((n) => n.toLowerCase().startsWith('readme'))).toEqual([])
  })

  it('kopiert alle Versionen mit allen Dateien, behält Quelle und Thread, ohne Kommentare', async () => {
    const a = threadArtifact('Bericht')
    await addComment(a.id, 'Farbe?')
    const c = duplicateArtifact(a.id)
    expect(c.id).not.toBe(a.id)
    expect(c.title).toBe('Bericht (Kopie)')
    expect(c.projectId).toBe(projectId)
    expect(c.threadId).toBe(threadId)
    expect(c.source).toBe('thread')
    expect(c.version).toBe(2)
    expect(c.path.startsWith(join(projectId, c.id, 'v2'))).toBe(true)
    expect(listComments(c.id)).toEqual([])
    const vs = listVersions(c.id)
    expect(vs.map((v) => [v.version, v.kind, v.note])).toEqual([
      [2, 'html', 'zweite'],
      [1, 'markdown', null]
    ])
    // v2: HTML samt Nachbardatei
    const v2dir = join(root(), dirname(vs[0].path))
    expect(readFileSync(join(v2dir, 'Bericht.html'), 'utf8')).toContain('v2')
    expect(readFileSync(join(v2dir, 'bild.png'), 'utf8')).toBe('PNG')
    // v1: Vorschau und Markdown-Quelle, aber nicht die Versionsordner des Originals
    const v1dir = join(root(), dirname(vs[1].path))
    expect(readFileSync(join(v1dir, 'index.md'), 'utf8')).toBe('# Erste Fassung')
    expect(existsSync(join(v1dir, 'v2'))).toBe(false)
    expect(versionPreview(c.id, 1)).toMatchObject({ kind: 'markdown', markdown: '# Erste Fassung' })
    // Original bleibt unberührt
    expect(listVersions(a.id).length).toBe(2)
    expect(existsSync(join(root(), a.path))).toBe(true)
  })

  it('dupliziert Links und verweigert fehlende aktuelle Dateien', () => {
    const l = importLink({ projectId, url: 'https://example.org/x', source: 'chatgpt' })
    const c = duplicateArtifact(l.id)
    expect(c).toMatchObject({ kind: 'link', path: 'https://example.org/x', source: 'chatgpt', title: `${l.title} (Kopie)` })
    const a = threadArtifact('Weg')
    // Dateien der aktuellen Version entfernen → Fehler, keine halbe Kopie
    const before = getRepo().listArtifacts(projectId).length
    rmSync(join(root(), a.path))
    expect(() => duplicateArtifact(a.id)).toThrow(/aktuellen Version fehlen/)
    expect(getRepo().listArtifacts(projectId).length).toBe(before)
  })
})

describe('Verschieben', () => {
  it('verweigert Projekte, die gerade auf einem anderen Gerät laufen', () => {
    const a = threadArtifact('Gesperrt')
    getRepo().updateProject(otherId, { lockedByDevice: 'Mac mini' })
    expect(() => moveArtifact(a.id, otherId)).toThrow(/läuft gerade auf Mac mini/)
    getRepo().updateProject(otherId, { lockedByDevice: null })
    expect(getHubArtifact(a.id).projectId).toBe(projectId)
  })

  it('zieht Dateien und Versionspfade ins Zielprojekt, Quelle bleibt, Thread-Bindung entfällt', () => {
    const a = threadArtifact('Umzug')
    setLibraryPin(a.id, { type: 'document', at: '2026-12-01T00:00:00.000Z' })
    setLibraryFolder(a.id, 'Kunden')
    const oldDir = join(root(), projectId, a.id)
    const m = moveArtifact(a.id, otherId)
    expect(m.projectId).toBe(otherId)
    expect(m.threadId).toBeNull()
    expect(m.source).toBe('thread')
    expect(m.path.startsWith(join(otherId, a.id) + '/')).toBe(true)
    expect(existsSync(oldDir)).toBe(false)
    for (const v of listVersions(a.id)) {
      expect(v.path.startsWith(join(otherId, a.id))).toBe(true)
      expect(existsSync(join(root(), v.path))).toBe(true)
    }
    expect(existsSync(join(root(), dirname(m.path), 'bild.png'))).toBe(true)
    expect(versionPreview(a.id, 1)).toMatchObject({ kind: 'markdown' })
    // Pin und Ordner bleiben, Projekt kommt aus der DB
    const prefs = getLibraryPrefs()
    expect(prefs.pins.find((p) => p.key === a.id)).toMatchObject({ projectId: otherId, title: 'Umzug' })
    expect(prefs.folders[a.id]).toBe('Kunden')
    expect(revealPath(a.id)).toBe(join(root(), otherId, a.id, 'v2', 'Umzug.html'))
  })

  it('verschiebt Links ohne Dateien und prüft das Ziel', () => {
    const l = importLink({ projectId, url: 'https://example.org/y' })
    expect(moveArtifact(l.id, otherId).projectId).toBe(otherId)
    expect(() => moveArtifact(l.id, 'gibt-es-nicht')).toThrow(/Projekt nicht gefunden/)
    expect(() => revealPath(l.id)).toThrow(/Link/)
  })
})

describe('Docs löschen', () => {
  it('entfernt Doc, Versionen, Kommentare und Bibliotheks-Schlüssel', async () => {
    const d = createDoc(projectId, 'Konzept', 'Text')
    saveDoc(d.id, { content: 'Mehr Text' })
    await addDocComment({ docId: d.id, quote: 'Text', body: 'Genauer' })
    setLibraryPin(`doc:${d.id}`, { type: 'document', at: '2026-12-02T00:00:00.000Z' })
    setLibraryFolder(`doc:${d.id}`, 'Kunden')
    deleteDoc(d.id)
    expect(listDocs(projectId).some((x) => x.id === d.id)).toBe(false)
    const db = getRepo().db
    expect(db.prepare('SELECT COUNT(*) AS n FROM hub_doc_versions WHERE doc_id = ?').get(d.id)).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM hub_doc_comments WHERE doc_id = ?').get(d.id)).toEqual({ n: 0 })
    expect(db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key LIKE ?").get(`library.%doc:${d.id}`)).toEqual({ n: 0 })
    expect(() => deleteDoc(d.id)).toThrow(/nicht gefunden/)
  })
})

describe('Pin und Ordner in settings', () => {
  it('speichert, übernimmt lokale Werte einmalig und vergisst Gelöschtes', () => {
    const a = threadArtifact('Pins')
    const d = createDoc(projectId, 'Notiz')
    expect(() => setLibraryPin('art_gibtsnicht', { type: 'other', at: '' })).toThrow(/nicht gefunden/)
    setLibraryFolder(a.id, 'Alt')
    const n = importLocalLibraryPrefs({
      pins: [
        { key: a.id, type: 'design', at: '2026-12-03T00:00:00.000Z' },
        { key: 'art_weg', type: 'other', at: '2026-12-03T00:00:00.000Z' }
      ],
      folders: { [a.id]: 'Lokal', [`doc:${d.id}`]: 'Lokal' }
    })
    // DB-Wert gewinnt, Unbekanntes wird übersprungen
    expect(n).toBe(2)
    const p = getLibraryPrefs()
    expect(p.folders[a.id]).toBe('Alt')
    expect(p.folders[`doc:${d.id}`]).toBe('Lokal')
    expect(p.pins.find((x) => x.key === a.id)).toMatchObject({ type: 'design', title: 'Pins', projectId })
    setLibraryFolder(a.id, null)
    expect(getLibraryPrefs().folders[a.id]).toBeUndefined()
    deleteArtifact(a.id)
    expect(getLibraryPrefs().pins.some((x) => x.key === a.id)).toBe(false)
    expect(getRepo().db.prepare('SELECT COUNT(*) AS n FROM settings WHERE key LIKE ?').get(`library.%${a.id}`)).toEqual({ n: 0 })
  })
})
