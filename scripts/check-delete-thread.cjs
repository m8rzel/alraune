// Check run "delete-thread": deleting threads from the thread list – confirmation says what is lost, cancel keeps everything.
// Usage (after npx electron-vite build): like scripts/check-order.cjs
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-delete-thread.cjs
const { join } = require('path')
const { existsSync, mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const { execFileSync } = require('child_process')
const repo = process.env.CHECK_REPO || join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-delete-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const folder = mkdtempSync(join(out, 'project-'))
  const git = (...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: folder, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  writeFileSync(join(folder, 'seite.html'), 'alt\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'init')
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55622' }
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
    const p = await inv('projects.create', { name: 'Onlineshop', path: folder })
    const start = (title, prompt) => inv('threads.start', { projectId: p.id, title, prompt, harness: 'claude-code' })
    const open = await start('Startseite umbauen', 'Hallo')
    const done = await start('Farben vergleichen', 'Hallo')
    const get = (id) => inv('threads.get', id).then((d) => d?.thread ?? null, () => null)
    for (const th of [open, done]) await until(async () => !['running', 'queued'].includes((await get(th.id)).status))
    const tree = (await get(open.id)).worktreePath
    writeFileSync(join(tree, 'seite.html'), 'neu\n')
    writeFileSync(join(tree, 'neu.html'), 'dazu\n')
    // From here on the fake harness works for minutes instead of answering at once
    await app.evaluate(() => Object.assign(process.env, { FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '200' }))
    const busy = await start('Warenkorb testen', 'Hallo')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 900))
    await w.reload()
    await sleep(2000)
    await w.keyboard.press('Escape')
    await w.getByRole('button', { name: 'Projekt Onlineshop' }).first().click()
    await sleep(1000)
    const row = (title) => w.locator('div[role=button].group').filter({ hasText: title }).filter({ has: w.locator('.truncate') }).last()
    const dialog = () => w.getByRole('dialog').or(w.getByRole('alertdialog')).last()
    if (!(await row('Farben vergleichen').isVisible().catch(() => false))) await w.getByText(/^Gelöst · /).click()

    // Cancel keeps it
    await row('Startseite umbauen').hover()
    await sleep(200)
    await shot('1-hover')
    await row('Startseite umbauen').getByRole('button', { name: 'Weitere Optionen' }).click()
    await sleep(200)
    await shot('2-menu')
    await w.getByRole('menuitem', { name: 'Löschen' }).click()
    await dialog().waitFor()
    await sleep(300)
    await shot('3-confirm')
    const text = await dialog().innerText()
    check('names the changes that would be lost', text.includes('2 geänderte Dateien sind noch nicht im Projekt'), text)
    await w.getByRole('button', { name: 'Abbrechen' }).click()
    await sleep(500)
    check('cancel keeps thread and files', !!(await get(open.id)) && existsSync(join(tree, 'neu.html')))

    await row('Startseite umbauen').click({ button: 'right' })
    await w.getByRole('menuitem', { name: 'Löschen' }).click()
    await dialog().getByRole('button', { name: 'Löschen' }).click()
    check('deleted with its working folder', !!(await until(async () => !(await get(open.id)) && !existsSync(tree))))
    check('gone from the list', !!(await until(async () => (await row('Startseite umbauen').count()) === 0)))
    check('its card in the project chat says so', !!(await until(async () => (await w.getByText('Nicht mehr vorhanden', { exact: true }).count()) === 1)))
    check('project folder unchanged', git('status', '--porcelain') === '' && git('branch', '--list', 'leitstand/*').includes('startseite') === false)

    // Without changes: just the plain question
    await row('Farben vergleichen').click({ button: 'right' })
    await w.getByRole('menuitem', { name: 'Löschen' }).click()
    await dialog().waitFor()
    const plain = await dialog().innerText()
    check('nothing to lose, nothing said about it', !/noch nicht im Projekt|gestoppt/.test(plain), plain)
    await dialog().getByRole('button', { name: 'Löschen' }).click()
    check('deleted', !!(await until(async () => !(await get(done.id)))))

    // Still working
    check('third thread is working', ['running', 'queued'].includes((await get(busy.id)).status))
    await row('Warenkorb testen').click({ button: 'right' })
    await w.getByRole('menuitem', { name: 'Löschen' }).click()
    await dialog().waitFor()
    await sleep(300)
    await shot('4-running')
    const run = await dialog().innerText()
    check('says it will be stopped', run.includes('arbeitet noch und wird gestoppt'), run)
    await dialog().getByRole('button', { name: 'Löschen' }).click()
    check('stopped and deleted', !!(await until(async () => !(await get(busy.id)))))
    await sleep(1500)
    check('no card still pretends to work', (await w.getByText('Thread wird vorbereitet').count()) === 0)
    check('stays gone', (await inv('threads.list', p.id)).length === 0)
    await shot('5-after')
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
