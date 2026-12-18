// Gleichzeitiges Bearbeiten (Yjs): Abbildung Doc/Design ↔ Yjs-Dokument, Zusammenführen paralleler Änderungen,
// Dreiwege-Zusammenführung beim Speichern, Schutz beim Schreiben eingetroffener Stände (Projektgrenze, Dateinamen).
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyOrder, ingest, mergeDesign, mergeText, render, textDiff, type DesignContent, type DocContent } from '../src/main/sync/collab-model'
import { readLocal, writeLocal } from '../src/main/sync/collab-local'
import { CollabSync } from '../src/main/sync/collab'
import { makeDevice, tempRoot } from './handoff-fixture'

/** Zwei Geräte gleichen sich gegenseitig ab (Yjs-Updates in beide Richtungen) */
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

describe('Yjs-Abbildung', () => {
  it('textDiff teilt keine Ersatzpaare und findet die kleinste Änderung', () => {
    expect(textDiff('abc', 'abc')).toBeNull()
    expect(textDiff('abXc', 'abYc')).toEqual({ at: 2, remove: 1, insert: 'Y' })
    // 😀 und 😃 teilen das hohe Ersatzzeichen: die Änderung beginnt davor
    const d = textDiff('a😀b', 'a😃b')!
    expect(d.at).toBe(1)
    expect(d.insert).toBe('😃')
  })

  it('Doc: Hin und zurück, keine Schein-Änderung bei gleichem Inhalt', () => {
    const d = new Y.Doc()
    const c: DocContent = { kind: 'doc', title: 'Konzept', text: '# Titel\nText' }
    ingest(d, c, 'local')
    expect(render(d)).toEqual(c)
    let updates = 0
    d.on('update', () => updates++)
    ingest(d, c, 'local')
    expect(updates).toBe(0)
  })

  it('Doc: parallele Änderungen an verschiedenen Stellen bleiben beide erhalten', () => {
    const a = new Y.Doc()
    ingest(a, { kind: 'doc', title: 'K', text: 'Zeile A\nZeile B\nZeile C\n' }, 'local')
    const b = fork(a)
    ingest(a, { kind: 'doc', title: 'K', text: 'Zeile A von Alice\nZeile B\nZeile C\n' }, 'local')
    ingest(b, { kind: 'doc', title: 'K', text: 'Zeile A\nZeile B\nZeile C von Bob\n' }, 'local')
    exchange(a, b)
    expect((render(a) as DocContent).text).toBe('Zeile A von Alice\nZeile B\nZeile C von Bob\n')
    expect(render(b)).toEqual(render(a))
  })

  it('Design: Board-HTML, Eigenschaften, Elemente und Reihenfolge parallel geändert – nichts geht verloren', () => {
    const a = new Y.Doc()
    ingest(a, design(), 'local')
    expect(render(a)).toEqual(design())
    const b = fork(a)
    // Alice: Anfang des Start-Boards, Notiz verschoben, Reihenfolge der Boards getauscht
    const ca = design()
    ca.html.start = '<h1>Start (Alice)</h1>\n<p>Text</p>\n'
    ca.notes = [{ ...ca.notes[0], x: 400 }]
    ca.boards = [ca.boards[1], ca.boards[0]]
    ingest(a, ca, 'local')
    // Bob: Ende des Start-Boards, Login umbenannt, neue Notiz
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

  it('applyOrder: Verschieben, Einfügen, Löschen mit wenigen Schritten; zwei Geräte verschieben verschiedene Elemente', () => {
    const d = new Y.Doc()
    const arr = d.getArray<string>('o')
    applyOrder(arr, ['a', 'b', 'c', 'd'])
    expect(arr.toArray()).toEqual(['a', 'b', 'c', 'd'])
    applyOrder(arr, ['d', 'a', 'c', 'x'])
    expect(arr.toArray()).toEqual(['d', 'a', 'c', 'x'])
    const e = fork(d)
    applyOrder(d.getArray<string>('o'), ['a', 'd', 'c', 'x']) // d nach hinten
    applyOrder(e.getArray<string>('o'), ['d', 'a', 'x', 'c']) // x nach vorne
    exchange(d, e)
    expect(d.getArray('o').toArray()).toEqual(e.getArray('o').toArray())
    expect([...d.getArray<string>('o').toArray()].sort()).toEqual(['a', 'c', 'd', 'x'])
  })

  it('mergeText: Speichern auf einem veralteten Stand führt beide Änderungen zusammen', () => {
    expect(mergeText('eins\nzwei\ndrei\n', 'EINS\nzwei\ndrei\n', 'eins\nzwei\nDREI\n')).toBe('EINS\nzwei\nDREI\n')
    expect(mergeText('a', 'a', 'b')).toBe('b')
    expect(mergeText('a', 'b', 'a')).toBe('b')
  })
})

describe('Design auf überholtem Stand speichern (mergeDesign)', () => {
  const note = (id: string, text: string, x = 0, y = 0) => ({ id, kind: 'note', text, x, y, width: 200, group: null })

  it('verschiedene Elemente: beide Änderungen bleiben, ohne Konflikt', () => {
    const base = design()
    const mine = design({ notes: [note('n1', 'Idee', 50, 60)] })
    const theirs = design({ notes: [note('n1', 'Idee'), note('n2', 'Von Bea')] })
    const r = mergeDesign(base, mine, theirs)
    expect(r.merged.notes).toEqual([note('n1', 'Idee', 50, 60), note('n2', 'Von Bea')])
    expect(r.conflicts).toEqual([])
  })

  it('dasselbe Element: die eigene Fassung gilt als Ganzes, der Konflikt wird gemeldet', () => {
    const base = design()
    const mine = design({ notes: [note('n1', 'Idee', 300, 0)] })
    const theirs = design({ notes: [note('n1', 'Idee von Bea', 0, 400)] })
    const r = mergeDesign(base, mine, theirs)
    expect(r.merged.notes).toEqual([note('n1', 'Idee', 300, 0)])
    expect(r.conflicts).toEqual([{ kind: 'note', id: 'n1', kept: 'mine' }])
    // Gleiche Änderung auf beiden Seiten ist kein Konflikt
    expect(mergeDesign(base, mine, mine).conflicts).toEqual([])
  })

  it('Ändern gewinnt gegen Löschen, egal auf welcher Seite (wie im Abgleich)', () => {
    const base = design()
    const moved = design({ notes: [note('n1', 'Idee', 9, 9)] })
    const gone = design({ notes: [] })
    const a = mergeDesign(base, gone, moved)
    expect(a.merged.notes).toEqual([note('n1', 'Idee', 9, 9)])
    expect(a.conflicts).toEqual([{ kind: 'note', id: 'n1', kept: 'theirs' }])
    const b = mergeDesign(base, moved, gone)
    expect(b.merged.notes).toEqual([note('n1', 'Idee', 9, 9)])
    expect(b.conflicts).toEqual([{ kind: 'note', id: 'n1', kept: 'mine' }])
    // Ungeändert gelöscht: bleibt gelöscht
    expect(mergeDesign(base, base, gone).merged.notes).toEqual([])
  })

  it('Board-HTML beider Seiten zeichengenau, Board-Eigenschaften je Board, Reihenfolge je Element', () => {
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
    // Beide fügen hinter „login“ ein: die Reihenfolge der beiden ist beliebig, aber „start“ steht hinter „login“
    const ids = r.merged.boards.map((b) => b.id)
    expect([...ids].sort()).toEqual(['hilfe', 'login', 'start'])
    expect(ids[0]).toBe('login')
    expect(r.merged.boards.find((b) => b.id === 'start')?.name).toBe('Startseite')
    expect(r.merged.html.hilfe).toBe('<p>Hilfe</p>')
    expect(r.conflicts).toEqual([])
  })

  it('Titel auf beiden Seiten geändert: eigene Fassung, gemeldet', () => {
    const r = mergeDesign(design(), design({ title: 'Mein Titel' }), design({ title: 'Ihr Titel' }))
    expect(r.merged.title).toBe('Mein Titel')
    expect(r.conflicts).toEqual([{ kind: 'title', id: '', kept: 'mine' }])
  })
})

describe('Eingetroffene Stände lokal schreiben', () => {
  const root = tempRoot()

  it('legt Doc und Design als neue Version an und liest sie gleich zurück', () => {
    const dev = makeDevice(root, 'eins')
    const p = dev.repo.createProject({ name: 'P', path: join(root, 'p') })
    expect(writeLocal(dev.repo, dev.dataDir, 'doc:doc_x1', p.id, { kind: 'doc', title: 'Spec', text: 'Hallo' })).toBe(true)
    expect(readLocal(dev.repo, dev.dataDir, 'doc:doc_x1', p.id)).toEqual({ kind: 'doc', title: 'Spec', text: 'Hallo' })
    expect(writeLocal(dev.repo, dev.dataDir, 'design:art_x1', p.id, design())).toBe(true)
    expect(readLocal(dev.repo, dev.dataDir, 'design:art_x1', p.id)).toEqual(design())
    expect(writeLocal(dev.repo, dev.dataDir, 'design:art_x1', p.id, design({ title: 'App 2' }))).toBe(true)
    expect(dev.repo.getArtifact('art_x1')).toMatchObject({ version: 2, title: 'App 2', projectId: p.id })
  })

  it('schreibt nie über die Projektgrenze: dieselbe ID in einem anderen Projekt bleibt unberührt', () => {
    const dev = makeDevice(root, 'zwei')
    const mine = dev.repo.createProject({ name: 'Privat', path: join(root, 'privat') })
    const shared = dev.repo.createProject({ name: 'Geteilt', path: join(root, 'geteilt') })
    writeLocal(dev.repo, dev.dataDir, 'doc:doc_geheim', mine.id, { kind: 'doc', title: 'Privat', text: 'Nur meins' })
    writeLocal(dev.repo, dev.dataDir, 'design:art_geheim', mine.id, design({ title: 'Privat' }))
    // Ein Mitglied des geteilten Projekts schickt Änderungen unter den IDs der privaten Inhalte
    expect(writeLocal(dev.repo, dev.dataDir, 'doc:doc_geheim', shared.id, { kind: 'doc', title: 'X', text: 'überschrieben' })).toBe(false)
    expect(writeLocal(dev.repo, dev.dataDir, 'design:art_geheim', shared.id, design({ title: 'X' }))).toBe(false)
    expect(readLocal(dev.repo, dev.dataDir, 'doc:doc_geheim', mine.id)).toMatchObject({ text: 'Nur meins' })
    expect(readLocal(dev.repo, dev.dataDir, 'design:art_geheim', mine.id)).toMatchObject({ title: 'Privat' })
    // … und lesen lässt sich der private Inhalt über das geteilte Projekt auch nicht
    expect(readLocal(dev.repo, dev.dataDir, 'doc:doc_geheim', shared.id)).toBeNull()
  })

  it('Board-IDs werden zu Dateinamen: ungültige (Pfade) fallen weg, nichts landet außerhalb des Versionsordners', () => {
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
    // Doc-Schlüssel mit Pfadzeichen werden gar nicht erst angenommen
    expect(writeLocal(dev.repo, dev.dataDir, 'design:../x' as 'design:x', p.id, design())).toBe(false)
  })

  it('CollabSync: lokale Änderung → Ausgang; eingetroffene Änderung → neue Version; fremdes Projekt → abgelehnt', () => {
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
    // Datensatz aus einem anderen Projekt dieses Objekts: abgelehnt
    expect(cb.receive('obj1', other.id, { id: 'yjs-1', seq: 1 }, rec, true)).toBe(false)
    expect(cb.receive('obj1', pa.id, { id: 'yjs-1', seq: 1 }, rec, true)).toBe(true)
    expect(cb.materialize('obj1', pa.id)).toBe(true)
    expect(readLocal(b.repo, b.dataDir, 'doc:doc_c1', pa.id)).toEqual({ kind: 'doc', title: 'Spec', text: 'Hallo' })
    expect(cb.activity(pa.id)).toEqual([expect.objectContaining({ doc: 'doc:doc_c1', by: 'alice@example.invalid' })])
    // Geschriebener Stand gilt als übernommen: kein Echo in den Ausgang
    expect(cb.ingestProject('obj1', pa.id)).toBe(0)
  })

  it('Zwei Geräte legen denselben Inhalt unabhängig an (z. B. nach einer Übergabe): nach dem Abgleich nichts doppelt', () => {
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
    // Danach wieder eigene, zufällige Kennungen: weitere Änderungen beider Geräte führen sich normal zusammen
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
