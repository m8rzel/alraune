// Bibliothek Block 5: Liste mit Auszug/Thread, Volltextsuche, Vorschaubild-Cache, Umbenennen, Löschen (nur eigener Ordner), Export, Zwischenablage.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { importFile, importLink, uploadVersion } from '../src/main/hub/library'
import {
  artifactThumbnail,
  clipboardPayload,
  deleteArtifact,
  exportArtifact,
  exportFileName,
  htmlToText,
  listLibraryItems,
  ownArtifactDir,
  renameArtifact,
  searchLibraryText,
  setImageThumbnailer,
  snippetAround,
  thumbnailCachePath
} from '../src/main/hub/library-browse'
import { publishArtifact } from '../src/main/mcp/tools'

let projectId: string
let threadId: string
let files: string
let projectDir: string

// 1×1-PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-lib5-')), deviceName: 'Test' })
  projectDir = mkdtempSync(join(tmpdir(), 'leitstand-lib5-projekt-'))
  projectId = getRepo().createProject({ name: 'Demo', path: projectDir }).id
  threadId = getRepo().createThread({ projectId, title: 'Landingpage', harness: 'codex', status: 'review' }).id
  files = mkdtempSync(join(tmpdir(), 'leitstand-lib5-files-'))
})

describe('Bibliothek: Liste und Suche', () => {
  it('liefert Projektname, Thread-Harness, Dateiname und Textauszug', () => {
    publishArtifact({ projectId, threadId }, { title: 'Plan', markdown: '# Plan\n\nMeilenstein Kaffeemaschine kaufen' })
    const items = listLibraryItems()
    const plan = items.find((i) => i.title === 'Plan')!
    expect(plan.projectName).toBe('Demo')
    expect(plan.threadHarness).toBe('codex')
    expect(plan.threadTitle).toBe('Landingpage')
    expect(plan.fileName).toBe('index.md')
    expect(plan.excerpt).toContain('Meilenstein Kaffeemaschine')
    expect(plan.missing).toBe(false)
  })

  it('findet Text in HTML ohne Skripte und Tags, mit Ausschnitt', () => {
    publishArtifact({ projectId, threadId: null }, { title: 'Seite', html: '<html><script>var geheimwort=1</script><body><h1>Willkommen</h1><p>Hier steht das Zauberwort Rhabarber.</p></body></html>' })
    const hits = searchLibraryText('rhabarber')
    expect(hits).toHaveLength(1)
    expect(hits[0].snippet).toContain('Zauberwort Rhabarber')
    expect(searchLibraryText('geheimwort')).toHaveLength(0)
    expect(searchLibraryText('k')).toHaveLength(0) // zu kurz
  })

  it('htmlToText und snippetAround', () => {
    expect(htmlToText('<style>a{}</style><b>A&amp;B</b>  <i>c</i>')).toBe('A&B c')
    const long = 'x'.repeat(200) + ' Treffer ' + 'y'.repeat(200)
    const s = snippetAround(long, long.indexOf('Treffer'), 7)
    expect(s.startsWith('…')).toBe(true)
    expect(s.endsWith('…')).toBe(true)
    expect(s).toContain('Treffer')
  })
})

describe('Bibliothek: Vorschaubild', () => {
  it('verkleinert Bilder einmal und nimmt danach den Cache', () => {
    const f = join(files, 'bild.png')
    writeFileSync(f, PNG)
    const a = importFile({ projectId, filePath: f })
    let calls = 0
    setImageThumbnailer((src, dest) => {
      calls++
      mkdirSync(join(dest, '..'), { recursive: true })
      writeFileSync(dest, readFileSync(src))
      return true
    })
    expect(artifactThumbnail(a.id)).toMatch(/^data:image\/png;base64,/)
    expect(artifactThumbnail(a.id)).toMatch(/^data:image\/png;base64,/)
    expect(calls).toBe(1)
    expect(existsSync(thumbnailCachePath(a.id, 1))).toBe(true)
    setImageThumbnailer(null)
  })

  it('liefert für Nicht-Bilder kein Vorschaubild', () => {
    const md = listLibraryItems().find((i) => i.title === 'Plan')!
    expect(artifactThumbnail(md.id)).toBeNull()
  })
})

describe('Bibliothek: Aktionen', () => {
  it('benennt um und lehnt leere Titel ab', () => {
    const a = listLibraryItems().find((i) => i.title === 'Seite')!
    expect(renameArtifact(a.id, '  Neue   Seite ').title).toBe('Neue Seite')
    expect(() => renameArtifact(a.id, '   ')).toThrow(/leer/)
  })

  it('exportiert die Markdown-Quelle und kopiert Text/Link in die Zwischenablage-Nutzlast', () => {
    const plan = listLibraryItems().find((i) => i.title === 'Plan')!
    expect(exportFileName(plan.id)).toBe('Plan.md')
    const dest = join(files, 'export.md')
    exportArtifact(plan.id, dest)
    expect(readFileSync(dest, 'utf8')).toContain('Kaffeemaschine')
    expect(clipboardPayload(plan.id)).toEqual({ kind: 'text', text: expect.stringContaining('# Plan') })
    const link = importLink({ projectId, url: 'https://example.com/a' })
    expect(clipboardPayload(link.id)).toEqual({ kind: 'link', text: 'https://example.com/a' })
    const img = listLibraryItems().find((i) => i.kind === 'image')!
    expect(clipboardPayload(img.id).kind).toBe('image')
  })

  it('löscht DB-Eintrag, alle Versionen und den eigenen Ordner – Projektdateien bleiben', () => {
    const src = join(projectDir, 'entwurf.html')
    writeFileSync(src, '<h1>v1</h1>')
    const a = importFile({ projectId, filePath: src })
    const v2 = join(projectDir, 'entwurf2.html')
    writeFileSync(v2, '<h1>v2</h1>')
    uploadVersion(a.id, v2)
    const own = ownArtifactDir(a)!
    expect(existsSync(join(own, 'v1'))).toBe(true)
    const res = deleteArtifact(a.id)
    expect(res.removedFiles).toBe(true)
    expect(res.keptPaths).toEqual([])
    expect(existsSync(own)).toBe(false)
    expect(getRepo().getArtifact(a.id)).toBeNull()
    expect(getRepo().db.prepare('SELECT COUNT(*) AS n FROM hub_artifact_versions WHERE artifact_id = ?').get(a.id)).toEqual({ n: 0 })
    // Die Quelldateien im Projekt sind unberührt
    expect(readFileSync(src, 'utf8')).toBe('<h1>v1</h1>')
    expect(readFileSync(v2, 'utf8')).toBe('<h1>v2</h1>')
  })

  it('löscht keine Dateien außerhalb des eigenen Ordners, meldet sie nur', () => {
    // Altbestand: Pfad zeigt auf einen fremden Ordner im Datenordner
    const foreignDir = join(getCtx().dataDir, 'artifacts', projectId, 'fremd')
    mkdirSync(foreignDir, { recursive: true })
    writeFileSync(join(foreignDir, 'index.html'), 'x')
    const a = getRepo().addArtifact({ projectId, threadId: null, title: 'Alt', kind: 'html', path: join(projectId, 'fremd', 'index.html') })
    const res = deleteArtifact(a.id)
    expect(res.removedFiles).toBe(false)
    expect(res.keptPaths).toEqual([join(foreignDir, 'index.html')])
    expect(existsSync(join(foreignDir, 'index.html'))).toBe(true)
    expect(getRepo().getArtifact(a.id)).toBeNull()
  })

  it('löscht Links ohne Dateizugriff und entfernt gecachte Vorschaubilder', () => {
    const img = listLibraryItems().find((i) => i.kind === 'image')!
    expect(existsSync(thumbnailCachePath(img.id, 1))).toBe(true)
    deleteArtifact(img.id)
    expect(existsSync(thumbnailCachePath(img.id, 1))).toBe(false)
    const link = listLibraryItems().find((i) => i.kind === 'link')!
    expect(deleteArtifact(link.id)).toEqual({ removedFiles: false, keptPaths: [] })
  })

  it('ownArtifactDir lehnt Pfadteile in IDs ab', () => {
    expect(ownArtifactDir({ id: '../x', projectId })).toBeNull()
    expect(ownArtifactDir({ id: 'art_1', projectId: '..' })).toBeNull()
  })
})
