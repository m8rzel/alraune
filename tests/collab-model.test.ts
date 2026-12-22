// Simultaneous editing (Yjs): mapping doc/design ↔ Yjs document, merging parallel changes,
// three-way merge on save, protection when writing arrived states (project boundary, file names).
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyOrder, ingest, mergeDesign, mergeText, render, textDiff, type DesignContent, type DocContent } from '../src/main/sync/collab-model'
import { readLocal, writeLocal } from '../src/main/sync/collab-local'
import { CollabSync } from '../src/main/sync/collab'
import { makeDevice, tempRoot } from './handoff-fixture'

/** Two devices sync each other (Yjs updates in both directions) */
function exchange(a: Y.Doc, b: Y.Doc): void {
  const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
  const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
  Y.applyUpdate(b, ua)
  Y.applyUpdate(a, ub)
}

function fork(src: Y.Doc): Y.Doc {
  const d = new Y.Doc()
  Y.applyUpdate(d, Y.encodeStateAsUpdate(src))
  return d
}

const design = (over: Partial<DesignContent> = {}): DesignContent => ({
  kind: 'design',
  title: 'App',
  mode: null,
  boards: [
    { id: 'start', name: 'Start', group: null, width: 1440, height: 1024 },
    { id: 'login', name: 'Login', group: null, width: 1440, height: 1024 }
  ],
  notes: [{ id: 'n1', kind: 'note', text: 'Idee', x: 0, y: 0, width: 200, group: null }],
  html: { start: '<h1>Start</h1>\n<p>Text</p>\n', login: '<form>\n<input>\n</form>\n' },
  ...over
})

describe('Yjs mapping', () => {
  it('textDiff does not split surrogate pairs and finds the smallest change', () => {
    expect(textDiff('abc', 'abc')).toBeNull()
    expect(textDiff('abXc', 'abYc')).toEqual({ at: 2, remove: 1, insert: 'Y' })
    // 😀 and 😃 share the high surrogate: the change starts before it
    const d = textDiff('a😀b', 'a😃b')!
    expect(d.at).toBe(1)
    expect(d.insert).toBe('😃')
  })

  it('doc: round trip, no spurious change for equal content', () => {
    const d = new Y.Doc()
    const c: DocContent = { kind: 'doc', title: 'Konzept', text: '# Titel\nText' }
    ingest(d, c, 'local')
    expect(render(d)).toEqual(c)
    let updates = 0
    d.on('update', () => updates++)
    ingest(d, c, 'local')
    expect(updates).toBe(0)
  })

  it('doc: parallel changes at different places are both preserved', () => {
    const a = new Y.Doc()
    ingest(a, { kind: 'doc', title: 'K', text: 'Zeile A\nZeile B\nZeile C\n' }, 'local')
    const b = fork(a)
    ingest(a, { kind: 'doc', title: 'K', text: 'Zeile A von Alice\nZeile B\nZeile C\n' }, 'local')
    ingest(b, { kind: 'doc', title: 'K', text: 'Zeile A\nZeile B\nZeile C von Bob\n' }, 'local')
    exchange(a, b)
    expect((render(a) as DocContent).text).toBe('Zeile A von Alice\nZeile B\nZeile C von Bob\n')
    expect(render(b)).toEqual(render(a))
  })

  it('design: board HTML, properties, elements and order changed in parallel – nothing gets lost', () => {
    const a = new Y.Doc()
    ingest(a, design(), 'local')
    expect(render(a)).toEqual(design())
    const b = fork(a)
    // Alice: start of the start board, note moved, order of the boards swapped
    const ca = design()
    ca.html.start = '<h1>Start (Alice)</h1>\n<p>Text</p>\n'
    ca.notes = [{ ...ca.notes[0], x: 400 }]
    ca.boards = [ca.boards[1], ca.boards[0]]
    ingest(a, ca, 'local')
    // Bob: end of the start board, login renamed, new note
    const cb = design()
    cb.html.start = '<h1>Start</h1>\n<p>Text von Bob</p>\n'
    cb.boards = [cb.boards[0], { ...cb.boards[1], name: 'Anmelden' }]
    cb.notes = [...cb.notes, { id: 'n2', kind: 'note', text: 'Von Bob', x: 10, y: 10, width: 200, group: null }]
    ingest(b, cb, 'local')
    exchange(a, b)
    const ra = render(a) as DesignContent
    expect(render(b)).toEqual(ra)
    expect(ra.html.start).toBe('<h1>Start (Alice)</h1>\n<p>Text von Bob</p>\n')
    expect(ra.boards.map((x) => [x.id, x.name])).toEqual([
      ['login', 'Anmelden'],
      ['start', 'Start']
    ])
    expect(ra.notes.map((n) => [n.id, n.x])).toEqual([
      ['n1', 400],
      ['n2', 10]
    ])
  })

  it('applyOrder: move, insert, delete with few steps; two devices move different elements', () => {
    const d = new Y.Doc()
    const arr = d.getArray<string>('o')
    applyOrder(arr, ['a', 'b', 'c', 'd'])
    expect(arr.toArray()).toEqual(['a', 'b', 'c', 'd'])
    applyOrder(arr, ['d', 'a', 'c', 'x'])
    expect(arr.toArray()).toEqual(['d', 'a', 'c', 'x'])
    const e = fork(d)
    applyOrder(d.getArray<string>('o'), ['a', 'd', 'c', 'x']) // d to the back
    applyOrder(e.getArray<string>('o'), ['d', 'a', 'x', 'c']) // x to the front
    exchange(d, e)
    expect(d.getArray('o').toArray()).toEqual(e.getArray('o').toArray())
    expect([...d.getArray<string>('o').toArray()].sort()).toEqual(['a', 'c', 'd', 'x'])
  })

  it('mergeText: saving on an outdated state merges both changes', () => {
    expect(mergeText('eins\nzwei\ndrei\n', 'EINS\nzwei\ndrei\n', 'eins\nzwei\nDREI\n')).toBe('EINS\nzwei\nDREI\n')
    expect(mergeText('a', 'a', 'b')).toBe('b')
    expect(mergeText('a', 'b', 'a')).toBe('b')
  })
})

describe('Saving a design on a superseded state (mergeDesign)', () => {
  const note = (id: string, text: string, x = 0, y = 0) => ({ id, kind: 'note', text, x, y, width: 200, group: null })

  it('different elements: both changes stay, without conflict', () => {
    const base = design()
    const mine = design({ notes: [note('n1', 'Idee', 50, 60)] })
    const theirs = design({ notes: [note('n1', 'Idee'), note('n2', 'Von Bea')] })
    const r = mergeDesign(base, mine, theirs)
    expect(r.merged.notes).toEqual([note('n1', 'Idee', 50, 60), note('n2', 'Von Bea')])
    expect(r.conflicts).toEqual([])
  })

  it('the same element: the own version applies as a whole, the conflict is reported', () => {
    const base = design()
    const mine = design({ notes: [note('n1', 'Idee', 300, 0)] })
    const theirs = design({ notes: [note('n1', 'Idee von Bea', 0, 400)] })
    const r = mergeDesign(base, mine, theirs)
    expect(r.merged.notes).toEqual([note('n1', 'Idee', 300, 0)])
    expect(r.conflicts).toEqual([{ kind: 'note', id: 'n1', kept: 'mine' }])
    // the same change on both sides is not a conflict
    expect(mergeDesign(base, mine, mine).conflicts).toEqual([])
  })

  it('changing wins over deleting, no matter on which side (as in sync)', () => {
    const base = design()
    const moved = design({ notes: [note('n1', 'Idee', 9, 9)] })
    const gone = design({ notes: [] })
    const a = mergeDesign(base, gone, moved)
    expect(a.merged.notes).toEqual([note('n1', 'Idee', 9, 9)])
    expect(a.conflicts).toEqual([{ kind: 'note', id: 'n1', kept: 'theirs' }])
    const b = mergeDesign(base, moved, gone)
    expect(b.merged.notes).toEqual([note('n1', 'Idee', 9, 9)])
    expect(b.conflicts).toEqual([{ kind: 'note', id: 'n1', kept: 'mine' }])
    // deleted unchanged: stays deleted
    expect(mergeDesign(base, base, gone).merged.notes).toEqual([])
  })

  it('board HTML of both sides character-exact, board properties per board, order per element', () => {
    const base = design()
    const mine = design({
      html: { ...base.html, start: '<h1>Start</h1>\n<p>Text von Ali</p>\n' },
      boards: [base.boards[1], { ...base.boards[0], name: 'Startseite' }]
    })
    const theirs = design({
      html: { ...base.html, start: '<h1>Start (neu)</h1>\n<p>Text</p>\n' },
      boards: [...base.boards, { id: 'hilfe', name: 'Hilfe', group: null, width: 800, height: 600 }]
    })
    theirs.html.hilfe = '<p>Hilfe</p>'
    const r = mergeDesign(base, mine, theirs)
    expect(r.merged.html.start).toBe('<h1>Start (neu)</h1>\n<p>Text von Ali</p>\n')
    expect(r.mergedHtml).toEqual(['start'])
    // both insert after "login": the order of the two is arbitrary, but "start" comes after "login"
    const ids = r.merged.boards.map((b) => b.id)
    expect([...ids].sort()).toEqual(['hilfe', 'login', 'start'])
    expect(ids[0]).toBe('login')
    expect(r.merged.boards.find((b) => b.id === 'start')?.name).toBe('Startseite')
    expect(r.merged.html.hilfe).toBe('<p>Hilfe</p>')
    expect(r.conflicts).toEqual([])
  })

  it('title changed on both sides: own version, reported', () => {
    const r = mergeDesign(design(), design({ title: 'Mein Titel' }), design({ title: 'Ihr Titel' }))
    expect(r.merged.title).toBe('Mein Titel')
    expect(r.conflicts).toEqual([{ kind: 'title', id: '', kept: 'mine' }])
  })
})

describe('Writing arrived states locally', () => {
  const root = tempRoot()

  it('creates doc and design as a new version and reads them right back', () => {
    const dev = makeDevice(root, 'eins')
    const p = dev.repo.createProject({ name: 'P', path: join(root, 'p') })
    expect(writeLocal(dev.repo, dev.dataDir, 'doc:doc_x1', p.id, { kind: 'doc', title: 'Spec', text: 'Hallo' })).toBe(true)
    expect(readLocal(dev.repo, dev.dataDir, 'doc:doc_x1', p.id)).toEqual({ kind: 'doc', title: 'Spec', text: 'Hallo' })
    expect(writeLocal(dev.repo, dev.dataDir, 'design:art_x1', p.id, design())).toBe(true)
    expect(readLocal(dev.repo, dev.dataDir, 'design:art_x1', p.id)).toEqual(design())
    expect(writeLocal(dev.repo, dev.dataDir, 'design:art_x1', p.id, design({ title: 'App 2' }))).toBe(true)
    expect(dev.repo.getArtifact('art_x1')).toMatchObject({ version: 2, title: 'App 2', projectId: p.id })
  })

  it('never writes across the project boundary: the same ID in another project stays untouched', () => {
    const dev = makeDevice(root, 'zwei')
    const mine = dev.repo.createProject({ name: 'Privat', path: join(root, 'privat') })
    const shared = dev.repo.createProject({ name: 'Geteilt', path: join(root, 'geteilt') })
    writeLocal(dev.repo, dev.dataDir, 'doc:doc_geheim', mine.id, { kind: 'doc', title: 'Privat', text: 'Nur meins' })
    writeLocal(dev.repo, dev.dataDir, 'design:art_geheim', mine.id, design({ title: 'Privat' }))
    // a member of the shared project sends changes under the IDs of the private contents
    expect(writeLocal(dev.repo, dev.dataDir, 'doc:doc_geheim', shared.id, { kind: 'doc', title: 'X', text: 'überschrieben' })).toBe(false)
    expect(writeLocal(dev.repo, dev.dataDir, 'design:art_geheim', shared.id, design({ title: 'X' }))).toBe(false)
    expect(readLocal(dev.repo, dev.dataDir, 'doc:doc_geheim', mine.id)).toMatchObject({ text: 'Nur meins' })
    expect(readLocal(dev.repo, dev.dataDir, 'design:art_geheim', mine.id)).toMatchObject({ title: 'Privat' })
    // … and the private content cannot be read via the shared project either
    expect(readLocal(dev.repo, dev.dataDir, 'doc:doc_geheim', shared.id)).toBeNull()
  })

  it('board IDs become file names: invalid ones (paths) are dropped, nothing lands outside the version folder', () => {
    const dev = makeDevice(root, 'drei')
    const p = dev.repo.createProject({ name: 'P', path: join(root, 'p3') })
    const evil = design({
      boards: [{ id: '../../../ausbruch', name: 'Böse', group: null, width: 100, height: 100 }, { id: 'ok', name: 'Gut', group: null, width: 100, height: 100 }],
      html: { '../../../ausbruch': '<p>raus</p>', ok: '<p>gut</p>' }
    })
    expect(writeLocal(dev.repo, dev.dataDir, 'design:art_evil', p.id, evil)).toBe(true)
    const back = readLocal(dev.repo, dev.dataDir, 'design:art_evil', p.id) as DesignContent
    expect(back.boards.map((b) => b.id)).toEqual(['ok'])
    expect(existsSync(join(dev.dataDir, 'artifacts', p.id, 'ausbruch.html'))).toBe(false)
    expect(existsSync(join(dev.dataDir, 'ausbruch.html'))).toBe(false)
    expect(readFileSync(join(dev.dataDir, 'artifacts', p.id, 'art_evil', 'v1', 'boards', 'ok.html'), 'utf8')).toBe('<p>gut</p>')
    // doc keys with path characters are not even accepted
    expect(writeLocal(dev.repo, dev.dataDir, 'design:../x' as 'design:x', p.id, design())).toBe(false)
  })

  it('CollabSync: local change → outbox; arrived change → new version; foreign project → rejected', () => {
    const a = makeDevice(root, 'vier-a')
    const b = makeDevice(root, 'vier-b')
    for (const d of [a, b]) mkdirSync(d.dataDir, { recursive: true })
    const pa = a.repo.createProject({ name: 'P', path: join(root, 'p4a') })
    b.repo.db.prepare("INSERT INTO projects (id, name, path, color, instructions, location, created_at, updated_at) VALUES (?, 'P', ?, '', '', 'local', ?, ?)").run(pa.id, join(root, 'p4b'), new Date().toISOString(), new Date().toISOString())
    const other = b.repo.createProject({ name: 'Anderes', path: join(root, 'p4c') })
    writeLocal(a.repo, a.dataDir, 'doc:doc_c1', pa.id, { kind: 'doc', title: 'Spec', text: 'Hallo' })
    const ca = new CollabSync({ repo: a.repo, dataDir: a.dataDir })
    const cb = new CollabSync({ repo: b.repo, dataDir: b.dataDir })
    expect(ca.ingestProject('obj1', pa.id)).toBeGreaterThan(0)
    expect(ca.ingestProject('obj1', pa.id)).toBe(0)
    const out = ca.outbox('obj1')
    expect(out).toHaveLength(1)
    const rec = { t: 'crdt' as const, v: { project_id: pa.id, doc: out[0].doc, u: CollabSync.encode(out[0].update), by: 'alice@example.invalid' } }
    // record from another project of this object: rejected
    expect(cb.receive('obj1', other.id, { id: 'yjs-1', seq: 1 }, rec, true)).toBe(false)
    expect(cb.receive('obj1', pa.id, { id: 'yjs-1', seq: 1 }, rec, true)).toBe(true)
    expect(cb.materialize('obj1', pa.id)).toBe(true)
    expect(readLocal(b.repo, b.dataDir, 'doc:doc_c1', pa.id)).toEqual({ kind: 'doc', title: 'Spec', text: 'Hallo' })
    expect(cb.activity(pa.id)).toEqual([expect.objectContaining({ doc: 'doc:doc_c1', by: 'alice@example.invalid' })])
    // written state counts as taken over: no echo into the outbox
    expect(cb.ingestProject('obj1', pa.id)).toBe(0)
  })

  it('two devices create the same content independently (e.g. after a handoff): nothing duplicated after sync', () => {
    const a = makeDevice(root, 'fuenf-a')
    const b = makeDevice(root, 'fuenf-b')
    const pa = a.repo.createProject({ name: 'P', path: join(root, 'p5a') })
    b.repo.db.prepare("INSERT INTO projects (id, name, path, color, instructions, location, created_at, updated_at) VALUES (?, 'P', ?, '', '', 'local', ?, ?)").run(pa.id, join(root, 'p5b'), new Date().toISOString(), new Date().toISOString())
    for (const d of [a, b]) {
      writeLocal(d.repo, d.dataDir, 'doc:doc_d5', pa.id, { kind: 'doc', title: 'Spec', text: 'Gleicher Text\n' })
      writeLocal(d.repo, d.dataDir, 'design:art_d5', pa.id, design())
    }
    const ca = new CollabSync({ repo: a.repo, dataDir: a.dataDir })
    const cb = new CollabSync({ repo: b.repo, dataDir: b.dataDir })
    ca.ingestProject('obj5', pa.id)
    cb.ingestProject('obj5', pa.id)
    let seq = 0
    const deliver = (from: CollabSync, to: CollabSync) => {
      for (const o of from.outbox('obj5')) to.receive('obj5', pa.id, { id: `yjs-${++seq}`, seq }, { t: 'crdt', v: { project_id: pa.id, doc: o.doc, u: CollabSync.encode(o.update) } }, true)
    }
    deliver(ca, cb)
    deliver(cb, ca)
    ca.materialize('obj5', pa.id)
    cb.materialize('obj5', pa.id)
    for (const d of [a, b]) {
      expect(readLocal(d.repo, d.dataDir, 'doc:doc_d5', pa.id)).toEqual({ kind: 'doc', title: 'Spec', text: 'Gleicher Text\n' })
      expect(readLocal(d.repo, d.dataDir, 'design:art_d5', pa.id)).toEqual(design())
    }
    // afterwards own random identifiers again: further changes from both devices merge normally
    writeLocal(a.repo, a.dataDir, 'doc:doc_d5', pa.id, { kind: 'doc', title: 'Spec', text: 'A: Gleicher Text\n' })
    writeLocal(b.repo, b.dataDir, 'doc:doc_d5', pa.id, { kind: 'doc', title: 'Spec', text: 'Gleicher Text\nB\n' })
    ca.ingestProject('obj5', pa.id)
    cb.ingestProject('obj5', pa.id)
    const fromA = ca.outbox('obj5')
    const fromB = cb.outbox('obj5')
    for (const o of fromB) ca.receive('obj5', pa.id, { id: `yjs-${++seq}`, seq }, { t: 'crdt', v: { project_id: pa.id, doc: o.doc, u: CollabSync.encode(o.update) } }, true)
    for (const o of fromA) cb.receive('obj5', pa.id, { id: `yjs-${++seq}`, seq }, { t: 'crdt', v: { project_id: pa.id, doc: o.doc, u: CollabSync.encode(o.update) } }, true)
    ca.materialize('obj5', pa.id)
    cb.materialize('obj5', pa.id)
    expect(readLocal(a.repo, a.dataDir, 'doc:doc_d5', pa.id)).toMatchObject({ text: 'A: Gleicher Text\nB\n' })
    expect(readLocal(b.repo, b.dataDir, 'doc:doc_d5', pa.id)).toMatchObject({ text: 'A: Gleicher Text\nB\n' })
  })
})
