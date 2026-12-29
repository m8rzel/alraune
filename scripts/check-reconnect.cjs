// Check run "reconnect": lid closed or Wi-Fi gone while threads work – they wait and continue by themselves once back online.
// Usage (after npx electron-vite build): like scripts/check-delete-thread.cjs
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-reconnect.cjs
// Offline is simulated inside the app (net.isOnline and the powerMonitor events), the network itself stays untouched.
const { join } = require('path')
const { mkdirSync, mkdtempSync } = require('fs')
const repo = process.env.CHECK_REPO || join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-reconnect-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const folder = mkdtempSync(join(out, 'project-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55624', FAKE_HARNESS_SCENARIO: 'offline' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(10000)
  let failed = 0
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${got === undefined ? '' : ' ' + JSON.stringify(got)}`)
    if (!ok) failed++
  }
  const until = async (what, ms = 20000) => {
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
    await w.reload()
    await sleep(1500)
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    const p = await inv('projects.create', { name: 'Onlineshop', path: folder })
    const ids = []
    for (const title of ['Startseite umbauen', 'Warenkorb testen']) ids.push((await inv('threads.start', { projectId: p.id, title, prompt: 'Hallo', harness: 'claude-code' })).id)
    const all = () => Promise.all(ids.map((id) => inv('threads.get', id)))
    const is = async (s) => (await all()).every((d) => d.thread.status === s)

    // Lid closed: sleep, no network
    await app.evaluate(({ net, powerMonitor }) => {
      net.isOnline = () => false
      powerMonitor.emit('suspend')
    })
    check('both threads wait instead of failing', !!(await until(() => is('queued'))), (await all()).map((d) => [d.thread.status, d.thread.stepText]))
    await app.evaluate(() => void (process.env.FAKE_HARNESS_SCENARIO = ''))
    await w.keyboard.press('Escape')
    await w.getByRole('button', { name: 'Projekt Onlineshop' }).first().click()
    await sleep(800)
    await w.screenshot({ path: join(out, '1-waiting.png') })
    await sleep(7000)
    check('nothing starts while offline', await is('queued'))

    // Lid open, Wi-Fi back
    await app.evaluate(({ net, powerMonitor }) => {
      powerMonitor.emit('resume')
      net.isOnline = () => true
    })
    const t0 = Date.now()
    check('both continue without a click', !!(await until(async () => (await all()).every((d) => ['done', 'review'].includes(d.thread.status)))), (await all()).map((d) => d.thread.status))
    console.log(`     after ${Math.round((Date.now() - t0) / 1000)} s`)
    const msgs = (await all()).map((d) => d.messages.filter((m) => m.kind === 'error' || m.meta.reconnect || m.kind === 'text').map((m) => m.content))
    check('no error message in the threads', (await all()).every((d) => !d.messages.some((m) => m.kind === 'error')), msgs[0])
    await w.getByText('Startseite umbauen').last().click()
    await sleep(1000)
    await w.screenshot({ path: join(out, '2-continued.png') })
  } catch (err) {
    failed++
    console.error(err)
    await w.screenshot({ path: join(out, 'error.png') }).catch(() => {})
  } finally {
    await closeTestApp(app)
  }
  process.exit(failed ? 1 : 0)
})()
