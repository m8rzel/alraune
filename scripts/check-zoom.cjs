// Check run "zoom in artifacts": two instances, the Mac mini owns the project, the MacBook looks at it. Zooms an HTML page, Markdown,
// a PDF, an image and slides on both, checks that the spot under the pointer stays, that pins sit right, that a page with
// its own zoom keeps it, and opens a board of a design from the other computer large. Saves screenshots.
// Usage (after npx electron-vite build): PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-zoom.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const { execFileSync } = require('child_process')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-zoom-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Both on 127.0.0.1 with one port: the mini starts first and gets it, the MacBook only looks at the mini
const PORT = process.env.CHECK_PORT || '55627'
const NODES = [
  { ID: 'n-mini', HostName: 'Mac mini', DNSName: 'mac-mini.test.ts.net.', OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.1'], UserID: 1 },
  { ID: 'n-book', HostName: 'MacBook', DNSName: 'macbook.test.ts.net.', OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.1'], UserID: 1 }
]

async function start(self, data) {
  const home = join(data, 'home')
  mkdirSync(home, { recursive: true })
  const status = { BackendState: 'Running', Self: self, Peer: Object.fromEntries(NODES.filter((n) => n !== self).map((n) => [n.ID, n])), User: { 1: { LoginName: 'test@example.com' } } }
  const cli = join(data, 'tailscale')
  writeFileSync(cli, `#!/usr/bin/env node\nconst a = process.argv[2]\nconsole.log(a === 'status' ? ${JSON.stringify(JSON.stringify(status))} : JSON.stringify({ UserProfile: { LoginName: 'test@example.com' }, Node: { StableID: '${NODES.find((n) => n !== self).ID}' } }))\n`, { mode: 0o755 })
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, HOME: home, LEITSTAND_DATA_DIR: join(data, 'data'), LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: PORT, LEITSTAND_DEVICE_NAME: self.HostName, LEITSTAND_TAILSCALE_CLI: cli }
  })
  const w = await app.firstWindow()
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  w.setDefaultTimeout(6000)
  await sleep(1200)
  await w.evaluate(() => {
    localStorage.setItem('leitstand.onboardingDone', 'true')
    localStorage.setItem('leitstand.language', JSON.stringify('de'))
  })
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  await inv('ui.setLocale', 'de').catch(() => {})
  return { app, w, inv, errors, home }
}

const PAGE = `<!doctype html><html lang="de"><meta charset="utf-8"><title>Seite</title><body style="margin:0;font:16px/1.6 sans-serif">
${Array.from({ length: 30 }, (_, i) => `<section style="display:flex;gap:16px;padding:12px 24px"><div id="l${i}" style="flex:1;background:#eef;padding:10px">Links ${i}</div><div id="r${i}" style="flex:1;background:#fee;padding:10px">Rechts ${i}, kleiner Text</div></section>`).join('')}</body></html>`
const OWN = `<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh"><script>window.own=0;addEventListener('wheel',e=>{if(e.ctrlKey||e.metaKey){e.preventDefault();own++}},{passive:false})</script></body>`
const board = (n) => `<!doctype html><html lang="de"><meta charset="utf-8"><body style="margin:0;background:#f4f0e6;font:15px/1.5 sans-serif;padding:40px;box-sizing:border-box"><h1 style="font-size:40px;margin:0 0 20px">Seite ${n} · Bild ${n * 2 - 1}–${n * 2}</h1>${[1, 2].map((k) => `<div style="display:flex;gap:24px;background:#fff;border-radius:12px;padding:20px;margin-bottom:20px"><svg width="520" height="300"><rect width="520" height="300" fill="#e6dfcf"/><circle cx="${120 + n * 40}" cy="170" r="70" fill="#efd58f" stroke="#222" stroke-width="5"/><rect x="330" y="${60 + k * 30}" width="140" height="120" fill="#4a4640"/></svg><div><b style="font-size:26px">${n * 2 - 2 + k}</b><p>Totale. Er rennt und springt auf das Band.</p><p style="color:#339">Ton: Rattern, schnelle Schritte</p></div></div>`).join('')}</body></html>`
/** Two pages with one line of text each */
function pdf() {
  const text = (n) => `BT /F1 14 Tf 72 720 Td (Seite ${n}: kleiner Text im PDF) Tj ET`
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>', ...[5, 6].map((c) => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${c} 0 R/Resources<</Font<</F1 7 0 R>>>>>>`), ...[1, 2].map((n) => `<</Length ${text(n).length}>>stream\n${text(n)}\nendstream`), '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>']
  let s = '%PDF-1.4\n'
  const at = objs.map((o, i) => { const p = s.length; s += `${i + 1} 0 obj${o}endobj\n`; return p })
  const x = s.length
  return `${s}xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`
}
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="#dde8f5"/><text x="80" y="140" font-size="40">Bild</text></svg>'

;(async () => {
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const until = async (what, ms = 10000) => {
    for (const end = Date.now() + ms; ; await sleep(150)) {
      const r = await what()
      if (r || Date.now() > end) return r
    }
  }
  const root = mkdtempSync(join(out, 'data-'))
  const mini = await start(NODES[0], join(root, 'mini'))
  const book = await start(NODES[1], join(root, 'book'))

  /** The open view of one instance */
  const tools = ({ w }, who) => {
    const bar = w.locator('[data-zoom-bar]')
    const percent = async () => Number((await bar.locator('button').nth(1).innerText()).replace(/\D/g, ''))
    const openTab = async (title) => {
      await w.locator('[role=tab]', { hasText: title }).first().click()
      await sleep(700)
    }
    const closeTab = async (title) => {
      await w.getByLabel(`${title} schließen`).first().click()
      await sleep(150)
    }
    const pinch = async (x, y, delta, times = 6) => {
      await w.mouse.move(x, y)
      await w.keyboard.down('Meta')
      for (let i = 0; i < times; i++) {
        await w.mouse.wheel(0, delta)
        await sleep(25)
      }
      await w.keyboard.up('Meta')
      await sleep(300)
    }
    const page = () => w.frames().find((f) => f.url().startsWith('leitstand-artifact://') && f.url().includes('ls-zoom=1'))
    /** Place of an element of the page on screen */
    const place = async (sel) => {
      const f = await w.locator('iframe[src*="ls-zoom=1"]').evaluate((el) => ({ x: el.getBoundingClientRect().left, y: el.getBoundingClientRect().top, z: el.getBoundingClientRect().width / el.clientWidth }))
      const r = await page().locator(sel).evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
      return { x: f.x + (r.x + r.w / 2) * f.z, y: f.y + (r.y + r.h / 2) * f.z }
    }
    return { bar, percent, openTab, closeTab, pinch, page, place, shot: (n) => w.screenshot({ path: join(out, `${who}-${n}.png`) }) }
  }

  try {
    const dir = join(mini.home, 'Projekte', 'flip')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'README.md'), '# flip\n')
    execFileSync('git', ['init', '-q', dir])
    const p = await mini.inv('projects.create', { name: 'Flip-Movie', path: dir })
    const files = { 'Seite.html': PAGE, 'Karte.html': OWN, 'Notizen.md': `# Notizen\n\n${Array.from({ length: 40 }, (_, i) => `Absatz ${i}: ${'Text '.repeat(30)}`).join('\n\n')}`, 'Plan.pdf': pdf(), 'Bild.svg': SVG, 'Storyboard.html': board(1), 'Folien.html': board(1) }
    const art = {}
    for (const [name, body] of Object.entries(files)) {
      const f = join(root, name)
      writeFileSync(f, body)
      const title = name.split('.')[0]
      art[title] = await mini.inv('hub.artifacts.importFile', { projectId: p.id, filePath: f, title, source: 'upload' })
    }
    for (const title of ['Storyboard', 'Folien']) {
      await mini.inv('hub.design.convert', art[title].id)
      const v = await mini.inv('hub.design.get', art[title].id)
      await mini.inv('hub.design.change', art[title].id, { add: Array.from({ length: title === 'Storyboard' ? 23 : 5 }, (_, i) => i + 1).map((n) => ({ name: `Seite ${n}`, html: board(n), width: 1280, height: 860 })), remove: [v.manifest.boards[0].id], ...(title === 'Folien' ? { mode: 'slides' } : {}) }, 'Boards')
    }
    await mini.inv('hub.artifacts.comment', art.Seite.id, 'Hier größer', { board: '_page', x: 300, y: 400, anchor: null, target: null }, { draft: true }).catch((e) => console.log('comment', String(e)))
    await book.inv('devices.refresh')
    check('the MacBook sees the project of the Mac mini', await until(async () => (await book.inv('peers.projects')).length === 1))
    // The MacBook opens everything below from the project pinned there
    const row = book.w.locator('nav [role=button][aria-label="Projekt Flip-Movie"]')
    await book.w.reload()
    await row.waitFor()
    await sleep(1200)
    await book.w.keyboard.press('Escape')
    await row.click({ button: 'right' })
    await book.w.getByRole('menuitem', { name: 'Anheften' }).click()
    const pinned = () => book.w.evaluate(() => [...document.querySelectorAll('nav button[aria-expanded]')].find((b) => b.textContent.trim() === 'Angepinnt')?.parentElement.querySelectorAll('[aria-label="Projekt Flip-Movie"]').length ?? 0)
    check('project of the Mac mini pinned on the MacBook', !!(await until(async () => (await pinned()) === 1)), await pinned())
    await Promise.all([mini, book].map(async (x) => {
      await x.w.evaluate(([key, tabs]) => localStorage.setItem(key, JSON.stringify({ tabs, active: tabs[0].id, expanded: false, hidden: false })), [`leitstand.contentTabs.${p.id}`, Object.entries(art).map(([title, a]) => ({ id: `artifact:${a.id}`, kind: 'artifact', artifactId: a.id, title }))])
      await x.w.reload()
      await sleep(1500)
      await x.w.keyboard.press('Escape')
      await x.w.getByText('Flip-Movie', { exact: true }).first().click()
      await sleep(900)
    }))
    await Promise.all([[mini, 'mini'], [book, 'book']].map(async ([x, who]) => {
      const v = tools(x, who)
      const { w } = x
      const c = (name, ok, got) => check(`${who}: ${name}`, ok, got)
      const appZoom = () => x.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())

      await v.openTab('Seite')
      await until(async () => (await v.bar.count()) === 1)
      c('page starts at 100 %', (await v.percent()) === 100)
      const before = await v.place('#r5')
      await v.pinch(before.x, before.y, -12)
      const after = await v.place('#r5')
      c('page zooms in with ⌘ + wheel', (await v.percent()) > 150, await v.percent())
      c('spot under the pointer stays', Math.hypot(after.x - before.x, after.y - before.y) < 6, { before, after })
      await v.shot('page')
      await w.mouse.wheel(-3000, 0)
      await sleep(250)
      const left = await v.place('#l5')
      c('can be moved sideways', left.x > 0 && (await w.locator('[data-zoom-strip]').evaluate((e) => e.scrollLeft)) === 0, left)
      if (who === 'mini') {
        const pin = await v.page().locator('[data-ls-editor-pin]').first().evaluate((el) => ({ x: el.getBoundingClientRect().left + scrollX, y: el.getBoundingClientRect().bottom + scrollY })).catch((e) => String(e))
        c('comment pin sits on its spot in the page', Math.abs(pin.x - 300) < 14 && Math.abs(pin.y - 400) < 14, pin)
        await v.page().locator('[data-ls-editor-pin]').first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
        await sleep(200)
        const at = await v.place('[data-ls-editor-pin]')
        await w.mouse.click(at.x, at.y)
        await sleep(400)
        const card = await w.getByText('Hier größer').last().boundingBox().catch(() => null)
        c('its card opens next to the pin', !!card && Math.abs(card.x - at.x) < 420 && Math.abs(card.y - at.y) < 160, { card, at })
        await v.shot('pin')
        await w.keyboard.press('Escape')
      } else await w.mouse.click(left.x, left.y)
      await v.page().locator('body').evaluate(() => window.focus())
      await w.keyboard.press('Meta+0')
      await sleep(250)
      c('⌘0 in the page: 100 %', (await v.percent()) === 100, await v.percent())
      await w.keyboard.press('Meta+=')
      await sleep(250)
      c('⌘+ in the page: 125 %', (await v.percent()) === 125, await v.percent())
      c('zoom of the app unchanged', (await appZoom()) === 1, await appZoom())

      await v.openTab('Karte')
      await until(async () => !!v.page())
      const kb = await w.locator('iframe[src*="ls-zoom=1"]').boundingBox()
      await v.pinch(kb.x + 200, kb.y + 200, -12, 3)
      c('page with its own zoom keeps it', (await v.percent()) === 100 && (await v.page().evaluate(() => window.own)) >= 3, await v.percent())
      await w.locator('[role=tab]', { hasText: 'Seite' }).first().click()
      await sleep(700)
      c('level is remembered while the tab is open', (await v.percent()) === 125, await v.percent())

      // Narrower window: a page that adapts fits at 100 % again; afterwards a link to a page without the zoom script
      const resize = (d) => x.app.evaluate(({ BrowserWindow }, d) => { const b = BrowserWindow.getAllWindows()[0]; const [a, h] = b.getSize(); b.setSize(a + d, h) }, d)
      await v.bar.getByLabel('Einpassen').click()
      await sleep(300)
      const wide = await w.locator('iframe[src*="ls-zoom=1"]').evaluate((e) => e.clientWidth)
      await resize(-220)
      await sleep(1200)
      const narrow = await w.locator('iframe[src*="ls-zoom=1"]').evaluate((e) => e.clientWidth)
      c('fit follows a narrower window', narrow < wide && (await v.percent()) === 100, { wide, narrow, z: await v.percent() })
      await resize(220)
      await sleep(600)
      // The other way round: a page of fixed width at 100 %, first narrower, then fitted
      await v.page().evaluate(() => { document.body.style.width = '2000px'; dispatchEvent(new Event('resize')) })
      await v.bar.getByLabel('Originalgröße').click()
      await resize(-220)
      await sleep(700)
      await v.bar.getByLabel('Einpassen').click()
      await sleep(400)
      c('a wide page still fits after a narrower window', (await v.percent()) < 60, await v.percent())
      await resize(220)
      await sleep(600)
      await v.bar.getByLabel('Originalgröße').click()
      await sleep(300)
      await v.page().evaluate(() => { location.href = '?tab=2' })
      await until(async () => !v.page())
      await sleep(500)
      await v.bar.getByLabel('Vergrößern').click()
      await sleep(500)
      c('buttons work after a link in the page', (await v.percent()) === 125, await v.percent())

      await v.openTab('Notizen')
      await v.bar.getByLabel('Vergrößern').click()
      await v.bar.getByLabel('Vergrößern').click()
      await sleep(300)
      c('Markdown with the buttons: 156 %', (await v.percent()) === 156, await v.percent())
      await v.shot('markdown')

      await v.openTab('Plan')
      await until(async () => (await w.locator('[data-pdf-page] canvas').count()) === 2)
      await sleep(500)
      const pb = await w.locator('[data-pdf-page="1"]').boundingBox()
      const spot = { x: pb.x + pb.width * 0.3, y: pb.y + 120 }
      await v.pinch(spot.x, spot.y, -12)
      await sleep(500)
      const pa = await w.locator('[data-pdf-page="1"]').boundingBox()
      const drift = [(spot.x - pa.x) / pa.width - 0.3, (spot.y - pa.y) / pa.height - 120 / pb.height]
      c('PDF zooms around the pointer', pa.width > pb.width * 1.5 && Math.abs(drift[0]) < 0.01 && Math.abs(drift[1]) < 0.01, { pb, pa, drift })
      const sharp = await w.locator('[data-pdf-page="1"] canvas').evaluate((el) => el.width / el.clientWidth / devicePixelRatio)
      c('PDF is drawn sharp', sharp > 0.98, sharp)
      await v.shot('pdf')

      await v.openTab('Bild')
      await until(async () => (await w.locator('img[alt="Bild"]').count()) > 0)
      await sleep(300)
      const fit = await v.percent()
      await v.bar.getByLabel('Originalgröße').click()
      await sleep(200)
      c('image fitted, then original size', fit < 100 && (await v.percent()) === 100, fit)
      await v.bar.getByLabel('Einpassen').click()

      await v.openTab('Folien')
      await until(async () => (await v.bar.count()) === 1)
      const slide = await v.percent()
      await w.keyboard.press('Meta+0').catch(() => {})
      const area = await w.locator('iframe[title="Seite 1"]').first().boundingBox()
      await v.pinch(area.x + area.width / 2, area.y + area.height / 2, -12)
      c('slides zoom', (await v.percent()) > slide * 1.4, [slide, await v.percent()])

      await v.openTab('Storyboard')
      await sleep(900)
      const boards = w.locator('[data-board]')
      c('design on the canvas with all boards', (await boards.count()) === 23, await boards.count())
      await v.shot('design')
      // The editor shows everything in one row, there the first board can lie outside
      const seen = boards.nth(who === 'book' ? 0 : 10)
      const b1 = await seen.boundingBox()
      const q = { x: b1.x + b1.width / 4, y: b1.y + b1.height / 4 }
      if (who === 'book') {
        c('many boards stay recognizable', b1.width > 90 && (await v.percent()) < 30, b1)
        await v.bar.getByLabel('Originalgröße').click()
        await sleep(300)
        c('buttons on the canvas', (await v.percent()) === 100, await v.percent())
        await v.bar.getByLabel('Einpassen').click()
        await sleep(300)
      }
      await v.pinch(q.x, q.y, -12, who === 'book' ? 14 : 8)
      const b2 = await seen.boundingBox()
      c('canvas zooms around the pointer', b2.width > b1.width * 1.8 && Math.abs((q.x - b2.x) / b2.width - 0.25) < 0.02, { b1, b2 })
      await v.shot('design-zoom')
      if (who === 'book') {
        await w.mouse.click(q.x, q.y)
        const player = w.getByRole('dialog', { name: 'Abspielen' })
        c('click opens the board large', (await until(() => player.count(), 3000)) === 1)
        await sleep(900)
        c('board 1 of 23', (await player.getByText(/^1 \/ 23/).count()) === 1)
        await player.getByLabel('Weiter').click()
        await sleep(600)
        c('Next', (await player.getByText(/^2 \/ 23/).count()) === 1)
        await v.shot('board')
        await player.getByLabel('Zurück').click()
        c('Back', (await until(() => player.getByText(/^1 \/ 23/).count(), 2000)) === 1)
        await w.keyboard.press('Escape')
        c('Escape closes it, the design stays open', (await until(async () => (await player.count()) === 0, 4000)) && (await boards.count()) === 23)
      }
      await w.locator('[role=tab]', { hasText: 'Karte' }).first().click()
      await sleep(500)
      await w.locator('[role=tab]', { hasText: 'Storyboard' }).first().click()
      await sleep(900)
      if (who === 'mini') {
        const b3 = await seen.boundingBox()
        c('canvas position is remembered', Math.abs(b3.width - b2.width) < 1 && Math.abs(b3.x - b2.x) < 2, { b2, b3 })
      }
      for (const title of Object.keys(files).map((f) => f.split('.')[0])) await v.closeTab(title)
      await w.getByText('Seite', { exact: true }).first().click()
      await until(async () => (await v.bar.count()) === 1)
      c('level is forgotten when the tab is closed', (await v.percent()) === 100, await v.percent())
    }))
    for (const e of [...mini.errors, ...book.errors]) failed.push(`page error: ${e}`)
    if (failed.length) throw new Error(`${failed.length} failed: ${failed.join(', ')}`)
  } catch (e) {
    await Promise.all([mini.w.screenshot({ path: join(out, 'mini-error.png') }).catch(() => {}), book.w.screenshot({ path: join(out, 'book-error.png') }).catch(() => {})])
    throw e
  } finally {
    await Promise.all([closeTestApp(mini.app), closeTestApp(book.app)])
  }
  process.exit(0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
