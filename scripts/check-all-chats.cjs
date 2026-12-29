// Check run "all-chats": "Show all" below the chats in the sidebar opens the Chats page with every chat, search and menu.
// Usage (after npx electron-vite build): like scripts/check-order.cjs
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-all-chats.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync } = require('fs')
const repo = process.env.CHECK_REPO || join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-chats-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const TITLES = ['Geschenkideen für Oma', 'Mail an den Vermieter', 'Wanderung am Wochenende', 'Steuerunterlagen sortieren', 'Rezept für Linsensuppe', 'Fahrrad winterfest machen', 'Text für die Einladung', 'Umzug planen', 'Buchtipps für den Urlaub', 'Lernplan Spanisch', 'Balkon bepflanzen', 'Drucker einrichten', 'Playlist für die Feier', 'Zugverbindung nach Wien']

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55623' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(10000)
  let failed = 0
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${got === undefined ? '' : ' ' + JSON.stringify(got)}`)
    if (!ok) failed++
  }
  const shot = (name) => w.screenshot({ path: join(out, `${name}.png`) })
  const until = async (what, ms = 15000) => {
    for (const end = Date.now() + ms; ; await sleep(150)) {
      const r = await what()
      if (r || Date.now() > end) return r
    }
  }
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    const inbox = await inv('inbox.ensure')
    const start = (title) => inv('threads.start', { projectId: inbox.id, title, prompt: 'Hallo', harness: 'claude-code' })
    const idle = () => until(async () => (await inv('threads.list', inbox.id)).every((x) => !['running', 'queued'].includes(x.status)), 40000)
    for (const title of TITLES.slice(0, 10)) await start(title)
    await idle()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
    await w.reload()
    await sleep(2000)
    await w.keyboard.press('Escape')
    const side = w.getByRole('navigation', { name: 'Navigation' })
    const main = w.locator('main')
    const rows = (where) => where.getByRole('button', { name: /^Chat / })
    const more = side.getByRole('button', { name: 'Alle Chats anzeigen' })
    check('ten chats: all visible, no "Show all"', (await until(async () => (await rows(side).count()) === 10)) && (await more.count()) === 0)

    for (const title of TITLES.slice(10)) await start(title)
    await idle()
    check('more chats: "Show all" appears', !!(await until(async () => (await more.count()) === 1)))
    check('sidebar keeps ten', (await rows(side).count()) === 10)
    check('reads "Alle anzeigen"', (await more.innerText()).trim() === 'Alle anzeigen')
    await sleep(500)
    await shot('1-sidebar')

    await more.click()
    check('page lists every chat', !!(await until(async () => (await rows(main).count()) === TITLES.length)), await rows(main).count())
    await w.mouse.move(900, 840)
    await sleep(600)
    await shot('2-page')

    const search = main.getByRole('textbox', { name: 'Chats durchsuchen' })
    await search.fill('FÜR')
    check('search', !!(await until(async () => (await rows(main).count()) === TITLES.filter((x) => x.includes('für')).length)), await rows(main).count())
    await shot('3-search')
    await search.fill('xyz')
    check('nothing found says so', await main.getByText('Keine Chats passen zu „xyz“.').isVisible())
    await search.fill('')

    const oldest = rows(main).filter({ hasText: TITLES[0] })
    await oldest.click({ button: 'right' })
    check('menu like in the sidebar', (await w.getByRole('menuitem', { name: 'Löschen' }).count()) === 1 && (await w.getByRole('menuitem', { name: 'In ein Projekt verschieben' }).count()) === 1)
    await w.keyboard.press('Escape')
    await oldest.click()
    check('opens a chat missing from the sidebar', !!(await until(async () => (await main.getByText(TITLES[0]).count()) > 0 && (await search.count()) === 0)))
    await w.getByRole('button', { name: /^Zurück/ }).first().click()
    check('back leads to the page', !!(await until(async () => (await search.count()) === 1)))
  } catch (err) {
    failed++
    console.error(err)
    await shot('error').catch(() => undefined)
  } finally {
    await closeTestApp(app)
  }
  console.log(failed ? `${failed} failed` : 'all ok', out)
  process.exit(failed ? 1 : 0)
})()
