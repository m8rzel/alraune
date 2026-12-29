// Check run "edit a page right in the artifact": opens a plain HTML artifact, clicks texts and types (headline, text with bold
// words and a link, button with an icon, text from a script), formats, replaces a picture, undoes, and checks the saved HTML.
// Then a slide: double-click on a text types right away. Saves screenshots.
// Usage (Linux, after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-page-edit.cjs
// CHECK_LANG=en runs the app in English.
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-page-edit-'))
mkdirSync(out, { recursive: true })
const lang = process.env.CHECK_LANG || 'de'
const L = (de, en) => (lang === 'de' ? de : en)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const PAGE = `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Café</title><style>
body{margin:0;font:17px/1.6 system-ui,sans-serif;color:#1f2a24;background:#f7f4ee;user-select:none}
.hero{position:relative;padding:72px 64px;background:#1f4d3a;color:#fff}.hero h1{font-size:52px;line-height:1.1;margin:0 0 16px}
.veil{position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(0,0,0,.25))}
button{font:inherit;padding:12px 20px;border:0;border-radius:10px;background:#e8b04a;color:#1f2a24;display:inline-flex;gap:8px;align-items:center}
main{padding:40px 64px;max-width:900px}.cards{display:flex;gap:16px}.card{flex:1;background:#fff;border-radius:14px;padding:20px}.card h3{margin:0 0 6px}
img{width:220px;height:120px;object-fit:cover;border-radius:12px;background:#ccc}</style></head><body>
<section class="hero"><h1>Kaffee, der<br>wach macht</h1><p>Jeden Morgen frisch geröstet.</p><div class="veil"></div></section>
<main><p id="intro">Wir rösten <strong class="mark">jeden Tag</strong> in <a href="https://example.com/koeln">Köln</a> und liefern nach Hause.</p>
<button onclick="document.title='clicked'"><svg width="16" height="16"><circle cx="8" cy="8" r="7"/></svg> Jetzt bestellen</button>
<div class="cards" id="cards"></div><p id="twice"></p><p><img alt="Laden" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></p><div style="height:900px"></div><p>Ganz unten</p></main>
<script>
const cards=[{t:'Espresso',d:"Kräftig und dunkel"},{t:'Filter',d:'Mild und klar'}];
document.getElementById('cards').innerHTML=cards.map(c=>'<div class="card"><h3>'+c.t+'</h3><div>'+c.d+'</div></div>').join('');
document.getElementById('twice').textContent=['Ge','baut'].join('');
document.querySelector('strong').classList.add('laufzeit');
document.addEventListener('keydown',()=>{document.body.dataset.key='ja'});
</script></body></html>`
const slide = (n) => `<!doctype html><html><body style="margin:0;font:40px sans-serif;background:#fff"><h1 style="margin:80px">Folie ${n}</h1><p style="margin:80px">Ein Punkt</p></body></html>`

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: lang === 'de' ? '55618' : '55619' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(4000)
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const shot = (name) => w.screenshot({ path: join(out, `${name}.png`) })
  try {
    await sleep(1500)
    await w.evaluate((lang) => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify(lang))
    }, lang)
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    await inv('ui.setLocale', lang).catch(() => {})
    const files = mkdtempSync(join(data, 'files-'))
    const demo = await inv('projects.create', { name: 'Demo', path: mkdtempSync(join(data, 'demo-')) })
    const add = async (title, html) => {
      const path = join(files, `${title}.html`)
      writeFileSync(path, html)
      return inv('hub.artifacts.importFile', { projectId: demo.id, filePath: path, title, source: 'upload' })
    }
    await add('Folien', slide(1))
    await add('Kaffeeseite', PAGE)
    const list = await inv('hub.artifacts.list', demo.id)
    const id = list.find((a) => a.title === 'Kaffeeseite').id
    const deck = list.find((a) => a.title === 'Folien').id
    await inv('hub.design.change', deck, { mode: 'slides', add: [{ name: 'Zwei', html: slide(2), width: 1280, height: 720 }] }, 'Folien')
    await w.reload()
    await sleep(2000)
    await w.keyboard.press('Escape')
    await w.getByText('Demo', { exact: true }).first().click()
    await sleep(1500)
    const aside = w.getByRole('complementary', { name: L('Threads und Kontext', 'Threads and context') })
    const open = async (title) => {
      await aside.getByRole('group', { name: L('Artefakte', 'Artifacts') }).locator(`> button[title*="${title}"]`).first().click()
      await sleep(1800)
    }
    const boardNow = () => inv('hub.design.get', id)
    const html = async () => {
      const v = await boardNow()
      return v ? inv('hub.design.boardHtml', id, v.manifest.boards[0].id) : ''
    }
    const saved = async (part, ms = 5000) => {
      let h = ''
      for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if ((h = await html().catch(() => '')).includes(part)) return true
      return h.slice(h.indexOf('<body'), h.indexOf('<body') + 1500)
    }
    await open('Kaffeeseite')
    await shot('1-page')
    const editBtn = w.getByRole('button', { name: L('Seite bearbeiten', 'Edit the page') })
    await editBtn.click()
    await sleep(1200)
    const frame = () => w.frames().find((f) => f.url().includes('ls-edit=1'))
    const bar = w.getByRole('toolbar', { name: L('Formatieren', 'Format') })
    const f = frame()
    check('page opens for editing', !!f)

    await f.getByText('Kaffee, der').click({ force: true, position: { x: 60, y: 20 } }) // lies under a gradient layer
    await w.keyboard.press('End')
    await w.keyboard.type(' richtig')
    await shot('2-headline')
    let r = await saved('Kaffee, der richtig')
    check('headline: one click, type, saved while typing', r === true, r)
    check('typing goes on after the draft became a design', (await f.evaluate(() => document.activeElement.tagName)) === 'H1' && frame() === f)
    await w.keyboard.type('!')
    r = await saved('richtig!<br>wach macht')
    check('line break stays, more typing arrives', r === true, r)

    await f.locator('#intro strong').click()
    check('text with bold words is one text', (await f.evaluate(() => document.activeElement.id)) === 'intro')
    await w.keyboard.press('Home')
    await w.keyboard.type('Hallo! ')
    r = await saved('Hallo! Wir rösten')
    check('text around bold words and link', r === true, r)
    const h1 = await html()
    check('runtime class is not saved, own class stays', !h1.includes('laufzeit"') && /<strong class="mark"[^>]*>jeden Tag<\/strong>/.test(h1), h1.match(/<p id="intro.*?<\/p>/)?.[0])
    await f.evaluate(() => {
      const n = [...document.querySelector('#intro').childNodes].pop()
      const i = n.nodeValue.indexOf('Hause')
      getSelection().setBaseAndExtent(n, i, n, i + 5)
    })
    await sleep(200)
    await bar.getByLabel(L('Fett (⌘B)', 'Bold (⌘B)')).click()
    r = await saved('Hause</b>')
    check('bold for the marked word', r === true, r)
    await shot('3-format')
    await bar.getByLabel('Link', { exact: true }).click()
    await w.keyboard.type('example.org/haus')
    await w.keyboard.press('Enter')
    r = await saved('href="https://example.org/haus"')
    check('link on the marked word', r === true, r)
    check('page does not see the keys', !(await f.evaluate(() => document.body.dataset.key)))

    await f.getByText('Jetzt bestellen').click()
    await w.keyboard.press('End')
    await w.keyboard.type(' und los')
    r = await saved('Jetzt bestellen und los')
    check('button text next to an icon, with spaces', r === true, r)
    check('icon stays, button is not pressed', (await html()).includes('<circle') && (await f.evaluate(() => document.title)) === 'Café')

    await f.getByText('Kräftig und dunkel').click()
    await w.keyboard.press('End')
    await w.keyboard.type(' "wie Nacht"')
    r = await saved('d:"Kräftig und dunkel \\"wie Nacht\\""')
    check('text from a script is changed in the script', r === true, r)
    await f.locator('#twice').click()
    check('text a script computes: way into the chat', await w.getByText(L('Diesen Text setzt ein Skript', 'A script of the page sets this text')).isVisible())
    await shot('4-script')

    await f.evaluate(() => document.querySelector('img').scrollIntoView({ block: 'center' }))
    await f.locator('img').click()
    await sleep(300)
    await bar.locator('input[type=file]').setInputFiles({ name: 'neu.png', mimeType: 'image/png', buffer: PNG })
    r = await saved('src="data:image/png;base64,iVBOR')
    check('picture replaced', r === true, r)
    await w.getByLabel(L('Rückgängig', 'Undo'), { exact: true }).first().click()
    r = await saved('src="data:image/gif')
    check('undo brings the picture back', r === true, r)

    // Typed and left at once: nothing gets lost
    await f.getByText('Ganz unten').click()
    await w.keyboard.press('End')
    await w.keyboard.type(' angekommen')
    const y = await f.evaluate(() => scrollY)
    await w.getByRole('button', { name: L('Fertig', 'Done') }).click()
    r = await saved('Ganz unten angekommen')
    check('typed and closed right away', r === true, r)
    await editBtn.waitFor()
    await sleep(1200)
    const view = w.frames().find((x) => x.url().includes('/boards/') && !x.url().includes('ls-edit'))
    check('view shows the new texts, scripts included', (await view.locator('body').innerText()).includes('Kräftig und dunkel "wie Nacht"'))
    const y2 = await view.evaluate(() => scrollY)
    check('scroll position stays', y > 100 && Math.abs(y2 - y) < 60, [y, y2])
    await shot('5-view')

    await w.getByLabel(L('Kaffeeseite schließen', 'Close Kaffeeseite')).click()
    await sleep(500)
    await open('Folien')
    const slideFrame = w.locator('iframe').first()
    const b = await slideFrame.boundingBox()
    // the headline of the first slide
    const k = b.width / 1440
    await w.mouse.dblclick(b.x + 160 * k, b.y + 110 * k)
    await sleep(1500)
    await w.keyboard.type('Neuer Titel')
    await sleep(2500)
    const v = await inv('hub.design.get', deck)
    const sh = await inv('hub.design.boardHtml', deck, v.manifest.boards[0].id)
    check('slide: double-click types right away', sh.includes('Neuer Titel</h1>'), sh)
    await shot('6-slide')

    // Canvas: a click selects, a double-click types
    await w.getByLabel(L('Folien schließen', 'Close Folien')).click()
    await sleep(500)
    await open('Kaffeeseite')
    await w.getByRole('button', { name: L('Auf der Leinwand bearbeiten', 'Edit on the canvas') }).click()
    await sleep(1500)
    const c = await w.locator('iframe').first().boundingBox()
    const z = c.width / 1440
    await w.mouse.dblclick(c.x + 100 * z, c.y + 212 * z)
    await sleep(1800)
    await w.keyboard.type('Abends auch.')
    r = await saved('Abends auch.</p>')
    check('canvas: double-click types right away', r === true, r)
    await w.keyboard.press('Escape')
    await sleep(300)
    const bf = frame()
    check('Esc ends the typing, not the editing', !!bf)
    // The board is scaled: click by its place on screen
    const c2 = await w.locator('iframe[src*="ls-edit=1"]').boundingBox()
    const at = await bf.evaluate(() => { const q = document.querySelector('h1').getBoundingClientRect(); return { x: q.left + 60, y: q.top + 25 } })
    await w.mouse.click(c2.x + at.x * (c2.width / 1440), c2.y + at.y * (c2.width / 1440))
    await sleep(300)
    const now = await bf.evaluate(() => {
      const sel = document.querySelector('[data-ls-editor-box=sel]').getBoundingClientRect()
      return { active: document.activeElement.tagName, on: Math.abs(sel.top - document.querySelector('h1').getBoundingClientRect().top) < 2 }
    })
    check('canvas: one click only selects', now.active === 'BODY' && now.on, now)
    await shot('7-canvas')
    if (errors.length) failed.push(`page errors: ${errors.join(' | ')}`)
    if (failed.length) throw new Error(`${failed.length} failed: ${failed.join(', ')}`)
  } catch (e) {
    await shot('error').catch(() => {})
    throw e
  } finally {
    await closeTestApp(app)
  }
})().then(() => process.exit(0)).catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
