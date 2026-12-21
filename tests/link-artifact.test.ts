// Lese-Links auf einzelne Artefakte (Ziel 'artifact'): Seite ohne design.json, Markdown, PDF, Bild, Text, Grenzen,
// Skripte raus, erfasster Stand der Vorschau, Formprüfung beim Öffnen, Übernehmen nur für Markdown.
// Gegen den echten Server und im Browser: tests/link-artifact-e2e.test.ts.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { b64, newKey, openLink, sealLink, type LinkSnapshot } from '@protocol'
import { designFilesFor, writeDesignFiles } from '../src/main/hub/design'
import { LINK_FILE_MAX_BYTES, artifactLinkInfo, hasScripts, inlineStylesheets, stripScripts } from '../src/main/sync/link-artifact'
import { importSnapshot } from '../src/main/sync/link-import'
import { SyncHttpError } from '../src/main/sync/client'
import { FOLLOW_RETRY_MS, LinkService, buildSnapshot, followFailure, snapshotHash, toTarget } from '../src/main/sync/links'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { linkIsFor, linkScopeText } from '../src/renderer/src/components/share/shareModel'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const NOW = '2026-01-01T00:00:00.000Z'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

/** Artefakt wie aus der App: Ordner artifacts/<projekt>/<artefakt>/v1 mit Hauptdatei und Begleitdateien */
function addArtifact(d: Device, projectId: string, title: string, kind: string, name: string, files: Record<string, string | Buffer>): string {
  const id = 'art_' + Math.random().toString(36).slice(2, 10)
  const rel = join(projectId, id, 'v1')
  const dir = join(d.dataDir, 'artifacts', rel)
  mkdirSync(dir, { recursive: true })
  for (const [n, data] of Object.entries(files)) writeFileSync(join(dir, n), data)
  d.repo.addArtifact({ id, projectId, threadId: null, title, kind: kind as never, path: join(rel, name) })
  return id
}

function setup(): { d: Device; p: string } {
  const d = makeDevice(tempRoot(), 'a')
  const p = d.repo.createProject({ name: 'Portal', path: join(d.dataDir, 'p') }).id
  const t = d.repo.createThread({ projectId: p, title: 'Geheimer Thread', harness: 'claude-code' })
  d.repo.addMessage({ projectId: p, threadId: t.id, role: 'user', content: 'Nicht in den Link!' })
  return { d, p }
}

const art = (id: string) => ({ kind: 'artifact' as const, id })

describe('Lese-Link auf ein einzelnes Artefakt', () => {
  it('HTML-Seite ohne design.json: nur diese Seite, ohne Skripte, Stylesheet und Bild eingebettet', () => {
    const { d, p } = setup()
    const id = addArtifact(d, p, 'Startseite', 'html', 'index.html', {
      'index.html': '<!doctype html><html><head><link rel="stylesheet" href="style.css"><script src="app.js"></script></head><body onload="x()"><h1>Hallo</h1><img src="logo.png"><a href="javascript:alert(1)">x</a><noscript>Bitte JS</noscript></body></html>',
      'style.css': 'h1{color:#2f6b4f}</style><script>alert(1)</script>',
      'logo.png': PNG
    })
    const snap = buildSnapshot(d.repo, p, NOW, art(id), d.dataDir)
    expect(snap).toMatchObject({ scope: 'artifact', title: 'Startseite', threads: [] })
    expect(snap.docs).toBeUndefined()
    expect(snap.designs).toBeUndefined()
    expect(JSON.stringify(snap)).not.toContain('Nicht in den Link')
    const a = snap.artifact!
    expect(a).toMatchObject({ type: 'html', source: 'source', fileName: 'index.html' })
    expect(a.html).not.toMatch(/<script|onload|javascript:|noscript/i)
    expect(a.html).toContain('<style>h1{color:#2f6b4f}<\\/style>')
    expect(a.html).toContain('src="data:image/png;base64,')
  })

  it('Seite ohne Skripte: source page; mit erfasstem Stand: rendered mit Zeitpunkt', () => {
    const { d, p } = setup()
    const plain = addArtifact(d, p, 'Statisch', 'html', 'index.html', { 'index.html': '<h1>Statisch</h1>' })
    expect(buildSnapshot(d.repo, p, NOW, art(plain), d.dataDir).artifact!.source).toBe('page')
    expect(artifactLinkInfo(d.repo, d.dataDir, plain)).toEqual({ type: 'html', reason: null, live: false, runtime: false })
    const live = addArtifact(d, p, 'Tickets', 'html', 'index.html', { 'index.html': '<div id="t"></div><script>t.textContent="3 Tickets"</script>' })
    expect(artifactLinkInfo(d.repo, d.dataDir, live)).toMatchObject({ type: 'html', live: true, runtime: false })
    const at = '2026-01-01T09:15:00.000Z'
    const snap = buildSnapshot(d.repo, p, NOW, art(live), d.dataDir, { html: '<div id="t">3 Tickets</div><script>evil()</script>', at })
    expect(snap.artifact).toMatchObject({ source: 'rendered', renderedAt: at })
    expect(snap.artifact!.html).toBe('<div id="t">3 Tickets</div>')
  })

  it('Markdown, Text, Bild, PDF – jeweils mit Art und Inhalt', () => {
    const { d, p } = setup()
    const md = addArtifact(d, p, 'Notiz', 'markdown', 'index.html', { 'notiz.md': '# Notiz\n\nText', 'index.html': '<pre>Vorschau</pre>' })
    expect(buildSnapshot(d.repo, p, NOW, art(md), d.dataDir).artifact).toMatchObject({ type: 'markdown', text: '# Notiz\n\nText' })
    const csv = addArtifact(d, p, 'Daten', 'file', 'daten.csv', { 'daten.csv': 'a;b\n1;2' })
    expect(buildSnapshot(d.repo, p, NOW, art(csv), d.dataDir).artifact).toMatchObject({ type: 'text', text: 'a;b\n1;2' })
    const img = addArtifact(d, p, 'Logo', 'image', 'logo.png', { 'logo.png': PNG })
    expect(buildSnapshot(d.repo, p, NOW, art(img), d.dataDir).artifact).toMatchObject({ type: 'image', mime: 'image/png', data: PNG.toString('base64') })
    const pdfBytes = Buffer.from('%PDF-1.4\n%Test\n')
    const pdf = addArtifact(d, p, 'Angebot', 'file', 'angebot.pdf', { 'angebot.pdf': pdfBytes })
    expect(buildSnapshot(d.repo, p, NOW, art(pdf), d.dataDir).artifact).toMatchObject({ type: 'pdf', mime: 'application/pdf', data: pdfBytes.toString('base64'), fileName: 'angebot.pdf' })
  })

  it('zu große Datei, kein PDF, fremde Art, Verweis: klare Meldung', () => {
    const { d, p } = setup()
    const big = addArtifact(d, p, 'Groß', 'file', 'gross.pdf', { 'gross.pdf': Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(LINK_FILE_MAX_BYTES)]) })
    expect(() => buildSnapshot(d.repo, p, NOW, art(big), d.dataDir)).toThrow(/Das PDF ist zu groß für einen Lese-Link \(2,2 MB, höchstens 2,2 MB\)/)
    const fake = addArtifact(d, p, 'Falsch', 'file', 'falsch.pdf', { 'falsch.pdf': '<html>' })
    expect(() => buildSnapshot(d.repo, p, NOW, art(fake), d.dataDir)).toThrow('kein gültiges PDF')
    const docx = addArtifact(d, p, 'Vertrag', 'file', 'vertrag.docx', { 'vertrag.docx': 'PK' })
    expect(() => buildSnapshot(d.repo, p, NOW, art(docx), d.dataDir)).toThrow(/vertrag\.docx“ lassen sich nicht als Lese-Link teilen/)
    expect(artifactLinkInfo(d.repo, d.dataDir, docx).type).toBeNull()
    const id = 'art_link'
    d.repo.addArtifact({ id, projectId: p, threadId: null, title: 'Web', kind: 'link', path: 'https://example.com' })
    expect(artifactLinkInfo(d.repo, d.dataDir, id).reason).toContain('schon eine Adresse')
  })

  it('Artefakt aus einem anderen Projekt: nicht gefunden (nichts Fremdes in den Link)', () => {
    const { d, p } = setup()
    const other = d.repo.createProject({ name: 'Anders', path: join(d.dataDir, 'o') }).id
    const id = addArtifact(d, other, 'Fremd', 'html', 'index.html', { 'index.html': '<h1>x</h1>' })
    expect(() => buildSnapshot(d.repo, p, NOW, art(id), d.dataDir)).toThrow('Artefakt nicht gefunden')
  })

  it('Design als Artefakt-Ziel: bleibt scope design (ältere Web-Ansichten zeigen es weiter)', () => {
    const { d, p } = setup()
    const { manifest, html } = designFilesFor('App', [{ name: 'Start', html: '<h1>Start</h1>', width: 800, height: 600 }])
    const id = 'art_design'
    const rel = join(p, id, 'v1')
    writeDesignFiles(join(d.dataDir, 'artifacts', rel), manifest, html)
    d.repo.addArtifact({ id, projectId: p, threadId: null, title: 'App', kind: 'html', path: join(rel, 'index.html') })
    const snap = buildSnapshot(d.repo, p, NOW, art(id), d.dataDir)
    expect(snap.scope).toBe('design')
    expect(snap.artifact).toBeUndefined()
    expect(snap.designs![0].boards[0].name).toBe('Start')
    expect(artifactLinkInfo(d.repo, d.dataDir, id).type).toBe('design')
  })

  it('Ziel artifact wird angenommen, unbekannte Arten nicht', () => {
    expect(toTarget({ kind: 'artifact', id: 'a1' })).toEqual({ kind: 'artifact', id: 'a1' })
    expect(() => toTarget({ kind: 'datei' as never, id: 'a1' })).toThrow('Ungültiges Ziel')
  })

  it('Prüfsumme ohne Zeitpunkte: gleicher Inhalt = gleiche Summe, anderer Inhalt = andere', () => {
    const base: LinkSnapshot = { v: 1, title: 'S', createdAt: NOW, threads: [], scope: 'artifact', artifact: { id: 'a', title: 'S', type: 'html', html: '<p>1</p>', source: 'rendered', renderedAt: NOW } }
    const later = { ...base, createdAt: '2026-02-01T00:00:00.000Z', artifact: { ...base.artifact!, renderedAt: '2026-02-01T00:00:00.000Z' } }
    expect(snapshotHash(later)).toBe(snapshotHash(base))
    expect(snapshotHash({ ...base, artifact: { ...base.artifact!, html: '<p>2</p>' } })).not.toBe(snapshotHash(base))
  })
})

describe('Skripte entfernen und Stylesheets einbetten', () => {
  it('stripScripts', () => {
    expect(stripScripts('<p onclick="a()" title="x">a</p><script>b()</script><SCRIPT src=x></SCRIPT><base href="https://evil">')).toBe('<p title="x">a</p>')
    expect(hasScripts('<p>a</p>')).toBe(false)
    expect(hasScripts('<button onclick="x()">')).toBe(true)
  })
  it('inlineStylesheets: nur Dateien im Ordner, keine fremden Adressen', () => {
    const dir = join(tempRoot(), 'v1')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'a.css'), 'p{color:red}')
    const out = inlineStylesheets('<link rel="stylesheet" href="a.css"><link rel="stylesheet" href="https://cdn.example/x.css"><link rel="stylesheet" href="../../etc.css"><link rel="icon" href="i.png">', dir, dir)
    expect(out).toBe('<style>p{color:red}</style><link rel="icon" href="i.png">')
  })
})

describe('Öffnen und Übernehmen', () => {
  const seal = async (snap: LinkSnapshot) => {
    const key = b64(await newKey())
    return openLink(key, 'lnk_test1234567890ab', await sealLink(key, 'lnk_test1234567890ab', snap))
  }
  it('Formprüfung: gültige Artefakt-Links öffnen, falsche Art oder fremder MIME-Typ nicht', async () => {
    const ok: LinkSnapshot = { v: 1, title: 'Bild', createdAt: NOW, threads: [], scope: 'artifact', artifact: { id: 'a', title: 'Bild', type: 'image', mime: 'image/png', data: 'AA==' } }
    expect((await seal(ok)).artifact?.type).toBe('image')
    await expect(seal({ ...ok, artifact: { ...ok.artifact!, mime: 'text/html' } })).rejects.toThrow('Unbekanntes Format')
    await expect(seal({ ...ok, artifact: { ...ok.artifact!, type: 'pdf', mime: 'text/html' } })).rejects.toThrow('Unbekanntes Format')
    await expect(seal({ ...ok, artifact: { ...ok.artifact!, type: 'exe' as never } })).rejects.toThrow('Unbekanntes Format')
    await expect(seal({ ...ok, scope: 'doc' })).rejects.toThrow('Unbekanntes Format')
    await expect(seal({ ...ok, artifact: undefined })).rejects.toThrow('Unbekanntes Format')
  })
  it('Markdown-Artefakt wird beim Übernehmen ein Doc', () => {
    const d = makeDevice(tempRoot(), 'b')
    const snap: LinkSnapshot = { v: 1, title: 'Notiz', createdAt: NOW, threads: [], scope: 'artifact', artifact: { id: 'a', title: 'Notiz', type: 'markdown', text: '# Hallo' } }
    const r = importSnapshot(d.repo, d.dataDir, snap)
    expect(r.docs).toBe(1)
    expect(d.repo.db.prepare('SELECT title, content FROM hub_docs WHERE project_id = ?').get(r.projectId)).toEqual({ title: 'Notiz', content: '# Hallo' })
  })
})

describe('Anzeige im Dialog', () => {
  it('Links eines Artefakts: auch als Design angelegte; Docs nur als Doc', () => {
    expect(linkIsFor({ target: { kind: 'design', id: 'a', title: 'A' } }, { kind: 'artifact', id: 'a' })).toBe(true)
    expect(linkIsFor({ target: { kind: 'artifact', id: 'a', title: 'A' } }, { kind: 'artifact', id: 'a' })).toBe(true)
    expect(linkIsFor({ target: { kind: 'artifact', id: 'b', title: 'B' } }, { kind: 'artifact', id: 'a' })).toBe(false)
    expect(linkIsFor({ target: null }, { kind: 'artifact', id: 'a' })).toBe(false)
    expect(linkIsFor({ target: { kind: 'doc', id: 'd', title: 'D' } }, { kind: 'doc', id: 'd' })).toBe(true)
    expect(linkScopeText({ threadId: null, threadTitle: null, target: { kind: 'artifact', id: 'a', title: 'Angebot' } })).toBe('Nur Artefakt „Angebot“')
  })
})

// ---------- „Link folgt der neuesten Version“ mit nachgebautem Server ----------

interface FakeLink { id: string; object: string; body: string; size: number; createdAt: string; updatedAt: string; expiresAt: string | null }

/** Nur, was LinkService vom Abgleich braucht; Fehler je Aufruf steuerbar (fail) */
function fakeEngine(projectId: string, opts: { feature?: boolean | null; locked?: string[] } = {}) {
  const links = new Map<string, FakeLink>()
  const calls: string[] = []
  let fail: Error | null = null
  const engine = {
    serverUrl: () => 'https://cloud.example',
    serverNow: () => Date.parse(NOW),
    serverFeature: async () => (calls.push('feature'), opts.feature === undefined ? true : opts.feature),
    ensureObject: async () => (calls.push('ensureObject'), { object_id: 'obj_1', space_id: 'sp_1' }),
    space: () => ({ role: 'owner' }),
    lockedDocs: () => new Map((opts.locked ?? []).map((k) => [k, true])),
    http: () => ({
      req: async (method: string, path: string, body?: { id?: string; body?: string; expiresAt?: string | null }) => {
        calls.push(`${method} ${path}`)
        if (fail && method === 'PUT') throw fail
        if (method === 'GET' && path === '/v1/links') return [...links.values()]
        if (method === 'POST') {
          const l = { id: body!.id!, object: 'obj_1', body: body!.body!, size: 1, createdAt: NOW, updatedAt: NOW, expiresAt: body!.expiresAt ?? null }
          links.set(l.id, l)
          return l
        }
        if (method === 'PUT') {
          const id = decodeURIComponent(path.split('/').pop()!)
          const l = links.get(id)!
          l.body = body!.body!
          l.updatedAt = new Date().toISOString()
          return l
        }
        throw new Error(`unerwartet: ${method} ${path}`)
      }
    })
  }
  return { engine: engine as never, links, calls, failWith: (e: Error | null) => (fail = e), projectId }
}

describe('Link folgt der neuesten Version', () => {
  const setupFollow = (feature?: boolean | null, locked?: string[]) => {
    setVaultCipher(testVaultCipher)
    const { d, p } = setup()
    d.repo.db.prepare('INSERT INTO sync_objects (object_id, local_id, local_kind, space_id, wrapped_key, created_at) VALUES (?, ?, ?, ?, ?, ?)').run('obj_1', p, 'project', 'sp_1', 'k', NOW)
    const f = fakeEngine(p, { feature, locked })
    const svc = new LinkService(f.engine, d.repo, () => undefined, d.dataDir)
    return { d, p, f, svc }
  }
  const bump = (d: Device, p: string, id: string, v: number, html: string) => {
    const rel = join(p, id, `v${v}`)
    mkdirSync(join(d.dataDir, 'artifacts', rel), { recursive: true })
    writeFileSync(join(d.dataDir, 'artifacts', rel, 'index.html'), html)
    d.repo.db.prepare('UPDATE artifacts SET version = ?, path = ? WHERE id = ?').run(v, join(rel, 'index.html'), id)
  }
  const puts = (calls: string[]) => calls.filter((c) => c.startsWith('PUT')).length

  it('neue Version mit neuem Inhalt → hochladen; gleicher Inhalt oder ohne follow → nicht', async () => {
    const { d, p, f, svc } = setupFollow()
    const id = addArtifact(d, p, 'Seite', 'html', 'index.html', { 'index.html': '<h1>v1</h1>' })
    const other = addArtifact(d, p, 'Andere', 'html', 'index.html', { 'index.html': '<h1>a1</h1>' })
    const l = await svc.create(p, 7, art(id), null, { follow: true })
    await svc.create(p, 7, art(other))
    expect(l.follow).toBe(true)
    await svc.followChanges()
    expect(puts(f.calls)).toBe(0)
    bump(d, p, id, 2, '<h1>v1</h1>') // neue Version, gleicher Inhalt
    bump(d, p, other, 2, '<h1>a2</h1>') // folgt nicht
    await svc.followChanges()
    expect(puts(f.calls)).toBe(0)
    bump(d, p, id, 3, '<h1>v3</h1>')
    await svc.followChanges()
    expect(puts(f.calls)).toBe(1)
  })

  it('Fehler: abgelaufen → Eintrag weg; vorübergehend → erst nach Wartezeit; am Inhalt → erst bei nächster Version', async () => {
    const { d, p, f, svc } = setupFollow()
    const id = addArtifact(d, p, 'Seite', 'html', 'index.html', { 'index.html': '<h1>v1</h1>' })
    const l = await svc.create(p, 7, art(id), null, { follow: true })
    const t0 = Date.now()
    // vorübergehend (Server-Fehler): nicht sofort erneut
    f.failWith(new SyncHttpError('kaputt', 503))
    bump(d, p, id, 2, '<h1>v2</h1>')
    await svc.followChanges(t0)
    await svc.followChanges(t0 + 1000)
    expect(puts(f.calls)).toBe(1)
    f.failWith(null)
    await svc.followChanges(t0 + FOLLOW_RETRY_MS + 1)
    expect(puts(f.calls)).toBe(2)
    // am Inhalt (zu groß): erst die nächste Version versucht es wieder
    bump(d, p, id, 3, '<h1>v3</h1>')
    rmSync(join(d.dataDir, 'artifacts', p, id, 'v3', 'index.html'))
    const before = f.calls.length
    await svc.followChanges(t0 + 2 * FOLLOW_RETRY_MS)
    await svc.followChanges(t0 + 3 * FOLLOW_RETRY_MS)
    expect(f.calls.length - before).toBeLessThanOrEqual(1)
    // abgelaufen: Eintrag wird entfernt, kein weiterer Versuch
    bump(d, p, id, 4, '<h1>v4</h1>')
    f.failWith(new SyncHttpError('abgelaufen', 410))
    await svc.followChanges(t0 + 4 * FOLLOW_RETRY_MS)
    expect((await svc.listFor('obj_1')).find((x) => x.id === l.id)?.follow).toBe(false)
    expect(followFailure(new SyncHttpError('Link nicht gefunden', 404))).toBe('drop')
    expect(followFailure(new SyncHttpError('Unter dieser Adresse antwortet kein Server', 404))).toBe('later')
    expect(followFailure(new SyncHttpError('Link nicht gefunden oder gelöscht', 404))).toBe('later')
    expect(followFailure(new SyncHttpError('Dafür fehlt die Berechtigung', 403))).toBe('skip')
    expect(followFailure(new SyncHttpError('Zu groß', 413))).toBe('skip')
    expect(followFailure(new SyncHttpError('Abgelehnt', 400))).toBe('skip')
    expect(followFailure(new SyncHttpError('App veraltet', 426))).toBe('later')
    expect(followFailure(new SyncHttpError('Nicht angemeldet', 401))).toBe('later')
    expect(followFailure(new TypeError('fetch failed'))).toBe('later')
    expect(followFailure(new Error('Das PDF ist zu groß'))).toBe('skip')
  })

  it('Server ohne die Fähigkeit oder nicht erreichbar: klare Meldung, nichts hochgeladen', async () => {
    for (const [feature, msg] of [
      [false, /Server kennt Lese-Links auf einzelne Seiten/],
      [null, /nicht erreichbar/]
    ] as const) {
      const { d, p, f, svc } = setupFollow(feature)
      const id = addArtifact(d, p, 'Seite', 'html', 'index.html', { 'index.html': '<h1>x</h1>' })
      await expect(svc.create(p, 7, art(id))).rejects.toThrow(msg)
      expect(f.calls.filter((c) => c.startsWith('POST'))).toEqual([])
    }
  })

  it('eingeschränkte Rechte am Stück: kein Link, nichts gerendert oder angelegt', async () => {
    setVaultCipher(testVaultCipher)
    const { d, p } = setup()
    const id = addArtifact(d, p, 'Seite', 'html', 'index.html', { 'index.html': '<h1>x</h1><script>document.title="live"</script>' })
    const f = fakeEngine(p, { locked: [`design:${id}`] })
    let rendered = 0
    const svc = new LinkService(f.engine, d.repo, () => undefined, d.dataDir, async () => { rendered++; return null })
    await expect(svc.create(p, 7, art(id))).rejects.toThrow(/eingeschränkte Rechte/)
    expect(rendered).toBe(0)
    expect(f.calls).toEqual([])
    // Gegenprobe: ohne Sperre wird dieselbe Seite gerendert
    const open = new LinkService(fakeEngine(p).engine, d.repo, () => undefined, d.dataDir, async () => { rendered++; return null })
    await open.create(p, 7, art(id))
    expect(rendered).toBe(1)
  })
})
