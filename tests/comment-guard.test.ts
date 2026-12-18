// Kommentare im Hauptprozess: „Nur kommentieren“ erlaubt Kommentieren, Antworten und Erledigen, aber kein Speichern;
// „Nur lesen“ sperrt auch Kommentare. Fremde Kommentare ändert niemand, löschen nur Besitzer/Admin. Löschen hinterlässt
// einen Löschvermerk für den Abgleich. Mutationsprobe: ohne assertCanComment in addDocComment/addComment → rot.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { addDocComment, createDoc, deleteDocComment, editDocComment, listDocComments, replyDocComment, resolveDocComment, saveDoc } from '../src/main/hub/docs'
import { setArtifactGuard, setCommentAuthority } from '../src/main/sync/artifact-guard'

let projectId: string
let role: 'viewer' | 'commenter' | null = null
let moderator = false

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-comment-guard-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Geteilt', path: '/tmp' }).id
  setDispatcherForTests({ sendToThread: async () => undefined, sendChat: async () => undefined, startThread: async () => { throw new Error('nicht erwartet') } })
  setArtifactGuard(() => role)
  setCommentAuthority(() => ({ me: 'acc_bob', moderator }))
})
afterAll(() => {
  setArtifactGuard(null)
  setCommentAuthority(null)
  setDispatcherForTests()
})

describe('Kommentare und Rechte je Artefakt', () => {
  it('Nur kommentieren: kommentieren, antworten, erledigen – nicht speichern; Nur lesen: nichts davon', async () => {
    const doc = createDoc(projectId, 'Vertrag', 'Text\n')
    role = 'commenter'
    expect(() => saveDoc(doc.id, { content: 'Geändert\n' })).toThrow(/nur kommentieren/)
    const c = await addDocComment({ docId: doc.id, quote: 'Text', body: 'Frage' })
    expect(c).toMatchObject({ own: true, by: null, parentId: null })
    const r = replyDocComment(c.id, 'Antwort')
    expect(r.parentId).toBe(c.id)
    expect(resolveDocComment(c.id, true).resolved).toBe(true)
    expect(editDocComment(c.id, 'Frage, präziser').body).toBe('Frage, präziser')

    role = 'viewer'
    await expect(addDocComment({ docId: doc.id, quote: '', body: 'Darf nicht' })).rejects.toThrow(/nur lesen/)
    expect(() => replyDocComment(c.id, 'Darf nicht')).toThrow(/nur lesen/)
    expect(() => resolveDocComment(c.id, false)).toThrow(/nur lesen/)
    role = null
  })

  it('fremde Kommentare: nicht ändern; löschen nur als Besitzer/Admin; Löschvermerk für den Abgleich', async () => {
    const doc = createDoc(projectId, 'Fremd', 'Text\n')
    const c = await addDocComment({ docId: doc.id, quote: '', body: 'Von Alice' })
    // wie aus dem Abgleich: Autor ist ein anderes Konto
    getRepo().db.prepare('UPDATE hub_doc_comments SET author_account = ?, author_email = ? WHERE id = ?').run('acc_alice', 'alice@example.invalid', c.id)
    getRepo().db.prepare('INSERT INTO sync_pushed (object_id, record_id, hash) VALUES (?, ?, ?)').run('obj_test', `comment:${c.id}`, 'h')
    const seen = listDocComments(doc.id).find((x) => x.id === c.id)!
    expect(seen).toMatchObject({ own: false, canDelete: false, by: { account: 'acc_alice', email: 'alice@example.invalid' } })
    expect(() => editDocComment(c.id, 'Überschrieben')).toThrow(/Autor/)
    expect(() => deleteDocComment(c.id)).toThrow(/Besitzer und Admins/)
    moderator = true
    deleteDocComment(c.id)
    expect(listDocComments(doc.id)).toEqual([])
    expect(getRepo().db.prepare('SELECT doc_key FROM hub_comment_tombstones WHERE id = ?').get(c.id)).toEqual({ doc_key: `doc:${doc.id}` })
    moderator = false
    // Nie abgeglichener eigener Kommentar: löschen ohne Vermerk (der bliebe bei anderen sonst ewig liegen)
    const mine = await addDocComment({ docId: doc.id, quote: '', body: 'Gleich wieder weg' })
    deleteDocComment(mine.id)
    expect(getRepo().db.prepare('SELECT 1 FROM hub_comment_tombstones WHERE id = ?').get(mine.id)).toBeUndefined()
  })
})
