// Ende-zu-Ende: Lese-Links mit Docs und Designs gegen den echten Server (server/dist/server.js, SQLite im Wegwerf-Ordner).
// Anlegen (Doc, Design, ganzes Projekt) → Rumpf öffnen → „Aus Link übernehmen“ (fremd gekennzeichnet).
// Mit Chromium (Playwright): Web-Ansicht zeigt Doc und Board, Skripte im Board laufen NICHT – mit eingebauter Gegenprobe
// (derselbe Inhalt ohne sandbox führt das Skript aus, die Probe erkennt Ausführung also wirklich).
// Chromium nur, wenn ALRAUNE_PLAYWRIGHT auf ein playwright-core zeigt (kein Paket dieses Repos); Bildschirmfotos nach
// ALRAUNE_SHOT_DIR, falls gesetzt. Ohne gebauten Server wird übersprungen.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openLink } from '@protocol'
import { SyncEngine } from '../src/main/sync/engine'
import { importLink, LINK_AUTHOR } from '../src/main/sync/link-import'
import { LinkService } from '../src/main/sync/links'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { designFilesFor, writeDesignFiles } from '../src/main/hub/design'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const WEB = join(__dirname, '..', 'server', 'web', 'dist', 'link.js')
const PORT = 50000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const EMAIL = 'link-docs@example.invalid'
const PW = process.env.ALRAUNE_PLAYWRIGHT
const SHOTS = process.env.ALRAUNE_SHOT_DIR

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()

/** 1×1-PNG (rot) als eigenes Bild des Boards */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

/**
 * Board mit Proben: Inline-Skript, Event-Handler und ein Skript aus demselben Origin (/l/assets/probe.js – liefert der Test
 * per Abfang). Jede Ausführung meldet sich mit einem Abruf von /probe-hit?… – den zählt der Test.
 */
const BOARD_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#f4efe6;font:28px/1.4 system-ui,sans-serif;color:#1d1d1f}
.hero{padding:56px 64px}.hero h1{margin:0 0 12px;font-size:64px;color:#2f6b4f}.card{display:inline-block;margin-top:24px;padding:18px 24px;border-radius:14px;background:#fff;box-shadow:0 2px 12px rgba(0,0,0,.08)}
img{width:96px;height:96px;display:block;margin-top:24px;border-radius:12px}
</style></head><body><div class="hero"><h1 id="titel">Startseite Kundenportal</h1><p>Willkommen zurück – Ihre Übersicht.</p>
<div class="card">Offene Anträge: 3</div><img id="logo" src="logo.png" alt="Logo"></div>
<script>fetch('/probe-hit?inline');document.title='PWNED'</script>
<img src="nicht-da.gif" onerror="fetch('/probe-hit?onerror')" alt="">
<script src="/l/assets/probe.js"></script>
</body></html>`

const DOC_MD = '# Lastenheft\n\nDas Portal zeigt **offene Anträge** und eine Liste:\n\n- Anmeldung\n- Übersicht\n\nSiehe /Users/test/geheim/plan.md'

async function codeFor(email: string, after: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Kein Anmeldecode im Server-Log')
}

/** Design wie aus der App: Ordner artifacts/<projekt>/<artefakt>/v1 mit Manifest, Boards und einem Bild neben dem Board */
function addDesign(d: Device, projectId: string, title: string): string {
  const { manifest, html } = designFilesFor(title, [
    { name: 'Startseite', html: BOARD_HTML, width: 1440, height: 900 },
    { name: 'Anmeldung', group: 'Konto', html: '<!doctype html><body style="font:32px sans-serif;padding:60px"><h1>Anmeldung</h1></body>', width: 1440, height: 900 }
  ])
  const artId = 'art_design' + Math.random().toString(36).slice(2, 8)
  const rel = join(projectId, artId, 'v1')
  const dir = join(d.dataDir, 'artifacts', rel)
  writeDesignFiles(dir, manifest, html)
  writeFileSync(join(dir, 'boards', 'logo.png'), PNG)
  d.repo.addArtifact({ id: artId, projectId, threadId: null, title, kind: 'html', path: join(rel, 'index.html') })
  return artId
}

function addDoc(d: Device, projectId: string, title: string, content: string): string {
  const id = 'doc_e2e' + Math.random().toString(36).slice(2, 8)
  const now = new Date().toISOString()
  d.repo.db.prepare('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)').run(id, projectId, title, content, now, now)
  return id
}

describe.skipIf(!existsSync(SERVER) || !existsSync(WEB))('Lese-Links mit Docs und Designs (echter Server)', () => {
  let a: { d: Device; e: SyncEngine; links: LinkService }
  beforeAll(async () => {
    setVaultCipher(testVaultCipher)
    proc = spawn(process.execPath, [SERVER], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(PORT), HOST: '127.0.0.1', SQLITE_PATH: join(root, 'server.db'), BLOB_DIR: join(root, 'blobs'), MAIL_MODE: 'log', RATE_LIMITS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    proc.stdout!.on('data', (b) => (log += b))
    proc.stderr!.on('data', (b) => (log += b))
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${URL_}/v1/info`).then((r) => r.ok).catch(() => false)) break
      await new Promise((r) => setTimeout(r, 100))
    }
    const d = makeDevice(root, 'anna')
    const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: 'Gerät Anna', emitStatus: () => undefined, emitApplied: () => undefined })
    a = { d, e, links: new LinkService(e, d.repo, () => undefined, d.dataDir) }
    await e.setStorage({ mode: 'server', url: URL_ })
    const at = log.length
    await e.requestCode(EMAIL)
    await e.verifyCode(await codeFor(EMAIL, at))
    const { words } = await e.createKey()
    await e.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
  }, 60_000)
  afterAll(() => {
    a?.e.stop()
    proc?.kill()
  })

  it('Doc, Design und ganzes Projekt: anlegen, öffnen, übernehmen (fremd), im Browser ohne Skriptausführung', async () => {
    const p = a.d.repo.createProject({ name: 'Kundenportal', path: join(root, 'p') })
    const t = a.d.repo.createThread({ projectId: p.id, title: 'Planung', harness: 'claude-code' })
    a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Wie sieht die Startseite aus?' })
    const docId = addDoc(a.d, p.id, 'Lastenheft', DOC_MD)
    const designId = addDesign(a.d, p.id, 'App-Design')

    // Auswahl im Dialog: Thread, Doc, Design
    expect(a.links.targets(p.id).map((o) => `${o.kind}:${o.title}`)).toEqual(['thread:Planung', 'doc:Lastenheft', 'design:App-Design'])

    const docLink = await a.links.create(p.id, 7, { kind: 'doc', id: docId })
    expect(docLink.target).toEqual({ kind: 'doc', id: docId, title: 'Lastenheft' })
    // Option „Skripte ausführen“ aus: hier wird geprüft, dass Board-Skripte nicht laufen (mit Option:
    // link-scripts-e2e.test.ts); mit Option (Standard) trägt das Design den Schalter
    const designLink = await a.links.create(p.id, 7, { kind: 'design', id: designId }, null, { scripts: false })
    const scripted = await a.links.create(p.id, 7, { kind: 'design', id: designId })
    const projectLink = await a.links.create(p.id, null, null, null, { scripts: false })
    expect(projectLink.target).toBeNull()

    const open = async (url: string) => {
      const [path, key] = url.split('#')
      const id = decodeURIComponent(path.split('/l/')[1])
      const body = ((await (await fetch(`${URL_}/v1/links/${encodeURIComponent(id)}/body`)).json()) as { body: string }).body
      return openLink(key, id, body)
    }
    const ds = await open(docLink.url!)
    expect(ds).toMatchObject({ scope: 'doc', title: 'Lastenheft', threads: [], docs: [{ id: docId, title: 'Lastenheft' }] })
    expect(ds.docs![0].markdown).toContain('Siehe plan.md')
    expect(JSON.stringify(ds)).not.toContain('/Users/test')
    const gs = await open(designLink.url!)
    expect(gs.scope).toBe('design')
    expect(gs.designs![0].scripts).toBeUndefined()
    expect((await open(scripted.url!)).designs![0].scripts).toBe(true)
    expect(gs.designs![0].boards.map((b) => b.name)).toEqual(['Startseite', 'Anmeldung'])
    expect(gs.designs![0].boards[0].html).toContain('src="data:image/png;base64,')
    const ps = await open(projectLink.url!)
    expect(ps.threads).toHaveLength(1)
    expect(ps.docs).toHaveLength(1)
    expect(ps.designs).toHaveLength(1)

    // Server sieht keinen Klartext
    const raw = readFileSync(join(root, 'server.db')).toString('latin1')
    for (const secret of ['Lastenheft', 'Startseite Kundenportal', 'offene Anträge']) expect(raw).not.toContain(secret)

    // Aus Link übernehmen: Doc und Design kommen mit, als fremd gekennzeichnet
    const b = makeDevice(root, 'ben')
    const r = await importLink(b.repo, b.dataDir, projectLink.url!, null)
    expect(r).toMatchObject({ status: 'imported', threads: 1, docs: 1, designs: 1 })
    if (r.status !== 'imported') throw new Error('nicht übernommen')
    const docRow = b.repo.db.prepare('SELECT d.title, d.content, v.author FROM hub_docs d JOIN hub_doc_versions v ON v.doc_id = d.id WHERE d.project_id = ?').get(r.projectId) as { title: string; content: string; author: string }
    expect(docRow).toMatchObject({ title: 'Lastenheft', author: LINK_AUTHOR })
    const art = b.repo.listArtifacts(r.projectId)[0]
    expect(art.title).toBe('App-Design')
    const meta = b.repo.db.prepare('SELECT source, origin_url FROM hub_artifact_meta WHERE artifact_id = ?').get(art.id) as { source: string; origin_url: string }
    expect(meta.source).toBe('link')
    expect(meta.origin_url).not.toContain('#')
    expect((b.repo.db.prepare('SELECT author FROM hub_artifact_versions WHERE artifact_id = ?').get(art.id) as { author: string }).author).toBe(LINK_AUTHOR)
    const dir = join(b.dataDir, 'artifacts', art.path, '..')
    expect(JSON.parse(readFileSync(join(dir, 'design.json'), 'utf8')).boards.map((x: { name: string }) => x.name)).toEqual(['Startseite', 'Anmeldung'])
    expect(readFileSync(join(dir, 'boards', 'startseite.html'), 'utf8')).toContain('Startseite Kundenportal')

    if (!PW) return
    await browserChecks(projectLink.url!, docLink.url!, designLink.url!)
  }, 120_000)
})

/** Chromium: Inhalte sichtbar, Board-Skripte laufen nicht, Gegenprobe ohne sandbox läuft */
async function browserChecks(projectUrl: string, docUrl: string, designUrl: string): Promise<void> {
  // playwright-core ist kein Paket dieses Repos: lose getypt
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { chromium } = createRequire(join(PW!, 'package.json'))(PW!) as { chromium: { launch: () => Promise<any> } }
  const browser = await chromium.launch()
  try {
    const ctx = await browser.newContext({ colorScheme: 'light', viewport: { width: 1180, height: 900 } })
    const page = await ctx.newPage()
    const hits: string[] = []
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await page.route('**/probe-hit**', (route: any) => {
      hits.push(new URL(route.request().url()).search)
      return route.fulfill({ status: 204, body: '' })
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await page.route('**/l/assets/probe.js', (route: any) =>
      route.fulfill({ status: 200, contentType: 'text/javascript', body: "fetch('/probe-hit?src')" })
    )
    const shot = async (name: string) => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: join(SHOTS, name), fullPage: true })
    }

    // Ganzes Projekt: Thread, Doc und Design
    await page.goto(projectUrl)
    await page.getByRole('heading', { name: 'Kundenportal', level: 1 }).waitFor()
    await page.getByText('Wie sieht die Startseite aus?').waitFor()
    await page.getByRole('heading', { name: 'Lastenheft' }).first().waitFor()
    await page.getByText('Übersicht', { exact: true }).waitFor()
    await page.getByRole('button', { name: /Startseite/ }).click()
    const frame = page.locator('.board-stage iframe')
    await frame.waitFor()
    // Board ist sichtbar gerendert (Text im Rahmen)
    await page.frameLocator('.board-stage iframe').getByText('Startseite Kundenportal').waitFor()
    await page.waitForTimeout(800)
    await shot('projekt-hell-desktop.png')
    // Kein Skript des Boards lief (weder inline, noch Event-Handler, noch Skript aus demselben Origin)
    expect(hits).toEqual([])
    expect(await page.title()).not.toBe('PWNED')
    // Attribute: leere sandbox-Liste, Inhalt nur per srcdoc
    // Seiten-Code als Text (die Node-Typen dieses Projekts kennen kein DOM)
    const attrs = await page.evaluate("(() => { const f = document.querySelector('.board-stage iframe'); return { sandbox: f.getAttribute('sandbox'), src: f.getAttribute('src'), srcdoc: (f.getAttribute('srcdoc') || '').length } })()")
    expect(attrs).toEqual({ sandbox: '', src: null, srcdoc: expect.any(Number) })
    expect(attrs.srcdoc).toBeGreaterThan(100)

    // Gegenprobe: derselbe Inhalt OHNE sandbox führt das Skript aus demselben Origin aus (Probe erkennt Ausführung)
    await page.evaluate("(() => { const f = document.createElement('iframe'); f.srcdoc = document.querySelector('.board-stage iframe').getAttribute('srcdoc'); document.body.append(f) })()")
    await expect.poll(() => hits.includes('?src'), { timeout: 5000 }).toBe(true)
    // Inline-Skript und Event-Handler blockt zusätzlich die vererbte CSP der Seite
    expect(hits.filter((h) => h !== '?src')).toEqual([])

    // Schmal (360 px), hell: Doc-Link und Design-Link
    await page.setViewportSize({ width: 360, height: 780 })
    hits.length = 0
    await page.goto(docUrl)
    await page.getByRole('heading', { name: 'Lastenheft', level: 1 }).waitFor()
    await page.getByText('Anmeldung', { exact: true }).waitFor()
    expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true)
    await shot('doc-hell-360.png')
    await page.goto('about:blank')
    await page.goto(designUrl)
    await page.getByRole('heading', { name: 'App-Design', level: 1 }).waitFor()
    await page.getByRole('button', { name: /Startseite/ }).click()
    await page.frameLocator('.board-stage iframe').getByText('Startseite Kundenportal').waitFor()
    await page.waitForTimeout(800)
    expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true)
    await shot('design-hell-360.png')
    expect(hits).toEqual([])
  } finally {
    await browser.close()
  }
}
