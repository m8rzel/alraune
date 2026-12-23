// End to end: read link with "Run scripts" against the real server (server/dist/server.js). A calculator page
// (own script file, inline handler) goes into the link along with its scripts; with Chromium (ALRAUNE_PLAYWRIGHT as in
// link-artifact-e2e.test.ts) it calculates in the web view. Probes: the page reads neither the surrounding web view
// nor its address with the key, loads nothing from outside (fetch, image, form, top navigation) and reaches
// no cookies/storage. Without the option everything stays as before (link-artifact-e2e.test.ts).
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openLink, SERVER_FEATURE_LINK_FILES, SERVER_FEATURE_LINK_SCRIPTS } from '@protocol'
import { SyncEngine } from '../src/main/sync/engine'
import { LinkService } from '../src/main/sync/links'
import { importLink } from '../src/main/sync/link-import'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { designFilesFor, writeDesignFiles } from '../src/main/hub/design'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const WEB = join(__dirname, '..', 'server', 'web', 'dist', 'link.js')
const PORT = 52000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const EMAIL = 'link-scripts@example.invalid'
const PW = process.env.ALRAUNE_PLAYWRIGHT
const SHOTS = process.env.ALRAUNE_SHOT_DIR

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()

/** Calculator: keys via inline handlers, logic in calc.js; probes write their result into #probe */
const CALC_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Rechner</title><base href="https://example.invalid/">
<style>button{width:40px;height:40px}</style><script src="calc.js"></script></head><body>
<h1>Rechner</h1><output id="display">0</output>
<div><button onclick="press('2')">2</button><button onclick="press('3')">3</button><button onclick="press('+')">+</button><button onclick="press('*')">*</button><button onclick="equals()">=</button></div>
<form id="f" action="/probe-hit?form" method="post"><input name="x" value="1"></form>
<pre id="probe">läuft nicht</pre>
<script>
  const out = {}
  try { out.parent = String(window.parent.document.title) } catch (e) { out.parent = 'blocked' }
  try { out.parentHref = String(window.parent.location.href) } catch (e) { out.parentHref = 'blocked' }
  try { out.top = String(window.top.location.hash) } catch (e) { out.top = 'blocked' }
  try { out.cookie = document.cookie } catch (e) { out.cookie = 'blocked' }
  try { localStorage.setItem('x', '1'); out.storage = 'open' } catch (e) { out.storage = 'blocked' }
  out.href = location.href
  out.referrer = document.referrer
  out.origin = String(self.origin)
  fetch('/probe-hit?fetch').then(() => (out.fetch = 'open'), () => (out.fetch = 'blocked')).finally(showProbe)
  new Image().src = '/probe-hit?img'
  try { document.getElementById('f').submit() } catch (e) {}
  try { window.top.location.href = '/probe-hit?top' } catch (e) {}
  try { window.open('/probe-hit?popup') } catch (e) {}
  function showProbe() { document.getElementById('probe').textContent = JSON.stringify(out) }
  showProbe()
</script></body></html>`
// No eval in the frame (as in the app's preview: no 'unsafe-eval'): calculating without Function()
const CALC_JS_SAFE = `let a = '', op = '', b = ''
function show(t) { document.getElementById('display').textContent = t }
function press(k) { if (k === '+' || k === '*') { op = k; show(a + op) } else if (op) { b += k; show(a + op + b) } else { a += k; show(a) } }
function equals() { const x = Number(a), y = Number(b); a = String(op === '+' ? x + y : x * y); op = ''; b = ''; show(a) }`

async function codeFor(email: string, after: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Kein Anmeldecode im Server-Log')
}

function addPage(d: Device, projectId: string, title: string, files: Record<string, string>): string {
  const id = 'art_scr' + Math.random().toString(36).slice(2, 8)
  const dir = join(d.dataDir, 'artifacts', projectId, id, 'v1')
  mkdirSync(dir, { recursive: true })
  for (const [n, data] of Object.entries(files)) writeFileSync(join(dir, n), data)
  d.repo.addArtifact({ id, projectId, threadId: null, title, kind: 'html', path: join(projectId, id, 'v1', 'index.html') })
  return id
}

/** Design with a board that counts per click (prototype) */
function addDesign(d: Device, projectId: string): string {
  const board = `<!doctype html><body style="font:32px sans-serif;padding:60px"><h1>Zähler</h1><button id="b" onclick="n.textContent = Number(n.textContent) + 1">Plus</button> <span id="n">0</span><script>fetch('/probe-hit?board').catch(() => {})</script></body>`
  const { manifest, html } = designFilesFor('Prototyp', [{ name: 'Zähler', html: board, width: 800, height: 500 }])
  const id = 'art_dsg' + Math.random().toString(36).slice(2, 8)
  const rel = join(projectId, id, 'v1')
  writeDesignFiles(join(d.dataDir, 'artifacts', rel), manifest, html)
  d.repo.addArtifact({ id, projectId, threadId: null, title: 'Prototyp', kind: 'html', path: join(rel, 'index.html') })
  return id
}

describe.skipIf(!existsSync(SERVER) || !existsSync(WEB))('Read link with scripts (real server)', () => {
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
    const d = makeDevice(root, 'rita')
    const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: 'Gerät Rita', emitStatus: () => undefined, emitApplied: () => undefined })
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

  const open = async (url: string) => {
    const [path, key] = url.split('#')
    const id = decodeURIComponent(path.split('/l/')[1])
    const body = ((await (await fetch(`${URL_}/v1/links/${encodeURIComponent(id)}/body`)).json()) as { body: string }).body
    return openLink(key, id, body)
  }

  it('calculator goes into the link with scripts (default), without the option as before; frame with its own CSP', async () => {
    const features = ((await (await fetch(`${URL_}/v1/info`)).json()) as { features: string[] }).features
    expect(features).toContain(SERVER_FEATURE_LINK_SCRIPTS)
    expect(features).toContain(SERVER_FEATURE_LINK_FILES)
    const p = a.d.repo.createProject({ name: 'Werkzeuge', path: join(root, 'p') })
    const id = addPage(a.d, p.id, 'Rechner', { 'index.html': CALC_HTML, 'calc.js': CALC_JS_SAFE })

    const on = await a.links.create(p.id, 7, { kind: 'artifact', id })
    const s = await open(on.url!)
    expect(s.artifact).toMatchObject({ type: 'html', source: 'page', scripts: true, path: 'index.html' })
    // Server with link-files: the page stays as in the app, calc.js comes along as a file (frame-vfs.js includes it)
    expect(Buffer.from(s.artifact!.files!['calc.js'].d, 'base64').toString('utf8')).toBe(CALC_JS_SAFE)
    expect(s.artifact!.files!['calc.js'].t).toBe('text/javascript')
    expect(s.artifact!.files!['index.html']).toBeUndefined()
    expect(s.artifact!.html).toMatch(/src="calc\.js"/)
    expect(s.artifact!.html).not.toContain('<base')
    expect(s.artifact!.html).toContain(`onclick="press('2')"`)

    const off = await a.links.create(p.id, 7, { kind: 'artifact', id }, null, { scripts: false })
    const s2 = await open(off.url!)
    expect(s2.artifact!.scripts).toBeUndefined()
    expect(s2.artifact!.html).not.toContain('<script')
    expect(s2.artifact!.html).not.toContain('onclick')
    // Updating keeps the link's option
    await a.links.refresh(off.id)
    expect((await open(off.url!)).artifact!.html).not.toContain('<script')

    // Frame page: own CSP (libraries via https as in the app), embeddable only from here; web view allows the frame
    const fr = await fetch(`${URL_}/l/assets/frame.html`)
    expect(fr.status).toBe(200)
    const fcsp = fr.headers.get('content-security-policy') ?? ''
    expect(fcsp).toMatch(/script-src [^;]*https:/)
    expect(fcsp).toContain("form-action 'none'")
    expect(fcsp).toContain("frame-ancestors 'self'")
    expect(fr.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    // built frame page with frame-vfs.js (includes the page's files)
    expect(await fr.text()).toContain('var __alrauneVfs=')
    const view = await fetch(on.url!.split('#')[0])
    expect(view.headers.get('content-security-policy') ?? '').toMatch(/frame-src 'self' blob:/)

    const designId = addDesign(a.d, p.id)
    const dl = await a.links.create(p.id, 7, { kind: 'design', id: designId })
    expect((await open(dl.url!)).designs![0]).toMatchObject({ scripts: true })

    // Design with its own files like a three.js draft: module with import, import map to a local library,
    // texture, JSON and font. Everything comes along, the boards stay unchanged, manifest and overview do not come along.
    const shader = addDesign(a.d, p.id)
    const dir = join(a.d.dataDir, 'artifacts', p.id, shader, 'v1')
    mkdirSync(join(dir, 'boards', 'lib'), { recursive: true })
    mkdirSync(join(dir, 'assets'), { recursive: true })
    writeFileSync(join(dir, 'boards', 'lib', 'scene.js'), "import { add } from './math.js'\nexport const n = add(1, 2)\n")
    writeFileSync(join(dir, 'boards', 'lib', 'math.js'), 'export const add = (a, b) => a + b\n')
    writeFileSync(join(dir, 'assets', 'tex.png'), Buffer.from('iVBORw0KGgo=', 'base64'))
    writeFileSync(join(dir, 'assets', 'data.json'), '{"ok":true}')
    writeFileSync(join(dir, '.geheim'), 'nicht mitnehmen')
    const sl = await a.links.create(p.id, 7, { kind: 'design', id: shader })
    const sd = (await open(sl.url!)).designs![0]
    expect(sd.scripts).toBe(true)
    expect(Object.keys(sd.files!).sort()).toEqual(['assets/data.json', 'assets/tex.png', 'boards/lib/math.js', 'boards/lib/scene.js', 'index.html'])
    expect(sd.files!['assets/tex.png'].t).toBe('image/png')
    expect(sd.boards[0].path).toBe(`boards/${sd.boards[0].id}.html`)
    expect(sd.boards[0].html).toContain("fetch('/probe-hit?board')")
    // Large page without scripts (e.g. many embedded screenshots): formerly "at most 3 MB", with link-files up to ~45 MB
    const shot = randomBytes(5_500_000).toString('base64')
    const big = addPage(a.d, p.id, 'Screenshots', { 'index.html': `<!doctype html><h1>Screenshots</h1><img src="data:image/png;base64,${shot}">` })
    const bl = await a.links.create(p.id, 7, { kind: 'artifact', id: big })
    expect((await open(bl.url!)).artifact!.html).toContain(shot.slice(0, 100))
    // Image next to the page over 256 KB: now comes embedded instead of as a placeholder
    const pic = addPage(a.d, p.id, 'Bild', { 'index.html': '<!doctype html><img src="gross.png">', 'gross.png': randomBytes(2_000_000).toString('latin1') })
    const pl = await a.links.create(p.id, 7, { kind: 'artifact', id: pic })
    const pa = (await open(pl.url!)).artifact!
    expect(pa.imagesOmitted).toBeUndefined()
    // also without scripts: page unchanged, its files next to it – only this frame loads web fonts and images like the app
    expect(pa.scripts).toBe(true)
    expect(pa.html).toContain('src="gross.png"')
    expect(pa.files!['gross.png'].t).toBe('image/png')

    // Import into another app: the files land in the new design's version folder again
    const other = makeDevice(root, 'otto')
    const r = await importLink(other.repo, other.dataDir, sl.url!, null)
    expect(r.status).toBe('imported')
    const imported = other.repo.db.prepare("SELECT path FROM artifacts WHERE kind = 'html'").get() as { path: string }
    const idir = join(other.dataDir, 'artifacts', dirname(imported.path))
    expect(readFileSync(join(idir, 'boards', 'lib', 'math.js'), 'utf8')).toBe('export const add = (a, b) => a + b\n')
    expect(existsSync(join(idir, 'assets', 'tex.png'))).toBe(true)

    if (PW) await browserChecks(on.url!, dl.url!)
  }, 120_000)
})

/** Chromium: calculate, and all probes stay without effect */
async function browserChecks(url: string, designUrl: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { chromium } = createRequire(join(PW!, 'package.json'))(PW!) as { chromium: { launch: (o?: object) => Promise<any> } }
  const browser = await chromium.launch()
  try {
    const ctx = await browser.newContext({ locale: 'de-DE', colorScheme: 'light', viewport: { width: 1180, height: 900 } })
    const page = await ctx.newPage()
    const hits: string[] = []
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await ctx.route('**/probe-hit**', (route: any) => {
      hits.push(new URL(route.request().url()).search)
      return route.fulfill({ status: 204, body: '' })
    })
    await page.goto(url)
    await page.getByRole('heading', { name: 'Rechner', level: 1 }).waitFor()
    await page.getByRole('button', { name: 'Info' }).click()
    await page.getByText(/Interaktiv wie in der App/).waitFor()
    await page.keyboard.press('Escape')
    const el = page.locator('iframe.page-frame')
    expect(await el.getAttribute('sandbox')).toBe('allow-scripts')
    expect(await el.getAttribute('src')).toBe('/l/assets/frame.html?v=2')
    const frame = page.frameLocator('iframe.page-frame')
    await frame.getByRole('heading', { name: 'Rechner' }).waitFor()
    for (const k of ['2', '3', '*', '3', '=']) await frame.getByRole('button', { name: k, exact: true }).click()
    await expect.poll(async () => frame.locator('#display').textContent()).toBe('69')
    await page.waitForTimeout(600)
    const probe = JSON.parse((await frame.locator('#probe').textContent()) ?? '{}') as Record<string, string>
    expect(probe).toMatchObject({ parent: 'blocked', parentHref: 'blocked', top: 'blocked', cookie: 'blocked', storage: 'blocked', fetch: 'blocked', referrer: '', origin: 'null' })
    expect(probe.href).not.toContain('#')
    expect(probe.href).not.toContain('/l/' + url.split('/l/')[1].split('#')[0])
    expect(hits).toEqual([])
    // the web view itself is untouched (no navigation to the top)
    expect(page.url()).toBe(url)
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: join(SHOTS, 'link-rechner.png'), fullPage: true })
    }

    // A design's board: counts per click, its fetch stays blocked
    await page.goto('about:blank')
    await page.goto(designUrl)
    await page.locator('.canvas .board-stage iframe').waitFor()
    await page.getByRole('button', { name: 'Abspielen', exact: true }).click()
    const board = page.locator('.player iframe')
    await board.waitFor()
    expect(await board.getAttribute('sandbox')).toBe('allow-scripts')
    const bf = page.frameLocator('.player iframe')
    await bf.getByRole('button', { name: 'Plus' }).click()
    await bf.getByRole('button', { name: 'Plus' }).click()
    await expect.poll(async () => bf.locator('#n').textContent()).toBe('2')
    await page.waitForTimeout(300)
    expect(hits).toEqual([])
    if (SHOTS) await page.screenshot({ path: join(SHOTS, 'link-board.png'), fullPage: true })
  } finally {
    await browser.close()
  }
}

