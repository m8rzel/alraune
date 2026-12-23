// End to end: a shared design looks in the link like in the app (server/web/design-view.js) – canvas with all boards at
// their positions plus notes, groups, zooming, playing with links between boards, slides, whiteboard, a page filling the window.
// With Chromium (ALRAUNE_PLAYWRIGHT as in link-artifact-e2e.test.ts); ALRAUNE_SHOT_DIR saves screenshots.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DesignMode, DesignNote } from '../src/shared/api/hub'
import { SyncEngine } from '../src/main/sync/engine'
import { LinkService } from '../src/main/sync/links'
import { setVaultCipher, testVaultCipher } from '../src/main/sync/vault'
import { designFilesFor, writeDesignFiles } from '../src/main/hub/design'
import { makeDevice, tempRoot, type Device } from './handoff-fixture'

const SERVER = join(__dirname, '..', 'server', 'dist', 'server.js')
const WEB = join(__dirname, '..', 'server', 'web', 'dist', 'link.js')
const PORT = 53000 + Math.floor(Math.random() * 1000)
const URL_ = `http://127.0.0.1:${PORT}`
const EMAIL = 'link-view@example.invalid'
const PW = process.env.ALRAUNE_PLAYWRIGHT
const SHOTS = process.env.ALRAUNE_SHOT_DIR

let proc: ChildProcess | null = null
let log = ''
const root = tempRoot()

/** Board without scripts: stylesheet and image next to it, font from the network */
const board = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="https://fonts.example.test/inter.css"><link rel="stylesheet" href="../assets/app.css"></head><body><header>${title}</header><main>${body}</main></body></html>`
const APP_CSS = `body{margin:0;font:22px/1.5 system-ui,sans-serif;background:#f6f3ec url(dots.svg)}header{padding:36px 48px;background:#1f6f54;color:#fff;font-size:40px;font-weight:700}main{padding:48px}.card{background:#fff;border-radius:16px;padding:28px;margin-bottom:20px;box-shadow:0 2px 12px rgba(0,0,0,.08)}`
const DOTS = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="2" cy="2" r="1.5" fill="#d9d2c2"/></svg>'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const style = (e: any, k: string): string => (globalThis as any).getComputedStyle(e)[k]

const note = (n: Partial<DesignNote> & Pick<DesignNote, 'id' | 'kind' | 'x' | 'y' | 'width'>): DesignNote => ({ group: null, text: '', ...n })

function addDesign(d: Device, projectId: string, title: string, inputs: { name: string; html: string; width: number; height: number; group?: string }[], opt: { mode?: DesignMode; notes?: DesignNote[]; boards?: Record<string, object> } = {}): string {
  const { manifest, html } = designFilesFor(title, inputs, opt.mode, opt.notes)
  if (opt.notes) manifest.notes = opt.notes
  for (const b of manifest.boards) Object.assign(b, opt.boards?.[b.name])
  const id = 'art_view' + Math.random().toString(36).slice(2, 8)
  const rel = join(projectId, id, 'v1')
  const dir = join(d.dataDir, 'artifacts', rel)
  writeDesignFiles(dir, manifest, html)
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'assets', 'app.css'), APP_CSS)
  writeFileSync(join(dir, 'assets', 'dots.svg'), DOTS)
  d.repo.addArtifact({ id, projectId, threadId: null, title, kind: 'html', path: join(rel, 'index.html') })
  return id
}

describe.skipIf(!PW || !existsSync(SERVER) || !existsSync(WEB))('Shared design as in the app (real server, Chromium)', () => {
  let a: { d: Device; e: SyncEngine; links: LinkService }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let browser: any
  let projectId: string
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
    const d = makeDevice(root, 'vera')
    const e = new SyncEngine({ repo: d.repo, dataDir: d.dataDir, deviceName: 'Gerät Vera', emitStatus: () => undefined, emitApplied: () => undefined })
    a = { d, e, links: new LinkService(e, d.repo, () => undefined, d.dataDir) }
    await e.setStorage({ mode: 'server', url: URL_ })
    await e.requestCode(EMAIL)
    let code = ''
    for (let i = 0; i < 50 && !code; i++) {
      code = /Sign-in code for link-view@example\.invalid: (\d{6,10})/.exec(log)?.[1] ?? ''
      if (!code) await new Promise((r) => setTimeout(r, 100))
    }
    await e.verifyCode(code)
    const { words } = await e.createKey()
    await e.confirmKey({ 0: words[0], 5: words[5], 9: words[9] })
    projectId = d.repo.createProject({ name: 'Kundenportal', path: join(root, 'p') }).id
    const { chromium } = createRequire(join(PW!, 'package.json'))(PW!)
    browser = await chromium.launch()
  }, 60_000)
  afterAll(async () => {
    await browser?.close()
    a?.e.stop()
    proc?.kill()
  })

  const show = async (id: string, viewport = { width: 1440, height: 900 }, extra = {}) => {
    const link = await a.links.create(projectId, 7, { kind: 'design', id })
    const ctx = await browser.newContext({ locale: 'de-DE', colorScheme: 'light', viewport, ...extra })
    const page = await ctx.newPage()
    const fonts: string[] = []
    const errors: string[] = []
    page.on('pageerror', (e: Error) => errors.push(e.message))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await ctx.route('https://fonts.example.test/**', (r: any) => {
      fonts.push(r.request().url())
      return r.fulfill({ contentType: 'text/css', headers: { 'access-control-allow-origin': '*' }, body: 'header{letter-spacing:3px}' })
    })
    await page.goto(link.url!)
    await page.locator('body.viewer').waitFor()
    const shot = async (name: string) => {
      if (!SHOTS) return
      mkdirSync(SHOTS, { recursive: true })
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(SHOTS, name) })
    }
    return { page, ctx, fonts, errors, shot }
  }

  it('canvas: all boards at their place, notes, styles and web fonts, groups, zoom, play with links', async () => {
    const id = addDesign(
      a.d,
      projectId,
      'App-Design',
      [
        { name: 'Startseite', html: board('Startseite', '<div class="card">Offene Anträge: 3</div><a href="login.html">Zum Login</a>'), width: 1200, height: 800 },
        { name: 'Login', html: board('Login', '<div class="card">E-Mail und Passwort</div>'), width: 390, height: 800 },
        { name: 'Konto', group: 'Einstellungen', html: board('Konto', '<button onclick="this.textContent = \'geklickt\'">Speichern</button>'), width: 900, height: 600 }
      ],
      {
        boards: { Startseite: { x: 0, y: 0, interactive: true }, Login: { x: 1300, y: 150 } },
        notes: [
          note({ id: 'h', kind: 'heading', text: 'Kundenportal', x: 0, y: -160, width: 700 }),
          note({ id: 'n', kind: 'note', text: 'Login mit Passkey ergänzen', x: 1780, y: 200, width: 240, color: 'blue' }),
          note({ id: 's', kind: 'shape', shape: 'arrow', x: 1210, y: 400, width: 80, height: 10, points: [0, 5, 80, 5] })
        ]
      }
    )
    const { page, fonts, errors, shot } = await show(id)
    await page.getByRole('heading', { name: 'App-Design', level: 1 }).waitFor()
    // both boards of the canvas are visible without a click, the one of the other group is not
    expect(await page.locator('.cv-board').count()).toBe(2)
    const start = page.frameLocator('.cv-board:nth-of-type(1) iframe')
    await start.getByText('Offene Anträge: 3').waitFor()
    // stylesheet from the version folder and from the network
    expect(await start.locator('header').evaluate(style, 'backgroundColor')).toBe('rgb(31, 111, 84)')
    await expect.poll(() => start.locator('header').evaluate(style, 'letterSpacing')).toBe('3px')
    expect(fonts.length).toBeGreaterThan(0)
    // same geometry as in design.json, everything within the window
    const box = async (sel: string) => (await page.locator(sel).boundingBox()) as { x: number; y: number; width: number; height: number }
    const s = await box('.cv-board:nth-of-type(1) .board-stage')
    const l = await box('.cv-board:nth-of-type(2) .board-stage')
    const z = s.width / 1200
    expect((l.x - s.x) / z).toBeCloseTo(1300, 0)
    expect((l.y - s.y) / z).toBeCloseTo(150, 0)
    expect(l.width / z).toBeCloseTo(390, 0)
    const n = await box('.cv-note')
    expect((n.x - s.x) / z).toBeCloseTo(1780, 0)
    expect(n.x + n.width).toBeLessThanOrEqual(1440)
    expect(await page.locator('.cv-note').evaluate(style, 'backgroundColor')).toBe('rgb(207, 227, 255)')
    expect(await page.locator('.cv-heading').textContent()).toBe('Kundenportal')
    await shot('leinwand.png')

    // zoom around the pointer, drag, back to fitting everything
    await page.mouse.move(s.x, s.y)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -50)
    await page.keyboard.up('Control')
    const zoomed = await box('.cv-board:nth-of-type(1) .board-stage')
    expect(zoomed.width).toBeGreaterThan(s.width * 1.4)
    expect(zoomed.x).toBeCloseTo(s.x, 0)
    await page.mouse.down()
    await page.mouse.move(s.x + 100, s.y + 50, { steps: 4 })
    await page.mouse.up()
    expect((await box('.cv-board:nth-of-type(1) .board-stage')).x).toBeCloseTo(s.x + 100, -1)
    await page.getByTitle('Alles einpassen').click()
    expect((await box('.cv-board:nth-of-type(1) .board-stage')).width).toBeCloseTo(s.width, 0)

    // double click plays; a link in the board jumps to the other board, Esc from the page ends it
    await page.mouse.dblclick(s.x + 20, s.y + s.height - 20)
    await page.frameLocator('.player iframe').getByText('Zum Login').click()
    await page.frameLocator('.player iframe').getByText('E-Mail und Passwort').waitFor()
    await shot('abspielen.png')
    expect(await page.locator('.player-label').textContent()).toBe('2 / 3 · Login')
    await page.keyboard.press('Escape')
    await expect.poll(() => page.locator('.player').count()).toBe(0)

    // other canvas
    await page.getByLabel('Leinwand wählen').selectOption({ label: 'Einstellungen' })
    await page.frameLocator('.cv-board iframe').getByRole('button', { name: 'Speichern' }).waitFor()
    expect(await page.locator('.cv-note').count()).toBe(0)

    // state, encryption and import are behind "Info"
    await page.getByRole('button', { name: 'Info' }).click()
    await page.getByRole('link', { name: 'In Alraune öffnen' }).waitFor()
    await page.getByText(/Ende-zu-Ende verschlüsselt mit Alraune/).first().waitFor()
    await shot('info.png')
    expect(errors).toEqual([])

    const dark = await show(id, { width: 1440, height: 900 }, { colorScheme: 'dark' })
    await dark.page.frameLocator('.cv-board:nth-of-type(1) iframe').getByText('Offene Anträge: 3').waitFor()
    await dark.shot('leinwand-dunkel.png')
    const phone = await show(id, { width: 390, height: 780 }, { hasTouch: true, isMobile: true })
    await phone.page.frameLocator('.cv-board:nth-of-type(1) iframe').getByText('Offene Anträge: 3').waitFor()
    expect(await phone.page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true)
    await phone.shot('leinwand-handy.png')
    expect([...dark.errors, ...phone.errors]).toEqual([])
  }, 60_000)

  it('slides: one after another with thumbnails', async () => {
    const id = addDesign(a.d, projectId, 'Vortrag', ['Titel', 'Zahlen', 'Ausblick'].map((name) => ({ name, html: board(name, '<div class="card">Folie</div>'), width: 1600, height: 900 })), { mode: 'slides' })
    const { page, errors, shot } = await show(id)
    await page.frameLocator('.slide-main iframe').getByText('Titel').waitFor()
    expect(await page.locator('.slide-thumb').count()).toBe(3)
    await page.keyboard.press('ArrowRight')
    await page.frameLocator('.slide-main iframe').getByText('Zahlen').waitFor()
    expect(await page.locator('.counter').textContent()).toBe('2 / 3')
    await page.frameLocator('.slide-thumb:nth-of-type(3) iframe').getByText('Ausblick').waitFor()
    await shot('folien.png')
    await page.getByRole('button', { name: 'Präsentieren' }).click()
    await page.frameLocator('.player iframe').getByText('Zahlen').waitFor()
    await page.keyboard.press('ArrowRight')
    await page.frameLocator('.player iframe').getByText('Ausblick').waitFor()
    expect(errors).toEqual([])
  }, 60_000)

  it('whiteboard with areas and connectors; single page fills the window', async () => {
    const wb = addDesign(a.d, projectId, 'Plan', [], {
      mode: 'whiteboard',
      notes: [
        note({ id: 'f', kind: 'frame', text: 'Phase 1', x: 0, y: 0, width: 700, height: 420, color: 'green' }),
        note({ id: 'a', kind: 'note', text: 'Entwurf', x: 40, y: 90, width: 240, height: 140 }),
        note({ id: 'b', kind: 'note', text: 'Test', x: 420, y: 90, width: 240, height: 140, color: 'pink' }),
        note({ id: 'e', kind: 'shape', shape: 'ellipse', text: 'Start', x: 800, y: 90, width: 200, height: 120, stroke: '#bf2b28' }),
        note({ id: 'c', kind: 'connector', text: 'dann', x: 0, y: 0, width: 0, from: 'a', to: 'b' })
      ]
    })
    const w = await show(wb)
    await w.page.getByText('Phase 1').waitFor()
    expect(await w.page.locator('.cv-note').allTextContents()).toEqual(['Entwurf', 'Test'])
    expect(await w.page.locator('.cv-label').textContent()).toBe('dann')
    expect(await w.page.locator('.cv-lines > line').count()).toBe(1)
    await w.shot('whiteboard.png')

    const id = addDesign(a.d, projectId, 'Webseite', [{ name: 'Seite', html: board('Webseite', '<div class="card">Inhalt</div>'), width: 1440, height: 1024 }], { boards: { Seite: { fill: true } } })
    const p = await show(id)
    await p.page.frameLocator('iframe.page-frame').getByText('Inhalt').waitFor()
    const f = await p.page.locator('iframe.page-frame').boundingBox()
    expect(f.width).toBe(1440)
    expect(f.height).toBeGreaterThan(840)
    await p.shot('seite.png')
    expect([...w.errors, ...p.errors]).toEqual([])
    expect(readFileSync(join(root, 'server.db')).toString('latin1')).not.toContain('Entwurf')
  }, 60_000)
})
