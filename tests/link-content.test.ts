// Read links with docs and designs, pure parts: snapshot (doc, design, whole project), embedding images with
// limits, size limit, shape check on opening, import (foreign). End to end with server and Chromium:
// tests/link-docs-e2e.test.ts.
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { newKey, b64, openLink, sealLink, type LinkSnapshot } from '@protocol'
import { designFilesFor, writeDesignFiles } from '../src/main/hub/design'
import { newFileBudget } from '../src/main/sync/link-files'
import {
  designsFor, imagePlaceholder, LINK_IMAGE_MAX_BYTES, LINK_IMAGES_TOTAL_BYTES, LINK_SNAPSHOT_MAX_BYTES, inlineBoardImages, linkTargetOptions, newImageBudget
} from '../src/main/sync/link-content'
import { LINK_AUTHOR, importSnapshot } from '../src/main/sync/link-import'
import { buildSnapshot, toTarget } from '../src/main/sync/links'
import { importedParts, linkScopeText, linkTargetOf, linkTargetSelectOptions } from '../src/renderer/src/components/share/shareModel'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const NOW = '2026-01-01T00:00:00.000Z'

function addDoc(d: Device, projectId: string, title: string, content: string): string {
  const id = 'doc_' + Math.random().toString(36).slice(2, 10)
  d.repo.db.prepare('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)').run(id, projectId, title, content, NOW, NOW)
  return id
}

function addDesign(d: Device, projectId: string, title: string, boards: { name: string; html: string }[], files: Record<string, Buffer> = {}): { id: string; dir: string } {
  const { manifest, html } = designFilesFor(title, boards.map((b) => ({ ...b, width: 800, height: 600 })))
  const id = 'art_' + Math.random().toString(36).slice(2, 10)
  const rel = join(projectId, id, 'v1')
  const dir = join(d.dataDir, 'artifacts', rel)
  writeDesignFiles(dir, manifest, html)
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, 'boards', name), data)
  d.repo.addArtifact({ id, projectId, threadId: null, title, kind: 'html', path: join(rel, 'index.html') })
  return { id, dir }
}

const png = (n: number): Buffer => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(Math.max(0, n - 8), 1)])

describe('Snapshot with docs and designs', () => {
  it('one doc: only this one, paths shortened, scope doc', () => {
    const a = makeDevice(tempRoot(), 'a')
    const p = a.repo.createProject({ name: 'P', path: '/Users/test/p' })
    const t = a.repo.createThread({ projectId: p.id, title: 'T', harness: 'claude-code' })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Thread-Text' })
    const doc = addDoc(a, p.id, 'Plan', '# Plan\nSiehe /Users/test/geheim/x.md')
    addDoc(a, p.id, 'Anderes', 'nicht dabei')
    const snap = buildSnapshot(a.repo, p.id, NOW, { kind: 'doc', id: doc }, a.dataDir)
    expect(snap).toEqual({ v: 1, title: 'Plan', createdAt: NOW, threads: [], scope: 'doc', docs: [{ id: doc, title: 'Plan', markdown: '# Plan\nSiehe x.md', updatedAt: NOW }] })
    expect(() => buildSnapshot(a.repo, p.id, NOW, { kind: 'doc', id: 'doc_fremd' }, a.dataDir)).toThrow('Doc nicht gefunden')
    // Doc of another project
    const q = a.repo.createProject({ name: 'Q', path: '/Users/test/q' })
    expect(() => buildSnapshot(a.repo, q.id, NOW, { kind: 'doc', id: doc }, a.dataDir)).toThrow('Doc nicht gefunden')
  })

  it('one design as in the app: boards unchanged also without scripts, plus notes, size behavior and prototype', () => {
    const a = makeDevice(tempRoot(), 'a')
    const p = a.repo.createProject({ name: 'P', path: '/Users/test/p' })
    const html = '<link rel="stylesheet" href="https://fonts.example.invalid/a.css"><img src="logo.png"><h1>Start</h1>'
    const { id, dir } = addDesign(a, p.id, 'App', [{ name: 'Start', html }], { 'logo.png': png(100) })
    const file = join(dir, 'design.json')
    const m = JSON.parse(readFileSync(file, 'utf8'))
    Object.assign(m.boards[0], { fill: true, interactive: true })
    m.notes = [{ id: 'n1', group: null, kind: 'note', text: 'Hinweis', x: 0, y: -200, width: 240 }]
    writeFileSync(file, JSON.stringify(m))
    const [d] = designsFor(a.repo, a.dataDir, p.id, id, newImageBudget(true, true), true, newFileBudget())
    expect(d.scripts).toBe(true)
    expect(d.boards[0].html).toContain('fonts.example.invalid/a.css')
    expect(d.boards[0].html).toContain('src="logo.png"')
    expect(d.boards[0]).toMatchObject({ fill: true, interactive: true, path: 'boards/start.html' })
    expect(d.files!['boards/logo.png'].t).toBe('image/png')
    expect(d.notes).toMatchObject([{ id: 'n1', text: 'Hinweis' }])
    // Option off: no scripts, but the same canvas
    const [off] = designsFor(a.repo, a.dataDir, p.id, id, newImageBudget())
    expect(off.scripts).toBeUndefined()
    expect(off.boards[0].fill).toBe(true)
    expect(off.notes).toHaveLength(1)
  })

  it('one design: manifest excerpt and board HTML, own images embedded, foreign addresses stay', () => {
    const a = makeDevice(tempRoot(), 'a')
    const p = a.repo.createProject({ name: 'P', path: '/Users/test/p' })
    const html = '<h1>Start</h1><img src="logo.png"><img src=\'fehlt.png\'><img src="https://example.invalid/x.png"><div style="background:url(bg.png)"></div><script src="app.js"></script>'
    const { id } = addDesign(a, p.id, 'App', [{ name: 'Start', html }, { name: 'Login', html: '<p>Login</p>' }], { 'logo.png': png(100), 'bg.png': png(50) })
    const snap = buildSnapshot(a.repo, p.id, NOW, { kind: 'design', id }, a.dataDir)
    expect(snap.scope).toBe('design')
    expect(snap.title).toBe('App')
    const d = snap.designs![0]
    expect(d.boards.map((b) => [b.id, b.name, b.width, b.height])).toEqual([['start', 'Start', 800, 600], ['login', 'Login', 800, 600]])
    const out = d.boards[0].html
    expect(out).toContain('src="data:image/png;base64,')
    expect(out).toContain(`src='${imagePlaceholder()}'`)
    expect(out).toContain('src="https://example.invalid/x.png"')
    expect(out).toMatch(/url\("data:image\/png;base64,/)
    expect(out).toContain('src="app.js"')
    expect(d.imagesOmitted).toBe(1)
    expect(() => buildSnapshot(a.repo, p.id, NOW, { kind: 'design', id: 'art_fremd' }, a.dataDir)).toThrow('Design nicht gefunden')
  })

  it('whole project: threads, docs and designs; without docs/designs unchanged as before', () => {
    const a = makeDevice(tempRoot(), 'a')
    const p = a.repo.createProject({ name: 'P', path: '/Users/test/p' })
    a.repo.createThread({ projectId: p.id, title: 'T', harness: 'claude-code' })
    expect(Object.keys(buildSnapshot(a.repo, p.id, NOW, null, a.dataDir)).sort()).toEqual(['createdAt', 'threads', 'title', 'v'])
    addDoc(a, p.id, 'D', 'x')
    addDesign(a, p.id, 'G', [{ name: 'B', html: '<p>b</p>' }])
    const snap = buildSnapshot(a.repo, p.id, NOW, null, a.dataDir)
    expect(snap.scope).toBeUndefined()
    expect(snap.docs).toHaveLength(1)
    expect(snap.designs).toHaveLength(1)
    // without data folder (older call): no designs
    expect(buildSnapshot(a.repo, p.id, NOW).designs).toBeUndefined()
    expect(linkTargetOptions(a.repo, a.dataDir, p.id).map((o) => o.kind)).toEqual(['thread', 'doc', 'design'])
  })

  it('target: text = thread (older call), unknown kind is rejected', () => {
    expect(toTarget('thr_1')).toEqual({ kind: 'thread', id: 'thr_1' })
    expect(toTarget(null)).toBeNull()
    expect(() => toTarget({ kind: 'datei' as 'doc', id: 'x' })).toThrow('Ungültiges Ziel')
  })
})

describe('Embedding images: limits', () => {
  it('single image over the limit → placeholder; total budget is respected', () => {
    const root = tempRoot()
    const boards = join(root, 'boards')
    mkdirSync(boards, { recursive: true })
    writeFileSync(join(boards, 'gross.png'), png(LINK_IMAGE_MAX_BYTES + 1))
    writeFileSync(join(boards, 'ok.png'), png(LINK_IMAGE_MAX_BYTES))
    const budget = newImageBudget()
    const r = inlineBoardImages('<img src="gross.png"><img src="ok.png">', boards, root, budget)
    expect(r.omitted).toBe(1)
    expect(r.html).toContain(`src="${imagePlaceholder()}"`)
    expect(r.html).toContain('src="data:image/png;base64,')
    expect(budget.left).toBe(LINK_IMAGES_TOTAL_BYTES - LINK_IMAGE_MAX_BYTES)
    // Budget used up: further images only as placeholders
    const many = Array.from({ length: 6 }, (_, i) => `<img src="b${i}.png">`).join('')
    for (let i = 0; i < 6; i++) writeFileSync(join(boards, `b${i}.png`), png(LINK_IMAGE_MAX_BYTES))
    const r2 = inlineBoardImages(many, boards, root, budget)
    expect(r2.omitted).toBe(3)
    expect(budget.left).toBeGreaterThanOrEqual(0)
    // images=false: all placeholders
    expect(inlineBoardImages('<img src="ok.png">', boards, root, newImageBudget(false)).omitted).toBe(1)
  })

  it('nothing outside the version folder, no links, no absolute paths', () => {
    const root = tempRoot()
    const ver = join(root, 'v1')
    const boards = join(ver, 'boards')
    mkdirSync(boards, { recursive: true })
    writeFileSync(join(root, 'geheim.png'), png(20))
    symlinkSync(join(root, 'geheim.png'), join(boards, 'link.png'))
    mkdirSync(join(ver, 'assets'))
    writeFileSync(join(ver, 'assets', 'erlaubt.png'), png(20))
    const r = inlineBoardImages(
      `<img src="../../geheim.png"><img src="link.png"><img src="${join(root, 'geheim.png')}"><img src="../assets/erlaubt.png">`,
      boards,
      ver,
      newImageBudget()
    )
    expect(r.omitted).toBe(3)
    expect(r.html.match(/data:image\/png;base64/g)).toHaveLength(1)
    expect(r.html).not.toContain(root)
  })

  it('too large: first without images, then a clear error', () => {
    const a = makeDevice(tempRoot(), 'a')
    const p = a.repo.createProject({ name: 'P', path: '/Users/test/p' })
    // Images make the snapshot too large, without images it fits
    const filler = 'x'.repeat(LINK_SNAPSHOT_MAX_BYTES - 1_000_000)
    const imgs = Array.from({ length: 4 }, (_, i) => `<img src="i${i}.png">`).join('')
    const files = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`i${i}.png`, png(LINK_IMAGE_MAX_BYTES)]))
    const { id } = addDesign(a, p.id, 'Gross', [{ name: 'B', html: `<p>${filler}</p>${imgs}` }], files)
    const snap = buildSnapshot(a.repo, p.id, NOW, { kind: 'design', id }, a.dataDir)
    expect(snap.designs![0].imagesOmitted).toBe(4)
    expect(snap.designs![0].boards[0].html).not.toContain('base64')
    // whole project: two such designs do not fit even without images
    addDesign(a, p.id, 'Gross 2', [{ name: 'B', html: `<p>${filler}</p>` }])
    expect(() => buildSnapshot(a.repo, p.id, NOW, null, a.dataDir)).toThrow(/zu groß .*höchstens 3 MB.*nur einen Thread, ein Doc oder ein Design/)
  })
})

describe('Shape check on opening', () => {
  const base: LinkSnapshot = { v: 1, title: 'T', createdAt: NOW, threads: [] }
  const roundTrip = async (snap: unknown) => {
    const key = b64(await newKey())
    return openLink(key, 'lnk_aaaaaaaaaaaaaaaa', await sealLink(key, 'lnk_aaaaaaaaaaaaaaaa', snap as LinkSnapshot))
  }
  it('valid docs and designs get through, broken shapes do not', async () => {
    const ok = { ...base, scope: 'design', docs: [{ id: 'd', title: 'D', markdown: 'm', updatedAt: NOW }], designs: [{ id: 'g', title: 'G', boards: [{ id: 'b', name: 'B', group: null, width: 1, height: 1, html: '<p>' }] }] }
    expect(await roundTrip(ok)).toEqual(ok)
    for (const bad of [
      { ...base, scope: 'datei' },
      { ...base, docs: [{ id: 'd', title: 'D', markdown: 5, updatedAt: NOW }] },
      { ...base, designs: [{ id: 'g', title: 'G', boards: [{ id: 'b', name: 'B', group: null, width: '1', height: 1, html: '' }] }] },
      { ...base, designs: [{ id: 'g', title: 'G', boards: [], mode: 'film' }] },
      { ...base, designs: [{ id: 'g', title: 'G', boards: 'x' }] }
    ])
      await expect(roundTrip(bad)).rejects.toThrow('Unbekanntes Format')
  })
})

describe('Import from link: docs and designs, marked as foreign', () => {
  it('creates docs (version from "link") and designs (source link); broken designs are skipped', () => {
    const b = makeDevice(tempRoot(), 'b')
    const snap: LinkSnapshot = {
      v: 1, title: 'Übernahme', createdAt: NOW, threads: [],
      docs: [{ id: 'd1', title: 'Doc', markdown: '# Hallo', updatedAt: NOW }],
      designs: [
        { id: 'g1', title: 'Design', boards: [{ id: 'start', name: 'Start', group: null, width: 800, height: 600, html: '<h1>Start</h1>' }] },
        { id: 'g2', title: 'Kaputt', boards: [{ id: '../../böse', name: 'X', group: null, width: 800, height: 600, html: '<p>' }] },
        { id: 'g3', title: 'Whiteboard', mode: 'whiteboard', boards: [], notes: [{ id: 'n1', kind: 'note', x: 0, y: 0, w: 200, h: 120, text: 'Idee' }], whiteboard: '<svg></svg>' }
      ]
    }
    const r = importSnapshot(b.repo, b.dataDir, snap, 'https://example.invalid/l/lnk_x')
    expect(r).toMatchObject({ docs: 1, designs: 2, threads: 0 })
    const v = b.repo.db.prepare('SELECT v.author, d.content FROM hub_doc_versions v JOIN hub_docs d ON d.id = v.doc_id WHERE d.project_id = ?').get(r.projectId) as { author: string; content: string }
    expect(v).toEqual({ author: LINK_AUTHOR, content: '# Hallo' })
    const arts = b.repo.listArtifacts(r.projectId)
    expect(arts.map((x) => x.title).sort()).toEqual(['Design', 'Whiteboard'])
    for (const art of arts) {
      expect(b.repo.db.prepare('SELECT source, origin_url FROM hub_artifact_meta WHERE artifact_id = ?').get(art.id)).toEqual({ source: 'link', origin_url: 'https://example.invalid/l/lnk_x' })
      expect(art.path.startsWith(r.projectId)).toBe(true)
    }
  })
})

describe('Share dialog: selection and texts', () => {
  it('selection → target, display of the target, message after importing', () => {
    const opts = linkTargetSelectOptions([{ kind: 'doc', id: 'doc_1', title: 'Plan' }, { kind: 'design', id: 'art_1', title: 'App' }])
    expect(opts.map((o) => o.label)).toEqual(['Ganzes Projekt', 'Doc · Plan', 'Design · App'])
    expect(linkTargetOf('project')).toBeNull()
    expect(linkTargetOf('design:art_1')).toEqual({ kind: 'design', id: 'art_1' })
    expect(linkScopeText({ threadId: null, target: { kind: 'doc', id: 'd', title: 'Plan' } })).toBe('Nur Doc „Plan“')
    expect(linkScopeText({ threadId: null, target: { kind: 'design', id: 'g', title: null } })).toBe('Nur ein Design (inzwischen gelöscht)')
    expect(importedParts({ threads: 1, docs: 0, designs: 0 })).toBe(' – mit einem Thread')
    expect(importedParts({ threads: 2, docs: 1, designs: 3 })).toBe(' – mit 2 Threads, einem Doc und 3 Designs')
    expect(importedParts({ threads: 0 })).toBe('')
  })
})
