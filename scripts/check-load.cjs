// Check run "load": the computer is busy – threads wait, say why, and start by themselves afterwards. The load is only
// made up (file with measured values, LEITSTAND_FAKE_LOAD), nothing heavy runs.
// Usage (after npx electron-vite build): like scripts/check-reconnect.cjs
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-load.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = process.env.CHECK_REPO || join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-load-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const folder = mkdtempSync(join(out, 'project-'))
  const loadFile = join(data, 'load.json')
  const setLoad = (v) => writeFileSync(loadFile, JSON.stringify(v))
  setLoad({ available: 0.15, level: 2, load: 3 })
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_LOAD: loadFile, LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55627', FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '1', FAKE_HARNESS_STEP_MS: '14000' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(10000)
  let failed = 0
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${got === undefined ? '' : ' ' + JSON.stringify(got)}`)
    if (!ok) failed++
  }
  const until = async (what, ms) => {
    for (const end = Date.now() + ms; ; await sleep(200)) {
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
    await w.reload()
    await sleep(1500)
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    const p = await inv('projects.create', { name: 'Onlineshop', path: folder })
    const ids = []
    for (const title of ['Startseite umbauen', 'Warenkorb testen', 'Suche beschleunigen', 'Rechnungen als PDF']) ids.push((await inv('threads.start', { projectId: p.id, title, prompt: 'Hallo', harness: 'claude-code' })).id)
    const all = async () => (await Promise.all(ids.map((id) => inv('threads.get', id)))).map((d) => d.thread)
    check('two work, two wait', !!(await until(async () => (await all()).map((t) => t.status).join() === 'running,running,queued,queued', 8000)), (await all()).map((t) => [t.status, t.stepText]))
    await w.keyboard.press('Escape')
    await w.getByRole('button', { name: 'Projekt Onlineshop' }).first().click()
    await sleep(800)
    for (const scheme of ['light', 'dark']) {
      await app.evaluate(({ nativeTheme }, s) => void (nativeTheme.themeSource = s), scheme)
      await sleep(500)
      await w.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), scheme === 'dark')
      await sleep(300)
      await w.screenshot({ path: join(out, `1-waiting-${scheme}.png`) })
    }
    setLoad({ available: 0.8, level: 1, load: 0.3 })
    check('all continue without a click', !!(await until(async () => (await all()).every((t) => ['done', 'review'].includes(t.status)), 75000)), (await all()).map((t) => t.status))
  } catch (err) {
    failed++
    console.error(err)
    await w.screenshot({ path: join(out, 'error.png') }).catch(() => {})
  } finally {
    await closeTestApp(app)
  }
  process.exit(failed ? 1 : 0)
})()
