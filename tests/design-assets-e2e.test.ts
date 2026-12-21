// Ende-zu-Ende: Bilder und andere Dateien eines Designs gehen beim gemeinsamen Bearbeiten mit – verschlüsselt über den
// Blob-Weg der Anhänge, im Yjs-Inhalt nur Verweise. Zwei Engines gegen den echten Server aus server/dist/server.js
// (SQLite und Ordner-Speicher im Wegwerf-Ordner). Geprüft: Bild bei Alice → bei Bob an derselben Stelle, gleicher Inhalt;
// der Server sieht nur Chiffrat; gleicher Inhalt geht einmal; Bob lädt Geholtes nicht erneut hoch; Bobs nächste Version
// behält das Bild; Übertragungen in der Übersicht.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readLocal, writeLocal, type DocKey } from '../src/main/sync/collab-local'
import type { DesignContent } from '../src/main/sync/collab-model'
import { SyncEngine } from '../src/main/sync/engine'
import { ShareService } from '../src/main/sync/share'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const PORT = 52000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const ALICE = 'alice@example.invalid'
const BOB = 'bob@example.invalid'

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()
const blobDir = join(root, 'blobs')
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

async function codeFor(email: string, after: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Kein Anmeldecode im Server-Log')
}

interface Person { d: Device; e: SyncEngine; share: ShareService }

function person(d: Device): Person {
  const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: `Gerät ${d.name}`, emitStatus: () => undefined, emitApplied: () => undefined })
  return { d, e, share: new ShareService(e, { repo: d.repo, emit: () => undefined }) }
}

async function setup(p: Person, email: string): Promise<void> {
  await p.e.setStorage({ mode: 'server', url: URL_ })
  const at = log.length
  await p.e.requestCode(email)
  await p.e.verifyCode(await codeFor(email, at))
  const { words } = await p.e.createKey()
  await p.e.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
  expect(p.e.status().phase).toBe('ready')
}

async function settle(...ps: Person[]): Promise<void> {
  for (let i = 0; i < 3; i++)
    for (const p of ps) {
      await p.e.syncNow()
      expect(p.e.status().error).toBeNull()
      await p.share.maintain(true)
    }
}

/** Alle Dateien unter einem Ordner (Inhalt) */
function allFiles(dir: string): { name: string; body: Buffer }[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(join(dir, e.name)) : [{ name: e.name, body: readFileSync(join(dir, e.name)) }]))
}

const versionDir = (p: Person, projectId: string, id: string): string => {
  const a = p.d.repo.db.prepare('SELECT path FROM artifacts WHERE id = ?').get(id) as { path: string }
  return join(p.d.dataDir, 'artifacts', a.path.replace(/\/index\.html$/, ''))
}

describe.skipIf(!existsSync(SERVER))('Dateien von Designs im Abgleich (echter Server)', () => {
  const people: Person[] = []
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    proc = spawn(process.execPath, [SERVER], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(PORT), HOST: '127.0.0.1', SQLITE_PATH: join(root, 'server.db'), BLOB_DIR: blobDir, MAIL_MODE: 'log', RATE_LIMITS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    proc.stdout!.on('data', (b) => (log += b))
    proc.stderr!.on('data', (b) => (log += b))
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${URL_}/v1/info`).then((r) => r.ok).catch(() => false)) return
      await new Promise((r) => setTimeout(r, 100))
    }
    throw new Error('Server startet nicht:\n' + log)
  })
  afterAll(() => {
    for (const p of people) p.e.stop()
    proc?.kill()
  })

  it('Bild im Design bei Alice → bei Bob vorhanden, Server sieht nur Chiffrat', async () => {
    const a = person(makeDevice(root, 'alice'))
    const b = person(makeDevice(root, 'bob'))
    people.push(a, b)
    await setup(a, ALICE)
    await setup(b, BOB)

    const p = a.d.repo.createProject({ name: 'Gemeinsam', path: join(root, 'gemeinsam') })
    const KEY: DocKey = 'design:art_bild'
    const html = '<!DOCTYPE html><html><body><h1>Start</h1><img src="hero.png"><img src="../assets/kopie.png"></body></html>'
    expect(
      writeLocal(a.d.repo, a.d.dataDir, KEY, p.id, { kind: 'design', title: 'Mit Bild', mode: null, boards: [{ id: 'start', name: 'Start', group: null, width: 1440, height: 1024 }], notes: [], html: { start: html } }, { author: 'Du' })
    ).toBe(true)
    // Bild (über 4 MB: mehrere Teile) mit erkennbarem Klartext-Muster; dieselbe Datei ein zweites Mal unter anderem Pfad
    const marker = Buffer.from('KLARTEXT-MUSTER-DES-BILDES-0123456789')
    const img = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'binary'), marker, randomBytes(5 * 1024 * 1024), marker])
    const font = Buffer.concat([Buffer.from('wOF2'), marker, randomBytes(2000)])
    const dirA = versionDir(a, p.id, 'art_bild')
    writeFileSync(join(dirA, 'boards', 'hero.png'), img)
    mkdirSync(join(dirA, 'assets'))
    writeFileSync(join(dirA, 'assets', 'kopie.png'), img)
    mkdirSync(join(dirA, 'fonts'))
    writeFileSync(join(dirA, 'fonts', 'Hausschrift.woff2'), font)

    await a.e.setProject(p.id, true)
    await a.share.add(p.id, BOB, 'editor')
    await settle(a, b)

    // Bei Bob: Design da, Dateien an derselben Stelle, gleicher Inhalt
    const bd = readLocal(b.d.repo, b.d.dataDir, KEY, p.id) as DesignContent
    expect(bd.html.start).toBe(html)
    expect(Object.keys(bd.assets ?? {}).sort()).toEqual(['assets/kopie.png', 'boards/hero.png', 'fonts/Hausschrift.woff2'])
    const dirB = versionDir(b, p.id, 'art_bild')
    expect(sha(readFileSync(join(dirB, 'boards', 'hero.png')))).toBe(sha(img))
    expect(sha(readFileSync(join(dirB, 'assets', 'kopie.png')))).toBe(sha(img))
    expect(sha(readFileSync(join(dirB, 'fonts', 'Hausschrift.woff2')))).toBe(sha(font))
    expect(readLocal(a.d.repo, a.d.dataDir, KEY, p.id)).toEqual(bd)

    // Server: nur Chiffrat, gleicher Inhalt nur einmal (zwei Blobs: Bild und Schrift)
    const stored = allFiles(blobDir)
    expect(stored.length).toBeGreaterThan(0)
    for (const f of stored) expect(f.body.includes(marker), f.name).toBe(false)
    const blobs = new Set(stored.map((f) => f.name.replace(/_\d+$/, '')))
    expect(blobs.size).toBe(2)
    expect(log.includes('KLARTEXT-MUSTER')).toBe(false)

    // Übersicht: bei Alice hochgeladen, bei Bob geholt
    expect(a.e.transfers({ projectId: p.id }).filter((t) => t.direction === 'up').map((t) => `${t.state}:${t.name}`).sort()).toEqual(['done:Hausschrift.woff2', 'done:kopie.png'])
    expect(b.e.transfers({ projectId: p.id }).filter((t) => t.direction === 'down').map((t) => `${t.state}:${t.name}`).sort()).toEqual(['done:Hausschrift.woff2', 'done:kopie.png'])

    // Bob bearbeitet das Board: neue Version behält die Bilder, nichts wird von Bob erneut hochgeladen
    writeLocal(b.d.repo, b.d.dataDir, KEY, p.id, { ...bd, html: { start: html.replace('Start', 'Start von Bob') } }, { author: 'Du' })
    await settle(b, a)
    expect(b.e.transfers({ projectId: p.id }).filter((t) => t.direction === 'up')).toEqual([])
    const ad = readLocal(a.d.repo, a.d.dataDir, KEY, p.id) as DesignContent
    expect(ad.html.start).toContain('Start von Bob')
    expect(Object.keys(ad.assets ?? {}).sort()).toEqual(['assets/kopie.png', 'boards/hero.png', 'fonts/Hausschrift.woff2'])
    expect(sha(readFileSync(join(versionDir(a, p.id, 'art_bild'), 'boards', 'hero.png')))).toBe(sha(img))
    expect(sha(readFileSync(join(versionDir(b, p.id, 'art_bild'), 'boards', 'hero.png')))).toBe(sha(img))

    // Alice löscht die Kopie (neue Version ohne die Datei): bei Bob fehlt sie danach auch
    const ad2 = readLocal(a.d.repo, a.d.dataDir, KEY, p.id) as DesignContent
    const { ['assets/kopie.png']: _gone, ...rest } = ad2.assets!
    void _gone
    writeLocal(a.d.repo, a.d.dataDir, KEY, p.id, { ...ad2, assets: rest }, { author: 'Du' })
    await settle(a, b)
    expect(Object.keys((readLocal(b.d.repo, b.d.dataDir, KEY, p.id) as DesignContent).assets ?? {}).sort()).toEqual(['boards/hero.png', 'fonts/Hausschrift.woff2'])
    expect(existsSync(join(versionDir(b, p.id, 'art_bild'), 'assets', 'kopie.png'))).toBe(false)
  }, 180_000)
})
