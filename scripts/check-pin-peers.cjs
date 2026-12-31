// Check run "pin projects of the other computer": two instances on 127.0.0.1 with a stand-in for the Tailscale CLI. Pins a project
// of the Mac mini on the MacBook, sorts it, opens it by key, takes the Mac mini away and back, deletes one there, brings one here.
// Usage (after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-pin-peers.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const { execFileSync } = require('child_process')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-pin-peers-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms = 15000) => {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const r = await what()
    if (r || Date.now() > end) return r
  }
}
const node = (ID, HostName, port) => ({ port, ID, HostName, DNSName: `${ID}.test.ts.net.`, OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.1'], UserID: 1 })
const BOOK = node('n-book', 'MacBook', '55641')
const MINI = node('n-mini', 'Mac mini', '55642')

async function start(self, other, data) {
  const home = join(data, 'home')
  mkdirSync(home, { recursive: true })
  const who = JSON.stringify({ UserProfile: { LoginName: 'test@example.com' }, Node: { StableID: other.ID } })
  const cli = join(data, 'tailscale')
  /** name: what the other computer is called from now on */
  const answer = (name) => {
    const status = JSON.stringify({ BackendState: 'Running', Self: self, Peer: { [other.ID]: { ...other, HostName: name } }, User: { 1: { LoginName: 'test@example.com' } } })
    writeFileSync(cli, `#!/usr/bin/env node\nconsole.log(process.argv[2] === 'status' ? ${JSON.stringify(status)} : ${JSON.stringify(who)})\n`, { mode: 0o755 })
  }
  answer(other.HostName)
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, HOME: home, LEITSTAND_DATA_DIR: join(data, 'data'), LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: self.port, LEITSTAND_DEVICE_NAME: self.HostName, LEITSTAND_TAILSCALE_CLI: cli }
  })
  const w = await app.firstWindow()
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  w.setDefaultTimeout(8000)
  const answers = (port) => fetch(`http://127.0.0.1:${port}/leitstand/hello`).then(() => true, () => false)
  if (!(await until(() => answers(self.port)))) throw new Error(`${self.HostName}: peer server did not start`)
  // macOS has only one loopback address: both listen there on their own port and from now on look for the other one on its port
  await app.evaluate((_e, port) => void (process.env.LEITSTAND_PEER_PORT = port), other.port)
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  await w.evaluate(() => {
    localStorage.setItem('leitstand.onboardingDone', 'true')
    localStorage.setItem('leitstand.language', JSON.stringify('de'))
  })
  await inv('ui.setLocale', 'de').catch(() => {})
  const make = async (name, color) => {
    const path = join(home, 'Projekte', name)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'README.md'), `# ${name}\n`)
    execFileSync('git', ['init', '-q', path])
    return inv('projects.create', { name, path, color })
  }
  return { app, w, inv, errors, make, answer }
}

;(async () => {
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const root = mkdtempSync(join(out, 'data-'))
  const [book, mini] = await Promise.all([start(BOOK, MINI, join(root, 'book')), sleep(300).then(() => start(MINI, BOOK, join(root, 'mini')))])
  const { w } = book
  const shot = (name) => w.screenshot({ path: join(out, `${name}.png`) })
  /** Rows of a group in the sidebar, by its heading */
  const rows = (heading) =>
    w.evaluate((h) => {
      const b = [...document.querySelectorAll('nav button[aria-expanded]')].find((x) => x.textContent.trim() === h)
      if (!b) return null
      return [...b.parentElement.querySelectorAll('[role=button][aria-label^="Projekt "]')].map((r) => r.getAttribute('aria-label').slice(8))
    }, heading)
  const row = (name) => w.locator(`nav [role=button][aria-label="Projekt ${name}"]`)
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const expectRows = async (name, heading, want) => check(name, !!(await until(async () => same(await rows(heading), want), 8000)), await rows(heading))
  const choose = async (name, entry) => {
    await row(name).click({ button: 'right' })
    await w.getByRole('menuitem', { name: entry }).click()
  }
  const theme = async (v) => {
    await w.evaluate((v) => localStorage.setItem('leitstand.theme', JSON.stringify(v)), v)
    await w.reload()
    await row('Flip-Movie').waitFor()
    await sleep(1200)
  }
  try {
    const flip = await mini.make('Flip-Movie', '#3e63ff')
    const garden = await mini.make('Gartenplaner', '#2f8f4e')
    await mini.make('Wetterstation', '#0e8aa0')
    const logo = await mini.w.evaluate(() => {
      const c = document.createElement('canvas')
      c.width = c.height = 128
      const g = c.getContext('2d')
      g.fillStyle = '#e4572e'
      g.beginPath()
      g.roundRect(0, 0, 128, 128, 28)
      g.fill()
      g.fillStyle = '#fff'
      g.beginPath()
      g.moveTo(46, 34)
      g.lineTo(98, 64)
      g.lineTo(46, 94)
      g.fill()
      return c.toDataURL('image/png')
    })
    await mini.inv('projects.setIcon', flip.id, logo)
    for (const [name, color] of [['Onlineshop', '#A8357E'], ['Reiseplaner', '#8a5cf6']]) await book.inv('projects.update', (await book.make(name, color)).id, { pinned: true })
    await book.make('Hausautomation', '#b7791f')
    await book.inv('devices.refresh')
    await until(async () => (await book.inv('peers.projects')).length === 3)
    await w.reload()
    await row('Flip-Movie').waitFor()
    await sleep(1000)

    await row('Flip-Movie').click({ button: 'right' })
    await w.getByRole('menuitem', { name: 'Anheften' }).waitFor()
    await shot('1-menu')
    await w.getByRole('menuitem', { name: 'Anheften' }).click()
    await expectRows('pinned: with the pinned ones', 'Angepinnt', ['Flip-Movie', 'Onlineshop', 'Reiseplaner'])
    check('and only once', (await row('Flip-Movie').count()) === 1)
    check('no longer in the group of its computer', same((await rows('Auf Mac mini'))?.sort(), ['Gartenplaner', 'Wetterstation']), await rows('Auf Mac mini'))
    check('with its logo', (await row('Flip-Movie').locator('img').count()) === 1)
    check('nothing changed on the Mac mini', (await mini.inv('projects.list')).every((p) => !p.pinned))
    await choose('Gartenplaner', 'Anheften')
    await until(async () => (await rows('Angepinnt'))?.length === 4)

    const [from, to] = [await row('Flip-Movie').boundingBox(), await row('Onlineshop').boundingBox()]
    await w.mouse.move(from.x + 80, from.y + from.height / 2)
    await w.mouse.down()
    await w.mouse.move(from.x + 80, to.y, { steps: 8 })
    await w.mouse.move(from.x + 80, to.y + to.height - 4, { steps: 4 })
    await w.mouse.up()
    const sorted = ['Gartenplaner', 'Onlineshop', 'Flip-Movie', 'Reiseplaner']
    await expectRows('dragged between the own ones', 'Angepinnt', sorted)
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+3' : 'Control+3')
    check('opens by key', !!(await until(async () => (await w.getByTestId('peer-banner').count()) === 1, 5000)))
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+n' : 'Control+n')
    for (const v of ['light', 'dark']) {
      await theme(v)
      await shot(`2-pinned-${v}`)
    }

    await mini.inv('remote.setEnabled', false)
    await mini.inv('projects.update', flip.id, {})
    check('shown as offline', !!(await until(async () => (await row('Flip-Movie').getByText('Offline').count()) === 1, 30000)))
    await expectRows('in the same place', 'Angepinnt', sorted)
    for (const v of ['dark', 'light']) {
      await theme(v)
      await shot(`3-offline-${v}`)
    }
    await expectRows('also after a reload', 'Angepinnt', sorted)
    check('still with its logo', (await row('Flip-Movie').locator('img').count()) === 1)
    await row('Flip-Movie').click()
    await sleep(1200)
    await shot('4-offline-open')
    await row('Flip-Movie').click({ button: 'right' })
    await sleep(300)
    await shot('5-offline-menu')
    await w.keyboard.press('Escape')
    await w.locator('nav').getByText('Projekte', { exact: true }).first().click()
    await sleep(600)
    await shot('6-projects-page')

    await mini.inv('projects.delete', garden.id)
    await mini.inv('remote.setEnabled', true)
    // Switched off over there is only asked again after a minute; a new name connects at once
    book.answer('Mac mini M4')
    await book.inv('devices.refresh')
    check('back again', !!(await until(async () => (await row('Flip-Movie').count()) === 1 && (await row('Flip-Movie').getByText('Offline').count()) === 0, 20000)))
    await expectRows('deleted there: gone here', 'Angepinnt', sorted.filter((n) => n !== 'Gartenplaner'))

    await book.inv('peers.bringHere', flip.id)
    const own = await until(async () => (await book.inv('projects.list')).find((p) => p.id === flip.id && !p.lockedByDevice), 40000)
    check('brought here: its own row is pinned', !!own?.pinned, own)
    await expectRows('in the same place, once', 'Angepinnt', sorted.filter((n) => n !== 'Gartenplaner'))
    check('without a device mark', !!(await until(async () => (await row('Flip-Movie').locator('[role=img][aria-label*="Mac mini"]').count()) === 0, 8000)))
    await shot('7-brought-here')
    await choose('Flip-Movie', 'Loslösen')
    await expectRows('unpinned', 'Angepinnt', sorted.filter((n) => n !== 'Gartenplaner' && n !== 'Flip-Movie'))
    for (const e of [...book.errors, ...mini.errors]) failed.push(`page error: ${e}`)
    if (failed.length) throw new Error(`${failed.length} failed: ${failed.join(', ')}`)
  } catch (e) {
    await shot('error').catch(() => {})
    throw e
  } finally {
    await Promise.all([closeTestApp(book.app), closeTestApp(mini.app)])
  }
  process.exit(0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
