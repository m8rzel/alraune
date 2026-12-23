// End to end: read links to individual artifacts against the real server (server/dist/server.js, SQLite in a throwaway folder).
// Create (page, PDF, image), "link follows the latest version" (new version → same address, new content; without a
// change no upload), rejection on servers without the capability. With Chromium (ALRAUNE_PLAYWRIGHT as in
// link-docs-e2e.test.ts): page in the frame without script execution, notice about the state, PDF in the frame, image, download.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openLink, SERVER_FEATURE_ARTIFACT_LINKS } from '@protocol'
import { SyncEngine } from '../src/main/sync/engine'
import { LinkService } from '../src/main/sync/links'
import { SERIALIZE_PAGE, SNAPSHOT_RESPONDER } from '../src/main/runtime/page-snapshot'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const WEB = join(__dirname, '..', 'server', 'web', 'dist', 'link.js')
const PORT = 51000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const EMAIL = 'link-artifact@example.invalid'
const PW = process.env.ALRAUNE_PLAYWRIGHT
const SHOTS = process.env.ALRAUNE_SHOT_DIR

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')

/** Smallest valid PDF with one page and the text "Angebot 2026" */
function tinyPdf(): Buffer {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  const stream = 'BT /F1 24 Tf 40 100 Td (Angebot 2026) Tj ET'
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** Page with probes: inline script and handler report via /probe-hit – if they run, the test counts them */
const PAGE_V1 = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body>
<h1 id="titel">Sprint-Tickets</h1><p class="n">Offen: 3</p><img src="logo.png" alt="Logo" width="48" height="48">
<script>fetch('/probe-hit?inline');document.title='PWNED'</script><img src="nicht-da.gif" onerror="fetch('/probe-hit?onerror')" alt="">
</body></html>`

async function codeFor(email: string, after: number): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = [...log.slice(after).matchAll(new RegExp(`Sign-in code for ${email.replace(/\./g, '\\.')}: (\\d{6,10})`, 'g'))].pop()
    if (m) return m[1]
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('Kein Anmeldecode im Server-Log')
}

function addArtifact(d: Device, projectId: string, title: string, kind: string, name: string, files: Record<string, string | Buffer>): string {
  const id = 'art_e2e' + Math.random().toString(36).slice(2, 8)
  writeVersion(d, projectId, id, 1, files)
  d.repo.addArtifact({ id, projectId, threadId: null, title, kind: kind as never, path: join(projectId, id, 'v1', name) })
  return id
}

function writeVersion(d: Device, projectId: string, id: string, v: number, files: Record<string, string | Buffer>): void {
  const dir = join(d.dataDir, 'artifacts', projectId, id, `v${v}`)
  mkdirSync(dir, { recursive: true })
  for (const [n, data] of Object.entries(files)) writeFileSync(join(dir, n), data)
}

describe.skipIf(!existsSync(SERVER) || !existsSync(WEB))('Read links to individual artifacts (real server)', () => {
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

  const open = async (url: string) => {
    const [path, key] = url.split('#')
    const id = decodeURIComponent(path.split('/l/')[1])
    const body = ((await (await fetch(`${URL_}/v1/links/${encodeURIComponent(id)}/body`)).json()) as { body: string }).body
    return openLink(key, id, body)
  }

  it('page, PDF and image: only the artifact; a following link picks up new versions under the same address', async () => {
    expect(((await (await fetch(`${URL_}/v1/info`)).json()) as { features: string[] }).features).toContain(SERVER_FEATURE_ARTIFACT_LINKS)
    const p = a.d.repo.createProject({ name: 'Sprint', path: join(root, 'p') })
    const t = a.d.repo.createThread({ projectId: p.id, title: 'Intern', harness: 'claude-code' })
    a.d.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Interne Notiz' })
    const pageId = addArtifact(a.d, p.id, 'Sprint-Tickets', 'html', 'index.html', { 'index.html': PAGE_V1, 'style.css': 'h1{color:#2f6b4f}', 'logo.png': PNG })
    const pdfId = addArtifact(a.d, p.id, 'Angebot', 'file', 'angebot.pdf', { 'angebot.pdf': tinyPdf() })
    const imgId = addArtifact(a.d, p.id, 'Logo', 'image', 'logo.png', { 'logo.png': PNG })

    // Option "Run scripts" off: page without scripts as before (with scripts: link-scripts-e2e.test.ts)
    const pageLink = await a.links.create(p.id, 7, { kind: 'artifact', id: pageId }, null, { follow: true, scripts: false })
    expect(pageLink).toMatchObject({ target: { kind: 'artifact', id: pageId, title: 'Sprint-Tickets' }, follow: true })
    const pdfLink = await a.links.create(p.id, 7, { kind: 'artifact', id: pdfId })
    const imgLink = await a.links.create(p.id, null, { kind: 'artifact', id: imgId })
    expect(pdfLink.follow).toBe(false)

    const s1 = await open(pageLink.url!)
    expect(s1).toMatchObject({ scope: 'artifact', title: 'Sprint-Tickets', threads: [], artifact: { type: 'html', source: 'source' } })
    expect(JSON.stringify(s1)).not.toContain('Interne Notiz')
    expect(s1.artifact!.html).toContain('Offen: 3')
    expect(s1.artifact!.html).not.toContain('<script')
    expect((await open(pdfLink.url!)).artifact).toMatchObject({ type: 'pdf', mime: 'application/pdf' })
    expect((await open(imgLink.url!)).artifact).toMatchObject({ type: 'image', mime: 'image/png' })

    // without a new version: nothing to upload
    const before = (await a.e.http().req<{ id: string; updatedAt: string }[]>('GET', '/v1/links')).find((l) => l.id === pageLink.id)!.updatedAt
    await a.links.followChanges()
    expect((await a.e.http().req<{ id: string; updatedAt: string }[]>('GET', '/v1/links')).find((l) => l.id === pageLink.id)!.updatedAt).toBe(before)

    // new version: same address, new content; the non-following PDF link stays
    writeVersion(a.d, p.id, pageId, 2, { 'index.html': PAGE_V1.replace('Offen: 3', 'Offen: 5'), 'style.css': 'h1{color:#2f6b4f}', 'logo.png': PNG })
    a.d.repo.db.prepare('UPDATE artifacts SET version = 2, path = ? WHERE id = ?').run(join(p.id, pageId, 'v2', 'index.html'), pageId)
    await new Promise((r) => setTimeout(r, 20))
    await a.links.followChanges()
    const s2 = await open(pageLink.url!)
    expect(s2.artifact!.html).toContain('Offen: 5')

    // captured state from the preview when updating
    const r = await a.links.refresh(pageLink.id, { html: '<h1>Sprint-Tickets</h1><p class="n">Offen: 7 (live)</p><script>x()</script>', at: '2026-12-21T09:15:00.000Z' })
    expect(r.url).toBe(pageLink.url)
    const s3 = await open(pageLink.url!)
    expect(s3.artifact).toMatchObject({ source: 'rendered', renderedAt: '2026-12-21T09:15:00.000Z' })
    expect(s3.artifact!.html).toBe('<h1>Sprint-Tickets</h1><p class="n">Offen: 7 (live)</p>')

    if (!PW) return
    await browserChecks(s2 && pageLink.url!, pdfLink.url!, imgLink.url!)
  }, 120_000)

  it('server without the capability: clear message, nothing created', async () => {
    const p = a.d.repo.createProject({ name: 'Alt', path: join(root, 'alt') })
    const id = addArtifact(a.d, p.id, 'Seite', 'html', 'index.html', { 'index.html': '<h1>x</h1>' })
    const old = Object.assign(Object.create(Object.getPrototypeOf(a.e)), a.e, { serverFeature: async () => false }) as SyncEngine
    const links = new LinkService(old, a.d.repo, () => undefined, a.d.dataDir)
    const count = (await a.e.http().req<unknown[]>('GET', '/v1/links')).length
    await expect(links.create(p.id, 7, { kind: 'artifact', id })).rejects.toThrow(/kennt Lese-Links auf einzelne Seiten, Dateien und Bilder noch nicht/)
    expect((await a.e.http().req<unknown[]>('GET', '/v1/links')).length).toBe(count)
  })
})

describe.skipIf(!PW)('Capturing a page\'s state (Chromium)', () => {
  it('inputs, canvas, CSSOM styles; response only to the parent window with a matching ID', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { chromium } = createRequire(join(PW!, 'package.json'))(PW!) as { chromium: { launch: () => Promise<any> } }
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage()
      await page.setContent(`<!doctype html><html><head><style id="s"></style></head><body>
        <input id="i"><input id="c" type="checkbox"><textarea id="t"></textarea><canvas id="cv" width="4" height="4"></canvas>
        <div id="out"></div><script>
          document.getElementById('i').value = 'getippt'; document.getElementById('c').checked = true; document.getElementById('t').value = 'Notiz'
          document.getElementById('cv').getContext('2d').fillRect(0, 0, 4, 4)
          document.getElementById('s').sheet.insertRule('#out { color: rgb(1, 2, 3); }')
          document.getElementById('out').textContent = '42 Tickets'
        </script></body></html>`)
      const html = (await page.evaluate(SERIALIZE_PAGE)) as string
      expect(html).toContain('value="getippt"')
      expect(html).toMatch(/id="c"[^>]*checked|checked[^>]*id="c"/)
      expect(html).toContain('>Notiz</textarea>')
      expect(html).toContain('<img src="data:image/png;base64,')
      expect(html).toContain('#out { color: rgb(1, 2, 3); }')
      expect(html).toContain('42 Tickets')
      expect(html).not.toContain('<script')

      // Preview frame without same-origin: request → response with the same ID
      await page.setContent(`<!doctype html><body><iframe id="f" sandbox="allow-scripts" srcdoc="${`<p id=x>Live-Stand</p><script>${SNAPSHOT_RESPONDER}<\/script>`.replace(/"/g, '&quot;')}"></iframe></body>`)
      await page.waitForTimeout(300)
      // evaluated as text: the tests have no DOM types
      const reply = (await page.evaluate(`new Promise((resolve) => {
        const f = document.getElementById('f')
        window.addEventListener('message', (e) => e.source === f.contentWindow && resolve(e.data))
        f.contentWindow.postMessage({ __ls: 1, type: 'snapshot-request', nonce: 'n1' }, '*')
        setTimeout(() => resolve(null), 2000)
      })`)) as { type: string; nonce: string; html: string } | null
      expect(reply).toMatchObject({ type: 'snapshot', nonce: 'n1' })
      expect(reply!.html).toContain('Live-Stand')
    } finally {
      await browser.close()
    }
  })
})

/** Chromium: page in the frame without scripts (with notice), PDF in the blob: frame, image, download button */
async function browserChecks(pageUrl: string, pdfUrl: string, imgUrl: string): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { chromium } = createRequire(join(PW!, 'package.json'))(PW!) as { chromium: { launch: (o?: object) => Promise<any> } }
  // ALRAUNE_PW_CHANNEL=chromium: full Chromium (new headless mode) with PDF viewer; the headless shell has none
  const browser = await chromium.launch(process.env.ALRAUNE_PW_CHANNEL ? { channel: process.env.ALRAUNE_PW_CHANNEL } : undefined)
  try {
    const ctx = await browser.newContext({ locale: 'de-DE', colorScheme: 'light', viewport: { width: 1180, height: 900 } })
    const page = await ctx.newPage()
    const hits: string[] = []
    const errors: string[] = []
    const csp: string[] = []
    page.on('console', (m: { text: () => string }) => /Content Security Policy/i.test(m.text()) && csp.push(m.text()))
    page.on('pageerror', (e: Error) => errors.push(e.message))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await page.route('**/probe-hit**', (route: any) => {
      hits.push(new URL(route.request().url()).search)
      return route.fulfill({ status: 204, body: '' })
    })
    const shot = async (name: string) => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      await page.screenshot({ path: join(SHOTS, name), fullPage: true })
    }

    await page.goto(pageUrl)
    await page.getByRole('heading', { name: 'Sprint-Tickets', level: 1 }).waitFor()
    await page.getByRole('button', { name: 'Info' }).click()
    await page.getByText('Geteilte Seite').waitFor()
    await page.getByText(/Stand von .* – so, wie die Seite in Alraune aussah/).waitFor()
    const frame = page.frameLocator('iframe.page-frame')
    await frame.getByText('Offen: 7 (live)').waitFor()
    expect(await page.locator('iframe.page-frame').getAttribute('sandbox')).toBe('')
    await page.waitForTimeout(400)
    expect(hits).toEqual([])
    expect(await page.title()).not.toBe('PWNED')
    expect(await page.getByText('In Alraune übernehmen').count()).toBe(0)
    await shot('artefakt-seite.png')

    await page.goto('about:blank')
    await page.goto(pdfUrl)
    await page.getByText('Geteiltes PDF').waitFor()
    const src = await page.locator('iframe.pdf-frame').getAttribute('src')
    expect(src).toMatch(/^blob:/)
    expect(await page.getByRole('link', { name: 'Herunterladen' }).getAttribute('download')).toBe('angebot.pdf')
    await page.waitForTimeout(1500)
    await shot('artefakt-pdf.png')
    // the PDF frame is not blocked by the CSP
    expect(csp).toEqual([])

    await page.goto('about:blank')
    await page.goto(imgUrl)
    await page.getByText('Geteiltes Bild').waitFor()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ok = await page.locator('img.artifact-image').evaluate((img: any) => img.complete && img.naturalWidth === 1)
    expect(ok).toBe(true)
    await shot('artefakt-bild.png')
    expect(errors).toEqual([])
  } finally {
    await browser.close()
  }
}
