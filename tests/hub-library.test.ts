// Bibliothek: Import (Datei, HTML, Link), Quelle, Versionen (hochladen, ansehen, wiederherstellen), Kommentare → Thread/Chat.
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import {
  addComment,
  artifactCommentText,
  adoptWorkdirArtifact,
  addVersionFromText,
  importFile,
  importLink,
  listWorkdirArtifacts,
  readArtifactText,
  kindForFile,
  listComments,
  listHubArtifacts,
  listVersions,
  restoreVersion,
  setSource,
  uploadVersion,
  versionPreview
} from '../src/main/hub/library'
import { listArtifactsText, publishArtifact, readArtifactForTool, updateArtifactForTool } from '../src/main/mcp/tools'

const sent: { to: string; id: string; text: string }[] = []
let projectId: string
let threadId: string
let files: string

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-hub-lib-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'Landingpage', harness: 'claude-code', status: 'review' }).id
  files = mkdtempSync(join(tmpdir(), 'leitstand-hub-files-'))
  setDispatcherForTests({
    sendToThread: async (id, text) => void sent.push({ to: 'thread', id, text }),
    sendChat: async (id, text) => void sent.push({ to: 'chat', id, text }),
    startThread: async () => {
      throw new Error('nicht erwartet')
    }
  })
})
afterAll(() => setDispatcherForTests())

describe('Bibliothek', () => {
  it('erkennt die Art aus der Dateiendung', () => {
    expect(kindForFile('a.HTML')).toBe('html')
    expect(kindForFile('notiz.md')).toBe('markdown')
    expect(kindForFile('bild.png')).toBe('image')
    expect(kindForFile('daten.zip')).toBe('file')
  })

  it('importiert HTML mit gewählter Quelle und legt Version 1 an', () => {
    const f = join(files, 'entwurf.html')
    writeFileSync(f, '<h1>v1</h1>')
    const a = importFile({ projectId, filePath: f, source: 'chatgpt' })
    expect(a.kind).toBe('html')
    expect(a.source).toBe('chatgpt')
    expect(a.title).toBe('entwurf')
    expect(a.threadId).toBeNull()
    expect(readFileSync(join(getCtx().dataDir, 'artifacts', a.path), 'utf8')).toBe('<h1>v1</h1>')
    expect(listVersions(a.id).map((v) => v.version)).toEqual([1])
    expect(() => importFile({ projectId, filePath: f, source: 'thread' })).toThrow(/nicht wählbar/)
  })

  it('importiert Markdown mit Vorschau-Seite und beliebige Dateien', () => {
    const md = join(files, 'notiz.md')
    writeFileSync(md, '# Titel\n<script>x</script>')
    const a = importFile({ projectId, filePath: md })
    expect(a.kind).toBe('markdown')
    expect(a.path.endsWith('index.html')).toBe(true)
    expect(versionPreview(a.id, 1).html).toContain('&lt;script&gt;')
    // Quelltext für die gerenderte Vorschau (react-markdown ohne rohes HTML)
    expect(versionPreview(a.id, 1).markdown).toBe('# Titel\n<script>x</script>')
    const bin = join(files, 'daten.bin')
    writeFileSync(bin, Buffer.from([1, 2, 3]))
    const b = importFile({ projectId, filePath: bin, title: 'Rohdaten' })
    expect(b.kind).toBe('file')
    expect(versionPreview(b.id, 1).fileName).toBe('daten.bin')
  })

  it('importiert Links nur mit http(s)', () => {
    const l = importLink({ projectId, url: 'https://v0.dev/chat/abc', source: 'v0' })
    expect(l.kind).toBe('link')
    expect(l.source).toBe('v0')
    expect(l.originUrl).toBe('https://v0.dev/chat/abc')
    expect(l.title).toBe('v0.dev')
    expect(() => importLink({ projectId, url: 'javascript:alert(1)' })).toThrow(/http/)
    expect(() => importLink({ projectId, url: 'kein link' })).toThrow()
    expect(() => uploadVersion(l.id, join(files, 'entwurf.html'))).toThrow(/Link/)
    expect(setSource(l.id, 'gemini').source).toBe('gemini')
  })

  it('Versionen: hochladen, alte ansehen, wiederherstellen', () => {
    const f1 = join(files, 'seite.html')
    writeFileSync(f1, '<p>eins</p>')
    const a = importFile({ projectId, filePath: f1, source: 'upload' })
    const f2 = join(files, 'seite2.html')
    writeFileSync(f2, '<p>zwei</p>')
    const a2 = uploadVersion(a.id, f2, 'Farben angepasst')
    expect(a2.version).toBe(2)
    expect(readFileSync(join(getCtx().dataDir, 'artifacts', a2.path), 'utf8')).toBe('<p>zwei</p>')
    expect(versionPreview(a.id, 1).html).toBe('<p>eins</p>')
    const vs = listVersions(a.id)
    expect(vs.map((v) => v.version)).toEqual([2, 1])
    expect(vs[0].note).toBe('Farben angepasst')
    const a3 = restoreVersion(a.id, 1)
    expect(a3.version).toBe(3)
    expect(readFileSync(join(getCtx().dataDir, 'artifacts', a3.path), 'utf8')).toBe('<p>eins</p>')
    expect(listVersions(a.id)[0].note).toMatch(/Version 1/)
    expect(() => versionPreview(a.id, 9)).toThrow(/Version 9/)
  })

  it('übernimmt per MCP veröffentlichte Artefakte mit Quelle Thread und Version 1', () => {
    const art = publishArtifact({ projectId, threadId }, { title: 'Hero', html: '<b>hero</b>' })
    const row = listHubArtifacts(projectId).find((x) => x.id === art.id)!
    expect(row.source).toBe('thread')
    expect(listVersions(art.id)).toHaveLength(1)
    expect(() => setSource(art.id, 'upload')).toThrow()
    // neue Version auf ein MCP-Artefakt
    const f = join(files, 'hero2.html')
    writeFileSync(f, '<b>hero2</b>')
    expect(uploadVersion(art.id, f).version).toBe(2)
    expect(versionPreview(art.id, 1).html).toBe('<b>hero</b>')
  })

  it('Kommentare gehen an den erzeugenden Thread, sonst in den Projekt-Chat', async () => {
    const art = publishArtifact({ projectId, threadId }, { title: 'Pricing', html: '<i>x</i>', newArtifact: true })
    sent.length = 0
    const c = await addComment(art.id, '  Button größer  ')
    expect(c.deliveredTo).toBe('thread')
    expect(c.threadId).toBe(threadId)
    expect(sent).toEqual([{ to: 'thread', id: threadId, text: `Kommentar zu Artefakt „Pricing“ v1 (id ${art.id}; mit artifact_read lesen, Änderung mit artifact_update als neue Version speichern): Button größer` }])

    const l = importLink({ projectId, url: 'https://chatgpt.com/c/1', source: 'chatgpt', title: 'Idee' })
    const c2 = await addComment(l.id, 'Bitte umsetzen')
    expect(c2.deliveredTo).toBe('chat')
    expect(sent[1]).toEqual({ to: 'chat', id: projectId, text: 'Kommentar zu Artefakt „Idee“ v1: Bitte umsetzen' })
    expect(listComments(l.id)).toHaveLength(1)
    expect(listHubArtifacts(null).find((x) => x.id === l.id)?.commentCount).toBe(1)
    await expect(addComment(l.id, '   ')).rejects.toThrow(/leer/)
    expect(artifactCommentText({ title: 'X', version: 3 }, 'a')).toBe('Kommentar zu Artefakt „X“ v3: a')
  })

  it('vermerkt Zustellfehler am Kommentar', async () => {
    const art = publishArtifact({ projectId, threadId }, { title: 'Fehler', html: '<i>x</i>', newArtifact: true })
    setDispatcherForTests({
      sendToThread: async () => {
        throw new Error('Projekt läuft auf anderem Gerät')
      },
      sendChat: async () => undefined,
      startThread: async () => {
        throw new Error('x')
      }
    })
    const c = await addComment(art.id, 'Hallo')
    expect(c.deliveredTo).toBeNull()
    expect(c.error).toMatch(/anderem Gerät/)
  })
})

describe('Artefakte unabhängig von der Harness', () => {
  it('liest Markdown-Quelle und HTML, schreibt neue Versionen aus Text', () => {
    const md = publishArtifact({ projectId, threadId }, { title: 'Notiz', markdown: '# Hallo', newArtifact: true })
    expect(readArtifactText(md.id)).toMatchObject({ format: 'markdown', text: '# Hallo', version: 1, truncated: false })
    const v2 = addVersionFromText(md.id, { markdown: '# Hallo 2' }, 'Überschrift')
    expect(v2.version).toBe(2)
    expect(readArtifactText(md.id).text).toBe('# Hallo 2')
    expect(readArtifactText(md.id, 1).text).toBe('# Hallo')
    expect(listVersions(md.id)[0].note).toBe('Überschrift')
    const html = publishArtifact({ projectId, threadId: null }, { title: 'Seite', html: '<p>a</p>' })
    expect(readArtifactText(html.id)).toMatchObject({ format: 'html', text: '<p>a</p>' })
  })

  it('MCP-Werkzeuge: Liste, Lesen und Fortschreiben nur im eigenen Projekt', () => {
    const a = publishArtifact({ projectId, threadId }, { title: 'Bericht', html: '<h1>1</h1>', newArtifact: true })
    expect(listArtifactsText(projectId)).toContain(`${a.id} · Bericht · html · Version 1`)
    expect(readArtifactForTool(projectId, a.id)).toContain('<h1>1</h1>')
    expect(updateArtifactForTool({ projectId, threadId }, a.id, { html: '<h1>2</h1>', note: 'neu' }).version).toBe(2)
    expect(readArtifactForTool(projectId, a.id)).toContain('<h1>2</h1>')
    const other = getRepo().createProject({ name: 'Anderes', path: '/tmp' }).id
    expect(() => readArtifactForTool(other, a.id)).toThrow(/does not exist in this project/)
    expect(() => updateArtifactForTool({ projectId: other, threadId: null }, a.id, { html: 'x' })).toThrow(/does not exist in this project/)
    expect(() => updateArtifactForTool({ projectId, threadId }, a.id, {})).toThrow(/html or markdown/)
  })

  it('übernimmt Dateien aus .leitstand/artifacts/ des Arbeitsordners, gleiche Datei → neue Version', () => {
    const wt = mkdtempSync(join(tmpdir(), 'leitstand-wt-'))
    const t = getRepo().createThread({ projectId, title: 'Grok-Thread', harness: 'grok', status: 'review' })
    getRepo().updateThread(t.id, { worktreePath: wt })
    expect(listWorkdirArtifacts(t.id)).toEqual([])
    mkdirSync(join(wt, '.leitstand', 'artifacts'), { recursive: true })
    writeFileSync(join(wt, '.leitstand', 'artifacts', 'bericht.html'), '<h1>v1</h1>')
    const [f] = listWorkdirArtifacts(t.id)
    expect(f).toMatchObject({ relPath: join('.leitstand', 'artifacts', 'bericht.html'), artifactId: null, upToDate: false })
    const a = adoptWorkdirArtifact(t.id, f.relPath)
    expect(a).toMatchObject({ title: 'bericht', threadId: t.id, version: 1, source: 'thread' })
    expect(listWorkdirArtifacts(t.id)[0]).toMatchObject({ artifactId: a.id, upToDate: true })
    writeFileSync(join(wt, '.leitstand', 'artifacts', 'bericht.html'), '<h1>v2</h1>')
    expect(listWorkdirArtifacts(t.id)[0].upToDate).toBe(false)
    const a2 = adoptWorkdirArtifact(t.id, f.relPath)
    expect(a2.id).toBe(a.id)
    expect(a2.version).toBe(2)
    expect(readArtifactText(a.id).text).toBe('<h1>v2</h1>')
    expect(() => adoptWorkdirArtifact(t.id, '../geheim.html')).toThrow(/Nur Dateien direkt/)
    // .leitstand/artifacts als Verknüpfung nach außen: nichts anbieten, nichts übernehmen
    const wt2 = mkdtempSync(join(tmpdir(), 'leitstand-wt2-'))
    const outside = mkdtempSync(join(tmpdir(), 'leitstand-out-'))
    writeFileSync(join(outside, 'privat.html'), 'privat')
    mkdirSync(join(wt2, '.leitstand'))
    symlinkSync(outside, join(wt2, '.leitstand', 'artifacts'))
    const t2 = getRepo().createThread({ projectId, title: 'Link', harness: 'grok', status: 'review' })
    getRepo().updateThread(t2.id, { worktreePath: wt2 })
    expect(listWorkdirArtifacts(t2.id)).toEqual([])
    expect(() => adoptWorkdirArtifact(t2.id, join('.leitstand', 'artifacts', 'privat.html'))).toThrow(/Verknüpfung nach außen/)
    // SSH-Projekt: lokaler Pfad wäre die falsche Kopie → nichts anbieten, nichts übernehmen
    const sshProject = getRepo().createProject({ name: 'Fern', path: '/tmp' }).id
    getRepo().updateProject(sshProject, { location: 'ssh:mini' })
    const st = getRepo().createThread({ projectId: sshProject, title: 'Fern', harness: 'grok', status: 'review' })
    getRepo().updateThread(st.id, { worktreePath: wt })
    expect(listWorkdirArtifacts(st.id)).toEqual([])
    expect(() => adoptWorkdirArtifact(st.id, f.relPath)).toThrow(/SSH target/)
    // Verknüpfung auf eine Datei außerhalb: weder angeboten noch übernommen
    writeFileSync(join(wt, 'geheim.txt'), 'geheim')
    symlinkSync(join(wt, 'geheim.txt'), join(wt, '.leitstand', 'artifacts', 'link.txt'))
    expect(listWorkdirArtifacts(t.id).map((x) => x.relPath)).not.toContain(join('.leitstand', 'artifacts', 'link.txt'))
    expect(() => adoptWorkdirArtifact(t.id, join('.leitstand', 'artifacts', 'link.txt'))).toThrow(/Verknüpfungen/)
    expect(() => adoptWorkdirArtifact(t.id, join('.leitstand', 'artifacts', '..', '..', 'x.html'))).toThrow()
  })
})
