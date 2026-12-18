// Herunterladen: eigenständige HTML-Datei, ZIP mit allem, Projektordner – ohne interne Kennungen, Pfade oder Alraune-Verweise
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { beforeAll, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { downloadFileName, downloadToProjectFolder, inlineHtml, projectZip, selfContainedHtml, writeDownload } from '../src/main/hub/download'
import { createDesignForTool, exportArtifactForTool, publishArtifact } from '../src/main/mcp/tools'
import { downloadOptions } from '../src/shared/download'
import { getVersionPath } from '../src/main/hub/library'

let projectId: string
let folder: string
const page = (t: string) => `<!DOCTYPE html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>${t}</h1><img src="bild.png"></body></html>`

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-download-')), deviceName: 'Test' })
  folder = mkdtempSync(join(tmpdir(), 'leitstand-dl-projekt-'))
  projectId = getRepo().createProject({ name: 'App', path: folder }).id
})

const unzipList = (file: string) => execFileSync('unzip', ['-Z1', file], { encoding: 'utf8' }).trim().split('\n').sort()

describe('Herunterladen', () => {
  it('Formate je Art', () => {
    expect(downloadOptions('html', true).map((o) => o.format)).toEqual(['html', 'zip', 'pdf', 'png', 'png2x'])
    expect(downloadOptions('html', false).map((o) => o.format)).toContain('png2x')
    expect(downloadOptions('markdown', false).map((o) => o.format)).toContain('md')
    expect(downloadOptions('link', false)).toEqual([])
    expect(downloadOptions('image', false).map((o) => o.format)).toEqual(['original'])
  })

  it('Eingebettet wird nur, was im Versionsordner liegt; Alraune-Verweise fallen weg', () => {
    const d = mkdtempSync(join(tmpdir(), 'inline-'))
    writeFileSync(join(d, 'style.css'), 'body{background:url(bg.png)}')
    writeFileSync(join(d, 'bg.png'), Buffer.from([1, 2, 3]))
    writeFileSync(join(d, 'bild.png'), Buffer.from([4, 5, 6]))
    const out = inlineHtml(page('X') + '<img src="../geheim.png"><a href="leitstand-artifact://art_x/@v1/">x</a>', d, d)
    expect(out).toContain('<style>body{background:url("data:image/png;base64,')
    expect(out).toContain('src="data:image/png;base64,BAUG"')
    expect(out).toContain('src="../geheim.png"') // außerhalb: unverändert, nicht gelesen
    expect(out).not.toContain('leitstand-artifact://')
  })

  it('Design: eine HTML-Datei mit allen Boards, ZIP mit index.html und README, ohne Kennungen', async () => {
    const a = createDesignForTool({ projectId, threadId: null }, { title: 'Shop', boards: [{ name: 'Start', html: '<h1>START</h1>' }, { name: 'Kasse', html: '<h1>KASSE</h1>' }] })
    const html = selfContainedHtml(a.id)
    expect(html).toContain('START')
    expect(html).toContain('KASSE')
    expect(html).toContain('ArrowRight')
    expect(html).not.toContain(a.id)
    expect(html).not.toContain(getCtx().dataDir)
    const zip = join(folder, 'out.zip')
    await writeDownload(a.id, 'zip', zip)
    const names = unzipList(zip)
    expect(names).toContain('Shop/index.html')
    expect(names).toContain('Shop/README.md')
    expect(names).toContain('Shop/boards/start.html')
    expect(names.filter((n) => n === 'Shop/index.html')).toHaveLength(1)
    const readme = execFileSync('unzip', ['-p', zip, 'Shop/README.md'], { encoding: 'utf8' })
    expect(readme).not.toContain(a.id)
    expect(readme).toContain('Pfeiltasten')
  })

  it('HTML-Seite mit Dateien daneben: eingebettet; Projektordner bekommt Exporte/ ohne zu überschreiben', async () => {
    const a = publishArtifact({ projectId, threadId: null }, { title: 'Bericht', html: page('BERICHT') })
    const dir = join(getCtx().dataDir, 'artifacts', dirname(a.path))
    writeFileSync(join(dir, 'style.css'), 'h1{color:red}')
    writeFileSync(join(dir, 'bild.png'), Buffer.from([7, 8, 9]))
    expect(selfContainedHtml(a.id)).toContain('<style>h1{color:red}</style>')
    expect(downloadFileName(a.id, 'html')).toBe('Bericht.html')
    const p1 = await downloadToProjectFolder(a.id, 'html')
    const p2 = await downloadToProjectFolder(a.id, 'html')
    expect(p1).toBe(join(folder, 'Exporte', 'Bericht.html'))
    expect(p2).toBe(join(folder, 'Exporte', 'Bericht 2.html'))
    expect(readFileSync(p1, 'utf8')).toContain('BERICHT')
    expect(await exportArtifactForTool(projectId, a.id, 'zip')).toContain(join(folder, 'Exporte', 'Bericht.zip'))
    expect(existsSync(join(folder, 'Exporte', 'Bericht.zip'))).toBe(true)
  })

  it('Lange Markdown-Texte ungekürzt; Editor-Markierungen und Verknüpfungen nach außen bleiben draußen', async () => {
    const long = Array.from({ length: 200 }, (_, i) => `Zeile ${i + 1}`).join('\n\n')
    const a = publishArtifact({ projectId, threadId: null }, { title: 'Lang', markdown: `# Lang\n\n${long}` })
    expect(selfContainedHtml(a.id)).toContain('Zeile 200')
    const md = join(folder, 'lang.md')
    await writeDownload(a.id, 'md', md)
    expect(readFileSync(md, 'utf8')).toContain('Zeile 200')
    expect(inlineHtml('<div data-ls-id="x1"><p data-ls-id=\'x2\'>a</p></div>', folder, folder)).toBe('<div><p>a</p></div>')
    const d = mkdtempSync(join(tmpdir(), 'link-'))
    writeFileSync(join(folder, 'aussen.png'), Buffer.from([1]))
    symlinkSync(join(folder, 'aussen.png'), join(d, 'innen.png'))
    expect(inlineHtml('<img src="innen.png">', d, d)).toBe('<img src="innen.png">')
  })

  it('Markdown: Quelle und gesetzte Seite; fremde Projekte und falsche Formate werden abgelehnt', async () => {
    const a = publishArtifact({ projectId, threadId: null }, { title: 'Notiz', markdown: '# Titel\n\nText' })
    const md = join(folder, 'n.md')
    await writeDownload(a.id, 'md', md)
    expect(readFileSync(md, 'utf8')).toContain('# Titel')
    expect(selfContainedHtml(a.id)).toContain('<h1>Titel</h1>')
    await expect(writeDownload(a.id, 'png', join(folder, 'x.png'))).rejects.toThrow(/Format/)
    const other = getRepo().createProject({ name: 'Anderes', path: folder }).id
    await expect(exportArtifactForTool(other, a.id)).rejects.toThrow(/gibt es in diesem Projekt nicht/)
  })

  it('Ganzes Projekt als ZIP: je Artefakt ein Ordner, gleiche Titel getrennt, README mit Übersicht', () => {
    const pid = getRepo().createProject({ name: 'Website', path: folder }).id
    publishArtifact({ projectId: pid, threadId: null }, { title: 'Notiz', markdown: '# A' })
    publishArtifact({ projectId: pid, threadId: null }, { title: 'Notiz', markdown: '# B' })
    const d = createDesignForTool({ projectId: pid, threadId: null }, { title: 'Shop', boards: [{ name: 'Start', html: '<h1>S</h1>' }] })
    const { name, data } = projectZip(pid)
    expect(name).toBe('Website.zip')
    const zip = join(folder, name)
    writeFileSync(zip, data)
    const names = unzipList(zip)
    expect(names).toContain('Website/README.md')
    expect(names).toContain('Website/Notiz/index.md')
    expect(names).toContain('Website/Notiz 2/index.md')
    expect(names).toContain('Website/Shop/boards/start.html')
    const readme = execFileSync('unzip', ['-p', zip, 'Website/README.md'], { encoding: 'utf8' })
    expect(readme).toContain('Shop/ – Shop (v1)')
    expect(readme).not.toContain(d.id)
    expect(() => projectZip(getRepo().createProject({ name: 'Leer', path: folder }).id)).toThrow(/noch keine Artefakte/)
    // Fehlende Dateien eines Artefakts: das ZIP entsteht trotzdem, die README nennt es
    const kaputt = publishArtifact({ projectId: pid, threadId: null }, { title: 'Weg', markdown: '# W' })
    rmSync(join(getCtx().dataDir, 'artifacts', getVersionPath(kaputt.id, 1)), { force: true })
    writeFileSync(zip, projectZip(pid).data)
    expect(execFileSync('unzip', ['-p', zip, 'Website/README.md'], { encoding: 'utf8' })).toContain('## Fehlt')
    expect(downloadFileName(d.id, 'png2x')).toBe('Shop (PNG @2x).zip')
  })
})
