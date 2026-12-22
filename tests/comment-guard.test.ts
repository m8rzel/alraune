// Comments in the main process: "Comment only" allows commenting, replying and resolving, but no saving;
// "Read only" also blocks comments. Nobody changes others' comments, only owner/admin delete them. Deleting leaves
// a deletion marker for sync. Mutation probe: without assertCanComment in addDocComment/addComment → red.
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

describe('Comments and per-artifact rights', () => {
  it('comment only: comment, reply, resolve – do not save; read only: none of it', async () => {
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

  it('foreign comments: do not change; delete only as owner/admin; deletion marker for sync', async () => {
    const doc = createDoc(projectId, 'Fremd', 'Text\n')
    const c = await addDocComment({ docId: doc.id, quote: '', body: 'Von Alice' })
    // as from sync: author is another account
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
    // own comment never synced: delete without marker (otherwise it would stay with others forever)
    const mine = await addDocComment({ docId: doc.id, quote: '', body: 'Gleich wieder weg' })
    deleteDocComment(mine.id)
    expect(getRepo().db.prepare('SELECT 1 FROM hub_comment_tombstones WHERE id = ?').get(mine.id)).toBeUndefined()
  })
})
