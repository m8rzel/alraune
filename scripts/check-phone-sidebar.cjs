// Check run "phone sidebar": a desktop test instance with logos, symbols and an own order, asked the way the phone app asks.
// Usage (after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-phone-sidebar.cjs
// CHECK_HOLD=1 keeps it open until the file <CHECK_OUT>/stop exists, so the app in a simulator can connect: add the Mac
// 127.0.0.1:55631 (iPhone simulator) or 10.0.2.2:55631 (Android emulator).
const { join } = require('path')
const { existsSync, mkdirSync, mkdtempSync, writeFileSync } = require('fs')
if (process.env.CHECK_HOLD) process.env.ALRAUNE_TEST_LIMIT_MS ||= String(60 * 60_000)
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-phone-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PORT = '55631'
const DAY = '2026-12-0'

/** Stand-in for the Tailscale CLI: this device and a phone with the same login. */
function fakeTailscale(dir) {
  const user = { 1: { LoginName: 'test@example.com' } }
  const self = { ID: 'n-mac', HostName: 'Test-Mac', DNSName: 'test-mac.test.ts.net.', OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.1'], UserID: 1 }
  const phone = { ID: 'n-phone', HostName: 'Phone', DNSName: 'phone.test.ts.net.', OS: 'iOS', Online: true, TailscaleIPs: ['127.0.0.3'], UserID: 1 }
  const status = JSON.stringify({ BackendState: 'Running', Self: self, Peer: { [phone.ID]: phone }, User: user })
  const who = JSON.stringify({ UserProfile: { LoginName: 'test@example.com' }, Node: { StableID: phone.ID } })
  const cli = join(dir, 'tailscale')
  writeFileSync(cli, `#!/usr/bin/env node\nconsole.log(process.argv[2] === 'status' ? ${JSON.stringify(status)} : ${JSON.stringify(who)})\n`, { mode: 0o755 })
  return cli
}

const ask = async (channel, ...args) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/leitstand/remote/call`, { method: 'POST', headers: { 'x-leitstand': '1', 'content-type': 'application/json' }, body: JSON.stringify({ channel, args }) })
  return { status: r.status, body: await r.json() }
}

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const home = join(data, 'home')
  mkdirSync(home)
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, HOME: home, LEITSTAND_DATA_DIR: join(data, 'data'), LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: PORT, LEITSTAND_DEVICE_NAME: 'Test-Mac', LEITSTAND_TAILSCALE_CLI: fakeTailscale(data) }
  })
  let failed = 0
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed++
  }
  try {
    const w = await app.firstWindow()
    w.setDefaultTimeout(10000)
    await sleep(1500)
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    const setPref = (key, value) => w.evaluate(([k, v]) => localStorage.setItem(`leitstand.${k}`, JSON.stringify(v)), [key, value])
    await setPref('onboardingDone', true)
    await setPref('language', 'de')
    await inv('ui.setLocale', 'de').catch(() => {})
    const logo = (draw) =>
      w.evaluate((code) => {
        const c = document.createElement('canvas')
        c.width = c.height = 256
        new Function('g', code)(c.getContext('2d'))
        return c.toDataURL('image/png')
      }, draw)
    const make = async (name, color, pinned) => {
      const path = join(home, name)
      mkdirSync(path)
      const p = await inv('projects.create', { name, path, color })
      if (pinned) await inv('projects.update', p.id, { pinned: true })
      await sleep(30)
      return p
    }
    const shop = await make('Onlineshop', '#A8357E', true)
    const garden = await make('Gartenplaner', '#2f8f4e', true)
    const travel = await make('Reiseplaner', '#3e63ff', true)
    const blog = await make('Blog', '#8a5cf6', false)
    const weather = await make('Wetterstation', '#0e8aa0', false)
    await inv('projects.setIcon', shop.id, await logo("g.fillStyle='#A8357E';g.beginPath();g.roundRect(0,0,256,256,56);g.fill();g.strokeStyle='#fff';g.lineWidth=20;g.strokeRect(66,104,124,92);g.beginPath();g.arc(128,104,34,Math.PI,0);g.stroke()"))
    await inv('projects.setIcon', weather.id, await logo("g.fillStyle='#ffc83d';g.beginPath();g.arc(104,104,70,0,7);g.fill();g.fillStyle='#7fb6d9';g.beginPath();g.arc(110,170,46,0,7);g.arc(160,156,58,0,7);g.arc(204,178,38,0,7);g.fill()"))
    const page = join(data, 'Startseite.html')
    writeFileSync(page, '<!doctype html><meta charset=utf-8><h1>Startseite</h1>')
    const pinned = await inv('hub.artifacts.importFile', { projectId: shop.id, filePath: page, title: 'Startseite Entwurf', source: 'upload' })
    const opened = await inv('hub.artifacts.importFile', { projectId: blog.id, filePath: page, title: 'Blog-Vorlage', source: 'upload' })
    await inv('hub.library.setPin', pinned.id, { type: 'design', at: `${DAY}1T10:00:00.000Z` })
    await inv('threads.start', { projectId: shop.id, title: 'Warenkorb umbauen', prompt: 'Bitte den Warenkorb umbauen', harness: 'claude-code' })
    await inv('inbox.ensure')
    await inv('threads.start', { projectId: 'prj_inbox', title: 'Rezept für Sonntag', prompt: 'Was koche ich Sonntag?', harness: 'claude-code' })
    await setPref('projectOrder', [travel.id, shop.id, garden.id])
    await setPref('projectSymbols', { [travel.id]: 'globe', [garden.id]: 'leaf' })
    await setPref('libraryOpened', [{ key: opened.id, title: 'Blog-Vorlage', projectId: blog.id, type: 'design', at: new Date().toISOString() }])
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1180, 860))

    for (const theme of ['light', 'dark']) {
      await setPref('theme', theme)
      await w.reload()
      await sleep(2500)
      await w.keyboard.press('Escape')
      await w.screenshot({ path: join(out, `desktop-sidebar-${theme}.png`) })
      await w.getByRole('navigation', { name: 'Navigation' }).getByRole('button', { name: 'Projekte', exact: true }).first().click()
      await sleep(800)
      await w.screenshot({ path: join(out, `desktop-projects-${theme}.png`) })
    }

    const view = (await ask('sidebar.view')).body.result
    check('the phone gets the own order', JSON.stringify(view?.order) === JSON.stringify([travel.id, shop.id, garden.id]), view)
    check('and the symbols', view?.symbols[travel.id] === 'globe' && view?.symbols[garden.id] === 'leaf', view?.symbols)
    check('pinned and opened artifacts', view?.pins[0]?.key === pinned.id && view?.opened[0]?.key === opened.id, view)
    check('versions only for projects with an own image', JSON.stringify(Object.keys(view?.images ?? {}).sort()) === JSON.stringify([shop.id, weather.id].sort()), view?.images)
    const images = (await ask('sidebar.images', [shop.id, weather.id, blog.id])).body.result
    const width = await w.evaluate(async (src) => {
      const img = new Image()
      img.src = src
      await img.decode()
      return img.naturalWidth
    }, images[shop.id])
    check('images are scaled down', Object.keys(images).length === 2 && width === 120, { width, count: Object.keys(images).length })
    check('nobody from outside can report a sidebar', (await ask('sidebar.report', {})).status === 403)
    const events = await (await fetch(`http://127.0.0.1:${PORT}/leitstand/remote/events?after=0&wait=0`, { headers: { 'x-leitstand': '1' } })).json()
    const before = events.seq
    await inv('sidebar.report', { ...view, pins: undefined, images: undefined, order: [shop.id, travel.id, garden.id] })
    const after = await (await fetch(`http://127.0.0.1:${PORT}/leitstand/remote/events?after=${before}&wait=2`, { headers: { 'x-leitstand': '1' } })).json()
    check('a new order reaches the phone at once', after.events.some((e) => e.type === 'sidebar.updated'), after)
    await inv('sidebar.report', { ...view, pins: undefined, images: undefined })

    if (process.env.CHECK_HOLD) {
      console.log(`holding on port ${PORT}`)
      while (!existsSync(join(out, 'stop'))) await sleep(500)
    }
  } finally {
    await closeTestApp(app)
  }
  process.exit(failed ? 1 : 0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
