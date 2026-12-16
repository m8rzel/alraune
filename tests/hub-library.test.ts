// Bibliothek: Import (Datei, HTML, Link), Quelle, Versionen (hochladen, ansehen, wiederherstellen), Kommentare → Thread/Chat.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import {
  addComment,
  artifactCommentText,
  importFile,
  importLink,
  kindForFile,
  listComments,
  listHubArtifacts,
  listVersions,
  restoreVersion,
  setSource,
  uploadVersion,
  versionPreview
} from '../src/main/hub/library'
import { publishArtifact } from '../src/main/mcp/tools'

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
    const art = publishArtifact({ projectId, threadId }, { title: 'Pricing', html: '<i>x</i>' })
    sent.length = 0
    const c = await addComment(art.id, '  Button größer  ')
    expect(c.deliveredTo).toBe('thread')
    expect(c.threadId).toBe(threadId)
    expect(sent).toEqual([{ to: 'thread', id: threadId, text: 'Kommentar zu Artefakt „Pricing“ v1: Button größer' }])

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
    const art = publishArtifact({ projectId, threadId }, { title: 'Fehler', html: '<i>x</i>' })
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
