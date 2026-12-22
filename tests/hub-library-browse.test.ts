// Library block 5: list with excerpt/thread, full-text search, thumbnail cache, rename, delete (own folder only), export, clipboard.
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

// 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-lib5-')), deviceName: 'Test' })
  projectDir = mkdtempSync(join(tmpdir(), 'leitstand-lib5-projekt-'))
  projectId = getRepo().createProject({ name: 'Demo', path: projectDir }).id
  threadId = getRepo().createThread({ projectId, title: 'Landingpage', harness: 'codex', status: 'review' }).id
  files = mkdtempSync(join(tmpdir(), 'leitstand-lib5-files-'))
})

describe('Library: list and search', () => {
  it('returns project name, thread harness, file name and text excerpt', () => {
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

  it('finds text in HTML without scripts and tags, with excerpt', () => {
    publishArtifact({ projectId, threadId: null }, { title: 'Seite', html: '<html><script>var geheimwort=1</script><body><h1>Willkommen</h1><p>Hier steht das Zauberwort Rhabarber.</p></body></html>' })
    const hits = searchLibraryText('rhabarber')
    expect(hits).toHaveLength(1)
    expect(hits[0].snippet).toContain('Zauberwort Rhabarber')
    expect(searchLibraryText('geheimwort')).toHaveLength(0)
    expect(searchLibraryText('k')).toHaveLength(0) // too short
  })

  it('htmlToText and snippetAround', () => {
    expect(htmlToText('<style>a{}</style><b>A&amp;B</b>  <i>c</i>')).toBe('A&B c')
    const long = 'x'.repeat(200) + ' Treffer ' + 'y'.repeat(200)
    const s = snippetAround(long, long.indexOf('Treffer'), 7)
    expect(s.startsWith('…')).toBe(true)
    expect(s.endsWith('…')).toBe(true)
    expect(s).toContain('Treffer')
  })
})

describe('Library: thumbnail', () => {
  it('shrinks images once and uses the cache afterwards', () => {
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

  it('returns no thumbnail for non-images', () => {
    const md = listLibraryItems().find((i) => i.title === 'Plan')!
    expect(artifactThumbnail(md.id)).toBeNull()
  })
})

describe('Library: actions', () => {
  it('renames and rejects empty titles', () => {
    const a = listLibraryItems().find((i) => i.title === 'Seite')!
    expect(renameArtifact(a.id, '  Neue   Seite ').title).toBe('Neue Seite')
    expect(() => renameArtifact(a.id, '   ')).toThrow(/leer/)
  })

  it('exports the Markdown source and copies text/link into the clipboard payload', () => {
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

  it('deletes DB entry, all versions and its own folder – project files stay', () => {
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
    // The source files in the project are untouched
    expect(readFileSync(src, 'utf8')).toBe('<h1>v1</h1>')
    expect(readFileSync(v2, 'utf8')).toBe('<h1>v2</h1>')
  })

  it('deletes no files outside its own folder, only reports them', () => {
    // Legacy data: path points to a foreign folder in the data folder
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

  it('deletes links without file access and removes cached thumbnails', () => {
    const img = listLibraryItems().find((i) => i.kind === 'image')!
    expect(existsSync(thumbnailCachePath(img.id, 1))).toBe(true)
    deleteArtifact(img.id)
    expect(existsSync(thumbnailCachePath(img.id, 1))).toBe(false)
    const link = listLibraryItems().find((i) => i.kind === 'link')!
    expect(deleteArtifact(link.id)).toEqual({ removedFiles: false, keptPaths: [] })
  })

  it('ownArtifactDir rejects path segments in IDs', () => {
    expect(ownArtifactDir({ id: '../x', projectId })).toBeNull()
    expect(ownArtifactDir({ id: 'art_1', projectId: '..' })).toBeNull()
  })
})
