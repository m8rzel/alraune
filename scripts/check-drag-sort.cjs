// Check run "drag-sort": sort pinned projects and artifacts in the sidebar by dragging; clicks, Escape and ⌘1–⌘9 keep working.
// Usage (after npx electron-vite build): like scripts/check-order.cjs
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-drag-sort.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = process.env.CHECK_REPO || join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-drag-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const NAMES = ['atelier', 'bergtour', 'chor', 'dachboden', 'ernte']
const ARTS = ['Angebot', 'Broschüre', 'Checkliste']

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55624' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(10000)
  let failed = 0
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${got === undefined ? '' : ' ' + JSON.stringify(got)}`)
    if (!ok) failed++
  }
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    const ps = []
    for (const name of NAMES) {
      const p = await inv('projects.create', { name, path: mkdtempSync(join(out, 'project-')) })
      await inv('projects.update', p.id, { pinned: true })
      ps.push(p)
    }
    for (const [i, title] of ARTS.entries()) {
      const path = join(data, `${title}.md`)
      writeFileSync(path, `# ${title}\n`)
      const a = await inv('hub.artifacts.importFile', { projectId: ps[0].id, filePath: path, title, source: 'upload' })
      await inv('hub.library.setPin', a.id, { type: 'doc', at: `2026-12-0${i + 1}T10:00:00.000Z` })
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 860))
    const reload = async () => {
      await w.reload()
      await sleep(2000)
      await w.keyboard.press('Escape')
    }
    await reload()
    const side = w.getByRole('navigation', { name: 'Navigation' })
    const labels = (prefix) => side.locator('.drag-row > [role=button]').evaluateAll((els, p) => els.map((e) => e.getAttribute('aria-label')).filter((l) => l.startsWith(p)).map((l) => l.slice(p.length)), prefix)
    const projects = () => labels('Projekt ')
    const arts = () => labels('Artefakt ')
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    const mid = async (label) => {
      const b = await side.getByRole('button', { name: label, exact: true }).first().boundingBox()
      return { x: b.x + 70, y: b.y + b.height / 2, h: b.height }
    }
    // Takes the row and holds it below (or above) the middle of the target row
    const hold = async (from, to) => {
      const a = await mid(from)
      const b = await mid(to)
      await w.mouse.move(a.x, a.y)
      await w.mouse.down()
      await w.mouse.move(b.x, b.y, { steps: 12 })
      await sleep(250)
    }
    const drag = async (from, to) => {
      await hold(from, to)
      await w.mouse.up()
      await sleep(300)
    }
    const onHome = () => side.locator('.drag-row .bg-active').count().then((n) => n === 0)
    check('start: by name', same(await projects(), NAMES) && same(await arts(), ARTS), [await projects(), await arts()])

    await hold('Projekt dachboden', 'Projekt bergtour')
    await w.screenshot({ path: join(out, '1-dragging.png') })
    await w.mouse.up()
    await sleep(300)
    check('dragged up', same(await projects(), ['atelier', 'dachboden', 'bergtour', 'chor', 'ernte']), await projects())
    check('letting go does not open the project', await onHome())
    check('no leftover styles', (await side.locator('.drag-row[data-dragging], .drag-row[style*="translate"]').count()) === 0 && !(await w.evaluate(() => document.body.classList.contains('row-dragging'))))
    await w.screenshot({ path: join(out, '2-sorted.png') })

    await drag('Projekt atelier', 'Projekt ernte')
    const order = ['dachboden', 'bergtour', 'chor', 'ernte', 'atelier']
    check('dragged to the end', same(await projects(), order), await projects())

    await hold('Projekt dachboden', 'Projekt ernte')
    await w.keyboard.press('Escape')
    await w.mouse.up()
    await sleep(300)
    check('Escape puts it back', same(await projects(), order) && (await onHome()), await projects())

    await hold('Projekt dachboden', 'Projekt chor')
    await inv('projects.update', ps[4].id, { pinned: false })
    await sleep(500)
    await w.mouse.up()
    await sleep(300)
    check('list changes while dragging: nothing breaks', same(await projects(), ['dachboden', 'bergtour', 'chor', 'atelier']), await projects())
    await inv('projects.update', ps[4].id, { pinned: true })
    await sleep(500)
    check('pinned again: keeps its place', same(await projects(), order), await projects())

    await drag('Artefakt Checkliste', 'Artefakt Angebot')
    check('artifacts sort among themselves', same(await arts(), ['Checkliste', 'Angebot', 'Broschüre']) && same(await projects(), order), await arts())

    await reload()
    check('order survives a restart of the window', same(await projects(), order) && same(await arts(), ['Checkliste', 'Angebot', 'Broschüre']), [await projects(), await arts()])

    await side.getByRole('button', { name: 'Projekt chor', exact: true }).click()
    await sleep(500)
    const active = () => side.locator('.drag-row > .bg-active').getAttribute('aria-label')
    check('a click still opens', (await active()) === 'Projekt chor', await active())
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+1' : 'Control+1')
    await sleep(500)
    check('shortcut 1 opens the first one', (await active()) === 'Projekt dachboden', await active())
    await side.getByRole('button', { name: 'Projekt bergtour', exact: true }).click({ button: 'right' })
    check('right-click still opens the menu', (await w.getByRole('menuitem', { name: 'Neu anordnen' }).count()) === 1)
  } finally {
    await closeTestApp(app)
  }
  process.exit(failed ? 1 : 0)
})().catch((e) => (console.error(e), process.exit(1)))
