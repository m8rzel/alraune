// Files of designs in sync: path rules against malicious references, capture in the version folder, storage at the
// receiver (writeLocal), placeholders, duplicates only once, Yjs mapping. Without server; end-to-end: design-assets-e2e.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { cleanAssetPath, cleanAssetRefs, DESIGN_ASSETS_MAX_FILES, type DesignAssetRef } from '@shared/design-assets'
import { readLocal, writeLocal } from '../src/main/sync/collab-local'
import { ingest, render, type DesignContent } from '../src/main/sync/collab-model'
import { assetPlaceholder, carryAssets, DesignAssetSync, expectedAsset, safeAssetTarget, scanAssets } from '../src/main/sync/design-assets'
import type { FileSync } from '../src/main/sync/files'
import { makeDevice, tempRoot } from './handoff-fixture'

const root = tempRoot()
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
const ref = (over: Partial<DesignAssetRef> = {}): DesignAssetRef => ({ b: 'B'.repeat(22), k: 'K'.repeat(43), s: 10, h: 'a'.repeat(64), p: 4 * 1024 * 1024, ...over })
const design = (over: Partial<DesignContent> = {}): DesignContent => ({
  kind: 'design',
  title: 'App',
  mode: null,
  boards: [{ id: 'start', name: 'Start', group: null, width: 1440, height: 1024 }],
  notes: [],
  html: { start: '<!DOCTYPE html><html><body><img src="hero.png"></body></html>' },
  ...over
})

const BAD_PATHS = [
  '../evil.png',
  '../../evil.png',
  'boards/../../evil.png',
  'a/./b.png',
  '/etc/evil.png',
  '/Users/test/evil.png',
  'a\\..\\evil.png',
  'C:evil.png',
  '.hidden.png',
  'boards/.git/x.png',
  'a//b.png',
  'x.png/',
  'evil.png\u0000.txt',
  'zeile\nneu.png',
  'boards/start.html',
  'index.html',
  'design.json',
  'Design.JSON',
  'programm.exe',
  'skript.sh',
  'ohne-endung',
  'leer .png ',
  'punkt.png.',
  'a/b/c/d/e/f/g.png',
  'Ü'.normalize('NFD') + 'ber.png',
  'x'.repeat(250) + '.png',
  '..',
  '.',
  ''
]

describe('Paths of design files', () => {
  it('allows usual relative paths with an allowed extension', () => {
    for (const p of ['hero.png', 'boards/hero.png', 'assets/img/logo.svg', 'fonts/Inter Var.woff2', 'Bilder/Über uns (2).jpg', 'styles/main.css', 'a..b.png'])
      expect(cleanAssetPath(p), p).toBe(p)
  })

  it('rejects malicious and disallowed paths', () => {
    for (const p of BAD_PATHS) expect(cleanAssetPath(p), JSON.stringify(p)).toBeNull()
    expect(cleanAssetPath(42)).toBeNull()
    expect(cleanAssetPath(null)).toBeNull()
  })

  it('foreign references: invalid ones are dropped, case duplicates too, limits in fixed order', () => {
    const raw: Record<string, unknown> = { 'hero.png': ref(), 'HERO.png': ref(), '../x.png': ref(), 'ok.svg': ref({ k: 'kurz' }), 'gut.svg': ref({ s: -1 }), 'b.png': { ...ref(), extra: 1 } }
    for (const p of BAD_PATHS) raw[p] = ref()
    expect(Object.keys(cleanAssetRefs(raw))).toEqual(['HERO.png', 'b.png'])
    expect(cleanAssetRefs(raw)['b.png']).toEqual(ref())
    const many: Record<string, DesignAssetRef> = {}
    for (let i = 0; i < DESIGN_ASSETS_MAX_FILES + 5; i++) many[`f${String(i).padStart(4, '0')}.png`] = ref()
    expect(Object.keys(cleanAssetRefs(many))).toHaveLength(DESIGN_ASSETS_MAX_FILES)
    expect(cleanAssetRefs([ref()])).toEqual({})
  })

  it('target in the folder: no way out via a link', () => {
    const dir = join(root, 'ziel')
    const outside = join(root, 'draussen')
    mkdirSync(dir, { recursive: true })
    mkdirSync(outside, { recursive: true })
    symlinkSync(outside, join(dir, 'link'))
    expect(safeAssetTarget(dir, 'bilder/a.png')).toBe(join(dir, 'bilder', 'a.png'))
    expect(safeAssetTarget(dir, 'link/a.png')).toBeNull()
    expect(safeAssetTarget(dir, '../draussen/a.png')).toBeNull()
  })
})

describe('Capturing in the version folder', () => {
  it('only files of the design: no boards, nothing hidden, no links; too large ones stay here', () => {
    const dir = join(root, 'scan', 'v1')
    mkdirSync(join(dir, 'boards', 'img'), { recursive: true })
    mkdirSync(join(dir, 'assets'), { recursive: true })
    writeFileSync(join(dir, 'design.json'), '{}')
    writeFileSync(join(dir, 'index.html'), '<html></html>')
    writeFileSync(join(dir, 'boards', 'start.html'), '<html></html>')
    writeFileSync(join(dir, 'boards', 'hero.png'), 'png')
    writeFileSync(join(dir, 'boards', 'img', 'icon.svg'), '<svg/>')
    writeFileSync(join(dir, 'assets', 'logo.webp'), 'webp')
    writeFileSync(join(dir, '.DS_Store'), 'x')
    writeFileSync(join(dir, 'notiz.exe'), 'x')
    writeFileSync(join(root, 'geheim.png'), 'geheim')
    symlinkSync(join(root, 'geheim.png'), join(dir, 'boards', 'link.png'))
    symlinkSync(root, join(dir, 'boards', 'ordnerlink'))
    writeFileSync(join(dir, 'gross.png'), '')
    truncateSync(join(dir, 'gross.png'), 31 * 1024 * 1024)
    const s = scanAssets(dir)
    expect(s.assets.map((a) => a.path)).toEqual(['assets/logo.webp', 'boards/hero.png', 'boards/img/icon.svg'])
    expect(s.skipped.map((a) => a.path)).toEqual(['gross.png'])
  })

  it('local editing takes the files into the new version (without links)', () => {
    const from = join(root, 'scan', 'v1')
    const to = join(root, 'scan', 'v2')
    mkdirSync(join(to, 'boards'), { recursive: true })
    writeFileSync(join(to, 'boards', 'start.html'), 'neu')
    carryAssets(from, to)
    expect(readFileSync(join(to, 'boards', 'hero.png'), 'utf8')).toBe('png')
    expect(existsSync(join(to, 'boards', 'img', 'icon.svg'))).toBe(true)
    expect(existsSync(join(to, 'boards', 'link.png'))).toBe(false)
    expect(readFileSync(join(to, 'boards', 'start.html'), 'utf8')).toBe('neu')
  })
})

describe('Yjs mapping', () => {
  it('references go there and back; malicious keys in the Yjs document are dropped when reading', () => {
    const d = new Y.Doc()
    ingest(d, design({ assets: { 'boards/hero.png': ref() } }), null)
    expect(render(d)).toEqual(design({ assets: { 'boards/hero.png': ref() } }))
    // a foreign device writes directly into the Yjs mapping, bypassing sync
    const m = d.getMap<string>('assets')
    for (const p of ['../../evil.png', '/tmp/evil.png', 'boards/start.html']) m.set(p, JSON.stringify(ref()))
    m.set('kaputt.png', '{nicht json')
    expect(Object.keys((render(d) as DesignContent).assets ?? {})).toEqual(['boards/hero.png'])
    // without files: no assets field (fingerprint of existing designs stays the same)
    const e = new Y.Doc()
    ingest(e, design(), null)
    expect(render(e)).toEqual(design())
  })
})

describe('Receiver: writeLocal with references', () => {
  it('malicious paths land nowhere, valid ones are expected (placeholder) and queued for fetching', () => {
    const dev = makeDevice(root, 'empf')
    const p = dev.repo.createProject({ name: 'P', path: join(root, 'p-empf') })
    const evil: Record<string, DesignAssetRef> = {}
    BAD_PATHS.forEach((path, i) => (evil[path] = ref({ b: `E${String(i).padStart(21, '0')}`, h: sha(`böse ${i}`) })))
    const good = ref({ b: 'G'.repeat(22), h: sha('hero'), s: 4 })
    expect(writeLocal(dev.repo, dev.dataDir, 'design:art_emp', p.id, design({ assets: { ...evil, 'boards/hero.png': good } }))).toBe(true)
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)).map((f) => `${e.name}/${f}`) : [e.name]))
    // nothing outside the version folder, board unchanged, only the valid reference is queued
    expect(existsSync(join(dev.dataDir, 'artifacts', p.id, 'evil.png'))).toBe(false)
    expect(existsSync(join(dev.dataDir, 'evil.png'))).toBe(false)
    expect(files(join(dev.dataDir, 'artifacts')).filter((f) => /evil/.test(f))).toEqual([])
    expect(readFileSync(join(dev.dataDir, 'artifacts', p.id, 'art_emp', 'v1', 'boards', 'start.html'), 'utf8')).toContain('<img src="hero.png">')
    const rows = dev.repo.db.prepare("SELECT blob_id, direction, state, name FROM sync_files WHERE message_id = 'design:art_emp'").all()
    expect(rows).toEqual([{ blob_id: good.b, direction: 'down', state: 'pending', name: 'hero.png' }])
    expect(expectedAsset(dev.repo, 'art_emp', 'boards/hero.png')).toBe(true)
    expect(expectedAsset(dev.repo, 'art_emp', '../../evil.png')).toBe(false)
    expect(assetPlaceholder('boards/hero.png')).toContain('<svg')
    expect(assetPlaceholder('styles/main.css')).toBeNull()
    // the local state keeps naming the expected reference (otherwise it would be deleted on the next sync)
    expect((readLocal(dev.repo, dev.dataDir, 'design:art_emp', p.id) as DesignContent).assets).toEqual({ 'boards/hero.png': good })
  })

  it('fetched file is stored at the expected place; the next version takes it over', () => {
    const dev = makeDevice(root, 'empf2')
    const p = dev.repo.createProject({ name: 'P', path: join(root, 'p-empf2') })
    const body = Buffer.from('BILD')
    const r = ref({ b: 'H'.repeat(22), h: sha(body), s: body.length })
    writeLocal(dev.repo, dev.dataDir, 'design:art_e2', p.id, design({ assets: { 'boards/hero.png': r } }))
    const applied: string[] = []
    const sync = new DesignAssetSync({ repo: dev.repo, dataDir: dev.dataDir, files: {} as FileSync, emitApplied: (id) => void applied.push(id) })
    // as after fetching: content is in the cache
    mkdirSync(join(dev.dataDir, 'design-assets', p.id), { recursive: true })
    writeFileSync(join(dev.dataDir, 'design-assets', p.id, r.h), body)
    expect(sync.place(p.id)).toBe(true)
    expect(applied).toEqual([p.id])
    expect(readFileSync(join(dev.dataDir, 'artifacts', p.id, 'art_e2', 'v1', 'boards', 'hero.png'), 'utf8')).toBe('BILD')
    expect(expectedAsset(dev.repo, 'art_e2', 'boards/hero.png')).toBe(false)
    writeLocal(dev.repo, dev.dataDir, 'design:art_e2', p.id, design({ title: 'App 2', assets: { 'boards/hero.png': r } }))
    expect(readFileSync(join(dev.dataDir, 'artifacts', p.id, 'art_e2', 'v2', 'boards', 'hero.png'), 'utf8')).toBe('BILD')
    // deleted elsewhere: missing in the next version
    writeLocal(dev.repo, dev.dataDir, 'design:art_e2', p.id, design({ title: 'App 3' }))
    expect(existsSync(join(dev.dataDir, 'artifacts', p.id, 'art_e2', 'v3', 'boards', 'hero.png'))).toBe(false)
  })
})

describe('Sender: capturing and references', () => {
  it('new files are hashed and queued; same content only once; too large ones stay visible here', async () => {
    const dev = makeDevice(root, 'send')
    const p = dev.repo.createProject({ name: 'P', path: join(root, 'p-send') })
    writeLocal(dev.repo, dev.dataDir, 'design:art_s1', p.id, design())
    writeLocal(dev.repo, dev.dataDir, 'design:art_s2', p.id, design({ title: 'Zweites' }))
    const v1 = join(dev.dataDir, 'artifacts', p.id, 'art_s1', 'v1')
    writeFileSync(join(v1, 'boards', 'hero.png'), 'gleich')
    mkdirSync(join(v1, 'assets'))
    writeFileSync(join(v1, 'assets', 'kopie.png'), 'gleich')
    writeFileSync(join(dev.dataDir, 'artifacts', p.id, 'art_s2', 'v1', 'boards', 'auch.png'), 'gleich')
    writeFileSync(join(v1, 'boards', 'gross.png'), '')
    truncateSync(join(v1, 'boards', 'gross.png'), 31 * 1024 * 1024)
    // before capturing: no references yet (nothing deleted, nothing invented)
    expect((readLocal(dev.repo, dev.dataDir, 'design:art_s1', p.id) as DesignContent).assets).toBeUndefined()
    const sync = new DesignAssetSync({ repo: dev.repo, dataDir: dev.dataDir, files: {} as FileSync, emitApplied: () => undefined })
    await sync.prepare(p.id)
    const a1 = (readLocal(dev.repo, dev.dataDir, 'design:art_s1', p.id) as DesignContent).assets!
    const a2 = (readLocal(dev.repo, dev.dataDir, 'design:art_s2', p.id) as DesignContent).assets!
    expect(Object.keys(a1)).toEqual(['assets/kopie.png', 'boards/hero.png'])
    expect(a1['boards/hero.png'].h).toBe(sha('gleich'))
    // one file, one blob, one upload – even across two designs
    expect(a1['assets/kopie.png'].b).toBe(a1['boards/hero.png'].b)
    expect(a2['boards/auch.png'].b).toBe(a1['boards/hero.png'].b)
    const ups = dev.repo.db.prepare("SELECT state, name, error FROM sync_files WHERE direction = 'up' ORDER BY state").all() as { state: string; name: string }[]
    expect(ups.map((u) => `${u.state}:${u.name}`)).toEqual(['pending:kopie.png', 'skipped:gross.png'])
    // unchanged: second capture changes nothing
    await sync.prepare(p.id)
    expect((dev.repo.db.prepare("SELECT COUNT(*) AS n FROM sync_files WHERE direction = 'up'").get() as { n: number }).n).toBe(2)
    // changed: new content → new blob
    writeFileSync(join(v1, 'boards', 'hero.png'), 'anders!')
    await sync.prepare(p.id)
    const b1 = (readLocal(dev.repo, dev.dataDir, 'design:art_s1', p.id) as DesignContent).assets!
    expect(b1['boards/hero.png'].h).toBe(sha('anders!'))
    expect(b1['boards/hero.png'].b).not.toBe(a1['boards/hero.png'].b)
  })
})
