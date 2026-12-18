// Dateien von Designs im Abgleich: Pfadregeln gegen bösartige Verweise, Erfassung im Versionsordner, Ablage beim
// Empfänger (writeLocal), Platzhalter, Doppelte nur einmal, Yjs-Abbildung. Ohne Server; Ende-zu-Ende: design-assets-e2e.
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

describe('Pfade von Design-Dateien', () => {
  it('erlaubt übliche relative Pfade mit erlaubter Endung', () => {
    for (const p of ['hero.png', 'boards/hero.png', 'assets/img/logo.svg', 'fonts/Inter Var.woff2', 'Bilder/Über uns (2).jpg', 'styles/main.css', 'a..b.png'])
      expect(cleanAssetPath(p), p).toBe(p)
  })

  it('weist bösartige und unerlaubte Pfade ab', () => {
    for (const p of BAD_PATHS) expect(cleanAssetPath(p), JSON.stringify(p)).toBeNull()
    expect(cleanAssetPath(42)).toBeNull()
    expect(cleanAssetPath(null)).toBeNull()
  })

  it('fremde Verweise: ungültige fallen weg, Groß/klein-Dubletten auch, Grenzen in fester Reihenfolge', () => {
    const raw: Record<string, unknown> = { 'hero.png': ref(), 'HERO.png': ref(), '../x.png': ref(), 'ok.svg': ref({ k: 'kurz' }), 'gut.svg': ref({ s: -1 }), 'b.png': { ...ref(), extra: 1 } }
    for (const p of BAD_PATHS) raw[p] = ref()
    expect(Object.keys(cleanAssetRefs(raw))).toEqual(['HERO.png', 'b.png'])
    expect(cleanAssetRefs(raw)['b.png']).toEqual(ref())
    const many: Record<string, DesignAssetRef> = {}
    for (let i = 0; i < DESIGN_ASSETS_MAX_FILES + 5; i++) many[`f${String(i).padStart(4, '0')}.png`] = ref()
    expect(Object.keys(cleanAssetRefs(many))).toHaveLength(DESIGN_ASSETS_MAX_FILES)
    expect(cleanAssetRefs([ref()])).toEqual({})
  })

  it('Ziel im Ordner: kein Weg über eine Verknüpfung hinaus', () => {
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

describe('Erfassen im Versionsordner', () => {
  it('nur Dateien des Designs: keine Boards, nichts Verstecktes, keine Verknüpfungen; zu große bleiben hier', () => {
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

  it('lokales Bearbeiten nimmt die Dateien in die neue Version mit (ohne Verknüpfungen)', () => {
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

describe('Yjs-Abbildung', () => {
  it('Verweise gehen hin und zurück; bösartige Schlüssel im Yjs-Dokument fallen beim Lesen weg', () => {
    const d = new Y.Doc()
    ingest(d, design({ assets: { 'boards/hero.png': ref() } }), null)
    expect(render(d)).toEqual(design({ assets: { 'boards/hero.png': ref() } }))
    // Ein fremdes Gerät schreibt am Abgleich vorbei direkt in die Yjs-Abbildung
    const m = d.getMap<string>('assets')
    for (const p of ['../../evil.png', '/tmp/evil.png', 'boards/start.html']) m.set(p, JSON.stringify(ref()))
    m.set('kaputt.png', '{nicht json')
    expect(Object.keys((render(d) as DesignContent).assets ?? {})).toEqual(['boards/hero.png'])
    // Ohne Dateien: kein assets-Feld (Fingerabdruck bisheriger Designs bleibt gleich)
    const e = new Y.Doc()
    ingest(e, design(), null)
    expect(render(e)).toEqual(design())
  })
})

describe('Empfänger: writeLocal mit Verweisen', () => {
  it('bösartige Pfade landen nirgends, gültige werden erwartet (Platzhalter) und zum Holen vorgemerkt', () => {
    const dev = makeDevice(root, 'empf')
    const p = dev.repo.createProject({ name: 'P', path: join(root, 'p-empf') })
    const evil: Record<string, DesignAssetRef> = {}
    BAD_PATHS.forEach((path, i) => (evil[path] = ref({ b: `E${String(i).padStart(21, '0')}`, h: sha(`böse ${i}`) })))
    const good = ref({ b: 'G'.repeat(22), h: sha('hero'), s: 4 })
    expect(writeLocal(dev.repo, dev.dataDir, 'design:art_emp', p.id, design({ assets: { ...evil, 'boards/hero.png': good } }))).toBe(true)
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)).map((f) => `${e.name}/${f}`) : [e.name]))
    // Nichts außerhalb des Versionsordners, Board unverändert, nur der gültige Verweis ist vorgemerkt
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
    // Lokaler Stand nennt den erwarteten Verweis weiter (sonst würde er beim nächsten Abgleich gelöscht)
    expect((readLocal(dev.repo, dev.dataDir, 'design:art_emp', p.id) as DesignContent).assets).toEqual({ 'boards/hero.png': good })
  })

  it('geholte Datei wird an der erwarteten Stelle abgelegt; die nächste Version übernimmt sie', () => {
    const dev = makeDevice(root, 'empf2')
    const p = dev.repo.createProject({ name: 'P', path: join(root, 'p-empf2') })
    const body = Buffer.from('BILD')
    const r = ref({ b: 'H'.repeat(22), h: sha(body), s: body.length })
    writeLocal(dev.repo, dev.dataDir, 'design:art_e2', p.id, design({ assets: { 'boards/hero.png': r } }))
    const applied: string[] = []
    const sync = new DesignAssetSync({ repo: dev.repo, dataDir: dev.dataDir, files: {} as FileSync, emitApplied: (id) => void applied.push(id) })
    // Wie nach dem Holen: Inhalt liegt im Zwischenspeicher
    mkdirSync(join(dev.dataDir, 'design-assets', p.id), { recursive: true })
    writeFileSync(join(dev.dataDir, 'design-assets', p.id, r.h), body)
    expect(sync.place(p.id)).toBe(true)
    expect(applied).toEqual([p.id])
    expect(readFileSync(join(dev.dataDir, 'artifacts', p.id, 'art_e2', 'v1', 'boards', 'hero.png'), 'utf8')).toBe('BILD')
    expect(expectedAsset(dev.repo, 'art_e2', 'boards/hero.png')).toBe(false)
    writeLocal(dev.repo, dev.dataDir, 'design:art_e2', p.id, design({ title: 'App 2', assets: { 'boards/hero.png': r } }))
    expect(readFileSync(join(dev.dataDir, 'artifacts', p.id, 'art_e2', 'v2', 'boards', 'hero.png'), 'utf8')).toBe('BILD')
    // Anderswo gelöscht: fehlt in der nächsten Version
    writeLocal(dev.repo, dev.dataDir, 'design:art_e2', p.id, design({ title: 'App 3' }))
    expect(existsSync(join(dev.dataDir, 'artifacts', p.id, 'art_e2', 'v3', 'boards', 'hero.png'))).toBe(false)
  })
})

describe('Sender: Erfassen und Verweise', () => {
  it('neue Dateien werden gehasht und vorgemerkt; gleicher Inhalt nur einmal; zu große bleiben sichtbar hier', async () => {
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
    // Vor dem Erfassen: noch keine Verweise (nichts gelöscht, nichts erfunden)
    expect((readLocal(dev.repo, dev.dataDir, 'design:art_s1', p.id) as DesignContent).assets).toBeUndefined()
    const sync = new DesignAssetSync({ repo: dev.repo, dataDir: dev.dataDir, files: {} as FileSync, emitApplied: () => undefined })
    await sync.prepare(p.id)
    const a1 = (readLocal(dev.repo, dev.dataDir, 'design:art_s1', p.id) as DesignContent).assets!
    const a2 = (readLocal(dev.repo, dev.dataDir, 'design:art_s2', p.id) as DesignContent).assets!
    expect(Object.keys(a1)).toEqual(['assets/kopie.png', 'boards/hero.png'])
    expect(a1['boards/hero.png'].h).toBe(sha('gleich'))
    // eine Datei, ein Blob, ein Upload – auch über zwei Designs
    expect(a1['assets/kopie.png'].b).toBe(a1['boards/hero.png'].b)
    expect(a2['boards/auch.png'].b).toBe(a1['boards/hero.png'].b)
    const ups = dev.repo.db.prepare("SELECT state, name, error FROM sync_files WHERE direction = 'up' ORDER BY state").all() as { state: string; name: string }[]
    expect(ups.map((u) => `${u.state}:${u.name}`)).toEqual(['pending:kopie.png', 'skipped:gross.png'])
    // Unverändert: zweites Erfassen ändert nichts
    await sync.prepare(p.id)
    expect((dev.repo.db.prepare("SELECT COUNT(*) AS n FROM sync_files WHERE direction = 'up'").get() as { n: number }).n).toBe(2)
    // Verändert: neuer Inhalt → neuer Blob
    writeFileSync(join(v1, 'boards', 'hero.png'), 'anders!')
    await sync.prepare(p.id)
    const b1 = (readLocal(dev.repo, dev.dataDir, 'design:art_s1', p.id) as DesignContent).assets!
    expect(b1['boards/hero.png'].h).toBe(sha('anders!'))
    expect(b1['boards/hero.png'].b).not.toBe(a1['boards/hero.png'].b)
  })
})
