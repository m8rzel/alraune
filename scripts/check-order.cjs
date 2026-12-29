// Check run "order": several projects work at the same time and get messages in turn – sidebar and Projects page must stay calm.
// Usage (after npx electron-vite build): like scripts/check-runa.cjs
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-order.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, readdirSync } = require('fs')
const repo = process.env.CHECK_REPO || join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const Database = require(join(__dirname, '..', 'node_modules/better-sqlite3'))
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-order-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const names = ['alpha', 'beta', 'gamma', 'delta', 'epsilon']

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55621' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(30000)
  let failed = 0
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${JSON.stringify(got)}`)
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
    for (const name of names) ps.push(await inv('projects.create', { name, path: mkdtempSync(join(out, 'project-')) }))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1360, 900))
    await w.reload()
    await sleep(2000)
    await w.keyboard.press('Escape')
    await w.getByRole('button', { name: 'Projekte', exact: true }).first().click()
    await sleep(800)
    const db = new Database(join(data, readdirSync(data).find((f) => /\.(db|sqlite3?)$/.test(f))))
    const send = (e) => app.evaluate(({ BrowserWindow }, e) => BrowserWindow.getAllWindows()[0].webContents.send('leitstand:event', e), e)
    const message = async (p) => {
      db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), p.id)
      await send({ type: 'projects.changed' })
    }
    // Watches every frame: order changes and how far rows leave their list
    const watch = () =>
      w.evaluate((names) => {
        const res = (window.orderWatch = { sidebar: 0, page: 0, moved: 0, stop: false })
        const rowsOf = (root) => names.map((n) => [n, [...root.querySelectorAll('span')].find((x) => x.childElementCount === 0 && x.textContent === n)?.getBoundingClientRect()]).filter((x) => x[1])
        const first = {}
        const last = {}
        const frame = () => {
          for (const [k, root] of [['sidebar', document.querySelector('nav')], ['page', document.querySelector('main')]]) {
            const rows = rowsOf(root)
            for (const [n, r] of rows) {
              const f = (first[k + n] ??= r)
              res.moved = Math.max(res.moved, Math.round(Math.hypot(r.x - f.x, r.y - f.y)))
            }
            const o = rows.sort((a, b) => a[1].y - b[1].y || a[1].x - b[1].x).map((x) => x[0]).join()
            if (last[k] && last[k] !== o) res[k]++
            last[k] = o
          }
          res.stop || requestAnimationFrame(frame)
        }
        frame()
      }, names)
    const result = () => w.evaluate(() => ((window.orderWatch.stop = true), { ...window.orderWatch }))

    for (const p of ps) await send({ type: 'coordinator.busy', projectId: p.id, busy: true })
    await sleep(3500)
    await message(ps[4])
    await sleep(600)
    await watch()
    for (let i = 0; i < 16; i++) {
      await message(ps[i % 4])
      await sleep(90)
    }
    await sleep(500)
    const calm = await result()
    await w.screenshot({ path: join(out, 'projects.png') })
    check('working projects keep their place', !calm.sidebar && !calm.page && !calm.moved, calm)

    for (const p of ps) await send({ type: 'coordinator.busy', projectId: p.id, busy: false })
    await message(ps[1])
    await sleep(700)
    const top = await w.evaluate(() => document.querySelector('main [aria-label^="Projekt "]')?.getAttribute('aria-label'))
    check('afterwards the one with the latest message is on top', top === 'Projekt beta', top)
  } finally {
    await closeTestApp(app)
  }
  process.exit(failed ? 1 : 0)
})().catch((e) => (console.error(e), process.exit(1)))
