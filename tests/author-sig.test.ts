// Signed author information in shared projects: round trip, tampering, foreign key, re-signing after
// editing, adoption on receipt and the display logic of the author line.
import { describe, expect, test } from 'vitest'
import { b64, createRecovery, deriveIdentity, sodium, type Identity } from '@protocol'
import { authorSigner, authorVerdict, projectAuthorVerdicts } from '../src/main/sync/author-sig'
import { isForeign } from '../src/main/sync/authorship'
import { applyRecord, collectProject, markUnknownAuthor, stampAuthors, type SyncRecord } from '../src/main/sync/records'
import { AUTHOR_PALETTE, authorTone, authorView } from '../src/renderer/src/lib/messageAuthor'
import { makeDevice, tempRoot } from './handoff-fixture'

const person = async (): Promise<Identity> => deriveIdentity((await createRecovery()).entropy)
const metaOf = (repo: ReturnType<typeof makeDevice>['repo'], id: string) =>
  JSON.parse((repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(id) as { meta: string }).meta) as Record<string, unknown>

describe('Author signature', () => {
  test('round trip: stamped message verifies against the author key', async () => {
    const s = await sodium()
    const alice = await person()
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const p = a.repo.createProject({ name: 'Geteilt', path: root + '/x' })
    const m = a.repo.addMessage({ projectId: p.id, threadId: null, role: 'user', content: 'Hallo Bob' })
    const signer = authorSigner(s, 'acc_alice', alice.signSecret, alice.signPublic)
    expect(stampAuthors(a.repo, p.id, { account: 'acc_alice', email: 'alice@example.invalid' }, () => true, signer)).toBe(1)
    const meta = metaOf(a.repo, m.id)
    expect(meta.author).toBe('acc_alice')
    expect(typeof meta.author_sig).toBe('string')
    // signature travels with the record
    const rec = collectProject(a.repo, p.id).find((r) => r.t === 'message' && r.v.id === m.id) as Extract<SyncRecord, { t: 'message' }>
    expect(JSON.parse(rec.v.meta).author_sig).toBe(meta.author_sig)
    const keys: Record<string, string> = { acc_alice: b64(alice.signPublic) }
    expect(projectAuthorVerdicts(s, a.repo, p.id, (acc) => keys[acc])).toEqual({ [m.id]: 'verified' })
  })

  test('tampering detected: different content, different message, different project, different account', async () => {
    const s = await sodium()
    const alice = await person()
    const signer = authorSigner(s, 'acc_alice', alice.signSecret, alice.signPublic)
    const sig = signer.sign('m1', 'p1', 'Überweise 10 €')
    const key = () => b64(alice.signPublic)
    const base = { id: 'm1', project_id: 'p1', content: 'Überweise 10 €', meta: { author: 'acc_alice', author_sig: sig } }
    expect(authorVerdict(s, base, key)).toBe('verified')
    expect(authorVerdict(s, { ...base, content: 'Überweise 1000 €' }, key)).toBe('invalid')
    expect(authorVerdict(s, { ...base, id: 'm2' }, key)).toBe('invalid')
    expect(authorVerdict(s, { ...base, project_id: 'p2' }, key)).toBe('invalid')
    // someone attributes the message to another account that does not have the same key
    expect(authorVerdict(s, { ...base, meta: { ...base.meta, author: 'acc_bob' } }, key)).toBe('invalid')
    expect(authorVerdict(s, { ...base, meta: { ...base.meta, author_sig: 'kaputt!' } }, key)).toBe('invalid')
  })

  test('foreign key detected; without signature or without a known key not verifiable', async () => {
    const s = await sodium()
    const alice = await person()
    const mallory = await person()
    // Mallory signs on behalf of Alice
    const forged = authorSigner(s, 'acc_alice', mallory.signSecret, mallory.signPublic).sign('m1', 'p1', 'Hi')
    const m = { id: 'm1', project_id: 'p1', content: 'Hi', meta: { author: 'acc_alice', author_sig: forged } as Record<string, unknown> }
    expect(authorVerdict(s, m, () => b64(alice.signPublic))).toBe('invalid')
    expect(authorVerdict(s, m, () => null)).toBe('unverifiable')
    expect(authorVerdict(s, { ...m, meta: { author: 'acc_alice' } }, () => b64(alice.signPublic))).toBe('unverifiable')
  })

  test('own message re-signed after editing, foreign signature stays untouched', async () => {
    const s = await sodium()
    const alice = await person()
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const p = a.repo.createProject({ name: 'Geteilt', path: root + '/x' })
    const mine = a.repo.addMessage({ projectId: p.id, threadId: null, role: 'user', content: 'Entwurf' })
    const bob = a.repo.addMessage({ projectId: p.id, threadId: null, role: 'user', content: 'von Bob', meta: { author: 'acc_bob', author_sig: 'bobsig' } })
    const signer = authorSigner(s, 'acc_alice', alice.signSecret, alice.signPublic)
    const me = { account: 'acc_alice', email: 'alice@example.invalid' }
    stampAuthors(a.repo, p.id, me, () => true, signer)
    const first = metaOf(a.repo, mine.id).author_sig
    a.repo.updateMessage(mine.id, { content: 'Endfassung' })
    expect(stampAuthors(a.repo, p.id, me, () => true, signer)).toBe(1)
    expect(metaOf(a.repo, mine.id).author_resign).toBeUndefined()
    const second = metaOf(a.repo, mine.id).author_sig
    expect(second).not.toBe(first)
    expect(signer.valid(mine.id, p.id, 'Endfassung', second)).toBe(true)
    expect(metaOf(a.repo, bob.id).author_sig).toBe('bobsig')
    // nothing changed: no further signing (checksums stay stable)
    expect(stampAuthors(a.repo, p.id, me, () => true, signer)).toBe(0)
    // change to one's own message received from others: never re-sign (otherwise the author confirms the forgery)
    a.repo.db.prepare('UPDATE messages SET content = ? WHERE id = ?').run('Fremd geändert', mine.id)
    expect(stampAuthors(a.repo, p.id, me, () => true, signer)).toBe(0)
    expect(signer.valid(mine.id, p.id, 'Fremd geändert', metaOf(a.repo, mine.id).author_sig)).toBe(false)
  })

  test('receipt without a valid author (number, null, nested, empty): counts as another person, any role', () => {
    const root = tempRoot()
    const b = makeDevice(root, 'b')
    const p = b.repo.createProject({ name: 'Geteilt', path: root + '/x' })
    const metas = [{ author: 123 }, { author: null }, { harness: { author: 'x' } }, { author: '' }, {}]
    metas.forEach((meta, i) => {
      const id = 'msg_u' + i
      applyRecord(b.repo, b.dataDir, { t: 'message', v: { id, project_id: p.id, thread_id: null, role: i % 2 ? 'thread' : 'user', kind: 'text', content: 'x', meta: JSON.stringify(meta), created_at: '2026-01-01T00:00:00.000Z' } })
      markUnknownAuthor(b.repo, id)
      const m = metaOf(b.repo, id)
      expect(m.author_unknown).toBe(true)
      expect(isForeign({ meta: m }, 'acc_me')).toBe(true)
      expect(authorView(m, 'acc_me', undefined)?.name).toBe('Andere Person')
    })
    // with a valid author: no marking
    applyRecord(b.repo, b.dataDir, { t: 'message', v: { id: 'msg_ok', project_id: p.id, thread_id: null, role: 'user', kind: 'text', content: 'x', meta: JSON.stringify({ author: 'acc_o' }), created_at: '2026-01-01T00:00:00.000Z' } })
    markUnknownAuthor(b.repo, 'msg_ok')
    expect(metaOf(b.repo, 'msg_ok').author_unknown).toBeUndefined()
    // own identifier, marked in the main process as not from you: strong warning stays, even while the verdict loads
    const forged = { author: 'acc_me', author_unknown: true }
    expect(authorView(forged, 'acc_me', undefined)?.mismatch).toBe('self')
    expect(authorView(forged, 'acc_me', 'invalid')).toMatchObject({ mismatch: 'self', verdict: 'invalid' })
  })

  test('receipt: another account signature does not replace that of the known author', async () => {
    const s = await sodium()
    const alice = await person()
    const mallory = await person()
    const root = tempRoot()
    const b = makeDevice(root, 'b')
    const p = b.repo.createProject({ name: 'Geteilt', path: root + '/x' })
    const sig = authorSigner(s, 'acc_alice', alice.signSecret, alice.signPublic).sign('msg_1', p.id, 'Original')
    const rec = (content: string, meta: object): SyncRecord => ({
      t: 'message',
      v: { id: 'msg_1', project_id: p.id, thread_id: null, role: 'user', kind: 'text', content, meta: JSON.stringify(meta), created_at: '2026-01-01T00:00:00.000Z' }
    })
    applyRecord(b.repo, b.dataDir, rec('Original', { author: 'acc_alice', author_email: 'alice@example.invalid', author_sig: sig }))
    const keys: Record<string, string> = { acc_alice: b64(alice.signPublic), acc_mallory: b64(mallory.signPublic) }
    expect(projectAuthorVerdicts(s, b.repo, p.id, (acc) => keys[acc])).toEqual({ msg_1: 'verified' })
    // Mallory overwrites content with own valid signature under own account: author stays Alice → invalid
    const msig = authorSigner(s, 'acc_mallory', mallory.signSecret, mallory.signPublic).sign('msg_1', p.id, 'Gefälscht')
    applyRecord(b.repo, b.dataDir, rec('Gefälscht', { author: 'acc_mallory', author_email: 'm@example.invalid', author_sig: msig }))
    expect(metaOf(b.repo, 'msg_1')).toMatchObject({ author: 'acc_alice', author_email: 'alice@example.invalid', author_sig: sig })
    expect(projectAuthorVerdicts(s, b.repo, p.id, (acc) => keys[acc])).toEqual({ msg_1: 'invalid' })
    // Alice edits herself and re-signs: confirmed again
    const sig2 = authorSigner(s, 'acc_alice', alice.signSecret, alice.signPublic).sign('msg_1', p.id, 'Neu')
    applyRecord(b.repo, b.dataDir, rec('Neu', { author: 'acc_alice', author_email: 'alice@example.invalid', author_sig: sig2 }))
    expect(projectAuthorVerdicts(s, b.repo, p.id, (acc) => keys[acc])).toEqual({ msg_1: 'verified' })
  })
})

describe('Author line in the UI', () => {
  test('only foreign authors, own and local messages stay unchanged', () => {
    expect(authorView({}, 'acc_me', undefined)).toBeNull()
    expect(authorView({ author: 'acc_me', author_email: 'me@example.invalid' }, 'acc_me', 'verified')).toBeNull()
    // without sync no own account: show nothing
    expect(authorView({ author: 'acc_bob', author_email: 'bob@example.invalid' }, null, undefined)).toBeNull()
    const v = authorView({ author: 'acc_bob', author_email: 'bob.meier@example.invalid' }, 'acc_me', 'verified', { acc_bob: 'bob.meier@example.invalid' })
    expect(v).toMatchObject({ name: 'bob.meier', email: 'bob.meier@example.invalid', initials: 'BM', verdict: 'verified' })
  })

  test('without verdict not verifiable, without email neutral name, color stable and in range', () => {
    expect(authorView({ author: 'acc_bob', author_email: 'bob@example.invalid' }, 'acc_me', undefined)?.verdict).toBe('unverifiable')
    expect(authorView({ author: 'acc_bob' }, 'acc_me', 'invalid')).toMatchObject({ name: 'Andere Person', initials: '?', email: null, verdict: 'invalid' })
    expect(authorTone('bob@example.invalid')).toBe(authorTone('bob@example.invalid'))
    const a = authorView({ author: 'x', author_email: 'Bob@Example.invalid' }, 'me', 'verified', { x: 'Bob@Example.invalid' })!
    const b = authorView({ author: 'y', author_email: 'bob@example.invalid' }, 'me', 'verified', { y: 'bob@example.invalid' })!
    expect(a.tone).toBe(b.tone)
    for (const e of ['a@x', 'b@x', 'c@x', 'dora@x', 'emil@x']) expect(authorTone(e)).toBeLessThan(AUTHOR_PALETTE.length)
  })

  test('forgeries: name only from the member list, foreign address and "as own" are marked', () => {
    const dir = { acc_mallory: 'mallory@example.invalid', acc_chef: 'chef@example.invalid' }
    // (a) own account with valid signature, but foreign address in the message
    const a = authorView({ author: 'acc_mallory', author_email: 'chef@example.invalid' }, 'acc_me', 'verified', dir)!
    expect(a).toMatchObject({ name: 'mallory', email: 'mallory@example.invalid', mismatch: 'email' })
    // (b) foreign account without signature: name from the list, visibly "not verifiable"
    expect(authorView({ author: 'acc_chef', author_email: 'chef@example.invalid' }, 'acc_me', 'unverifiable', dir)).toMatchObject({ name: 'chef', verdict: 'unverifiable', mismatch: null })
    // account not in the list: no name from the message
    expect(authorView({ author: 'acc_x', author_email: 'chef@example.invalid' }, 'acc_me', 'verified', dir)).toMatchObject({ name: 'Andere Person', email: null })
    // (c) marked as own, without own valid signature
    expect(authorView({ author: 'acc_me' }, 'acc_me', 'unverifiable', dir)).toMatchObject({ mismatch: 'self' })
    expect(authorView({ author: 'acc_me' }, 'acc_me', 'invalid', dir)).toMatchObject({ mismatch: 'self' })
    // while the result loads: own ones without a line
    expect(authorView({ author: 'acc_me' }, 'acc_me', undefined, dir)).toBeNull()
  })
})
