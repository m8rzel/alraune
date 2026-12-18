// Docs: Versionen, Wiederherstellen, Kommentare mit Zitat-Anker, Weiterleitung an Threads.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import {
  addDocComment,
  anchorFound,
  createDoc,
  docCommentText,
  listDocComments,
  listDocs,
  listDocVersions,
  moveDoc,
  resolveDocComment,
  restoreDoc,
  saveDoc,
  sendDocComment
} from '../src/main/hub/docs'

const sent: { id: string; text: string }[] = []
let projectId: string
let threadId: string

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-hub-docs-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  threadId = getRepo().createThread({ projectId, title: 'Spec', harness: 'codex', status: 'review' }).id
  setDispatcherForTests({
    sendToThread: async (id, text) => void sent.push({ id, text }),
    sendChat: async () => undefined,
    startThread: async () => {
      throw new Error('nicht erwartet')
    }
  })
})
afterAll(() => setDispatcherForTests())

describe('Docs', () => {
  it('legt an, versioniert nur echte Änderungen und stellt wieder her', () => {
    const d = createDoc(projectId, ' Konzept ', '# A')
    expect(d.version).toBe(1)
    expect(saveDoc(d.id, { content: '# A' }).version).toBe(1)
    const d2 = saveDoc(d.id, { content: '# B' })
    expect(d2.version).toBe(2)
    const d3 = saveDoc(d.id, { title: 'Konzept v2' })
    expect(d3.version).toBe(3)
    expect(listDocVersions(d.id).map((v) => v.version)).toEqual([3, 2, 1])
    const r = restoreDoc(d.id, 1)
    expect(r.version).toBe(4)
    expect(r.content).toBe('# A')
    expect(r.title).toBe('Konzept')
    expect(listDocVersions(d.id)[0].author).toBe('restore:v1')
    expect(listDocs(projectId).map((x) => x.id)).toContain(d.id)
  })

  it('Speichern auf veraltetem Stand (inzwischen neuere Fassung von anderswo) führt zusammen statt zu überschreiben', () => {
    const d = createDoc(projectId, 'Gemeinsam', 'eins\nzwei\ndrei\n')
    // Neuere Fassung kommt an (z. B. gemeinsames Bearbeiten), während der Editor noch auf Version 1 steht
    const remote = saveDoc(d.id, { content: 'eins\nzwei\nDREI von anderswo\n' }, 'Abgleich')
    expect(remote.version).toBe(2)
    const mine = saveDoc(d.id, { content: 'EINS hier\nzwei\ndrei\n', title: 'Gemeinsam', baseVersion: 1 })
    expect(mine.version).toBe(3)
    expect(mine.content).toBe('EINS hier\nzwei\nDREI von anderswo\n')
    // Ohne baseVersion bleibt das alte Verhalten (Inhalt wird so gespeichert)
    expect(saveDoc(d.id, { content: 'neu' }).content).toBe('neu')
  })

  it('Kommentare mit Anker, erledigen, an Thread schicken', async () => {
    const d = createDoc(projectId, 'Plan', 'Wir bauen   zuerst\nden Login.')
    const c = await addDocComment({ docId: d.id, quote: 'zuerst den Login', body: 'Lieber zuerst Export' })
    expect(c.quote).toBe('zuerst den Login')
    expect(anchorFound(d.content, c.quote)).toBe(true)
    expect(anchorFound('anderer Text', c.quote)).toBe(false)
    expect(listDocs(projectId).find((x) => x.id === d.id)?.openComments).toBe(1)
    expect(resolveDocComment(c.id, true).resolved).toBe(true)
    expect(listDocs(projectId).find((x) => x.id === d.id)?.openComments).toBe(0)

    const sentC = await sendDocComment(c.id, threadId)
    expect(sentC.threadId).toBe(threadId)
    expect(sentC.sentAt).not.toBeNull()
    expect(sent.at(-1)).toEqual({ id: threadId, text: 'Kommentar zu Doc „Plan“ v1 zur Stelle „zuerst den Login“: Lieber zuerst Export' })

    const direct = await addDocComment({ docId: d.id, quote: '', body: 'Gesamt ok', threadId })
    expect(direct.threadId).toBe(threadId)
    expect(sent.at(-1)?.text).toBe('Kommentar zu Doc „Plan“ v1: Gesamt ok')
    expect(listDocComments(d.id)).toHaveLength(2)

    const other = getRepo().createProject({ name: 'Anderes', path: '/tmp' }).id
    const foreign = getRepo().createThread({ projectId: other, title: 'X', harness: 'codex', status: 'review' }).id
    await expect(sendDocComment(c.id, foreign)).rejects.toThrow(/anderen Projekt/)
    await expect(addDocComment({ docId: d.id, quote: 'x', body: ' ' })).rejects.toThrow(/leer/)
  })

  it('kürzt lange Zitate in der Nachricht', () => {
    const t = docCommentText({ title: 'D', version: 2 }, { quote: 'x'.repeat(400), body: 'b', version: 2 })
    expect(t.length).toBeLessThan(360)
    expect(t).toContain('…')
  })

  it('verschiebt ein Doc samt Versionen und Kommentaren in ein anderes Projekt', () => {
    const other = getRepo().createProject({ name: 'Ziel', path: '/tmp' }).id
    const d = createDoc(projectId, 'Umzug', '# 1')
    saveDoc(d.id, { content: '# 2' })
    addDocComment({ docId: d.id, quote: '2', body: 'passt' })
    const moved = moveDoc(d.id, other)
    expect(moved.projectId).toBe(other)
    expect(moved.version).toBe(2)
    expect(listDocs(other).map((x) => x.id)).toContain(d.id)
    expect(listDocs(projectId).map((x) => x.id)).not.toContain(d.id)
    expect(listDocVersions(d.id)).toHaveLength(2)
    expect(listDocComments(d.id)).toHaveLength(1)
    expect(() => moveDoc(d.id, 'prj_gibtsnicht')).toThrow('Projekt nicht gefunden')
  })

  it('verweigert das Verschieben, solange ein Projekt auf einem anderen Gerät läuft', () => {
    const locked = getRepo().createProject({ name: 'Woanders', path: '/tmp' }).id
    getRepo().db.prepare('UPDATE projects SET locked_by_device = ? WHERE id = ?').run('Gerät B', locked)
    const d = createDoc(projectId, 'Bleibt', '')
    expect(() => moveDoc(d.id, locked)).toThrow('läuft gerade auf Gerät B')
    expect(listDocs(projectId).map((x) => x.id)).toContain(d.id)
  })
})
