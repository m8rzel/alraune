// Check run "new project on another computer": two instances on 127.0.0.1 with a stand-in for the Tailscale CLI and for gh. Creates
// projects on the Mac mini from the dialog on the MacBook (folder, GitHub), breaks the connection in the middle, takes the Mac mini away.
// Usage (after npx electron-vite build), about 75 s, 30 of them waiting for the broken connection:
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-new-project-device.cjs
const { join } = require('path')
const { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } = require('fs')
const { execFileSync } = require('child_process')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-new-project-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms = 15000) => {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const r = await what()
    if (r || Date.now() > end) return r
  }
}
const node = (ID, HostName, port) => ({ port, ID, HostName, DNSName: `${ID}.test.ts.net.`, OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.1'], UserID: 1 })
const BOOK = node('n-book', 'MacBook', '55661')
const MINI = node('n-mini', 'Mac mini', '55662')

/** gh of one computer: `signedout` in its folder = not signed in, `slow` = the clone never ends by itself */
function fakeGh(data) {
  const source = join(data, 'source')
  mkdirSync(source, { recursive: true })
  if (!existsSync(join(source, '.git'))) {
    execFileSync('git', ['init', '-q', '-b', 'main', source])
    execFileSync('git', ['-C', source, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'])
  }
  const repos = ['mini/rezepte', 'mini/wetterstation', 'mini/fotobuch'].map((nameWithOwner, i) => ({ nameWithOwner, isPrivate: i < 2, updatedAt: '2026-12-01T00:00:00Z' }))
  writeFileSync(join(data, 'gh'), `#!/bin/sh
case "$1 $2" in
  "auth status") [ -f "${data}/signedout" ] && { echo "You are not logged into any GitHub hosts." >&2; exit 1; }; echo "Logged in to github.com account mini (keyring)";;
  "repo list") echo '${JSON.stringify(repos)}';;
  "repo clone") [ -f "${data}/slow" ] && { mkdir -p "$4"; sleep 40; exit 1; }; git clone -q "${source}" "$4";;
esac
`, { mode: 0o755 })
  return join(data, 'gh')
}

async function start(self, other, data) {
  mkdirSync(join(data, 'home', 'Projekte'), { recursive: true })
  const home = realpathSync(join(data, 'home'))
  const cli = join(data, 'tailscale')
  const status = { BackendState: 'Running', Self: self, Peer: { [other.ID]: other }, User: { 1: { LoginName: 'test@example.com' } } }
  const who = { UserProfile: { LoginName: 'test@example.com' }, Node: { StableID: other.ID } }
  // The other one only appears once this instance looks on the right port (below), otherwise it may find itself under that name
  const ready = join(data, 'ready')
  rmSync(ready, { force: true })
  const alone = { ...status, Peer: {} }
  writeFileSync(cli, `#!/usr/bin/env node\nconsole.log(process.argv[2] === 'status' ? (require('fs').existsSync(${JSON.stringify(ready)}) ? ${JSON.stringify(JSON.stringify(status))} : ${JSON.stringify(JSON.stringify(alone))}) : ${JSON.stringify(JSON.stringify(who))})\n`, { mode: 0o755 })
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, HOME: home, LEITSTAND_DATA_DIR: join(data, 'data'), LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: self.port, LEITSTAND_DEVICE_NAME: self.HostName, LEITSTAND_TAILSCALE_CLI: cli, LEITSTAND_GH_BIN: fakeGh(data) }
  })
  const w = await app.firstWindow()
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  w.setDefaultTimeout(8000)
  if (!(await until(() => fetch(`http://127.0.0.1:${self.port}/leitstand/hello`).then(() => true, () => false)))) throw new Error(`${self.HostName}: peer server did not start`)
  // macOS has only one loopback address: both listen there on their own port and from now on look for the other one on its port
  await app.evaluate((_e, port) => void (process.env.LEITSTAND_PEER_PORT = port), other.port)
  writeFileSync(ready, '')
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  await w.evaluate(() => {
    localStorage.setItem('leitstand.onboardingDone', 'true')
    localStorage.setItem('leitstand.language', JSON.stringify('de'))
  })
  await inv('ui.setLocale', 'de').catch(() => {})
  return { app, w, inv, errors, data, projects: join(home, 'Projekte') }
}
module.exports = { start, until, sleep, BOOK, MINI, closeTestApp }

async function main() {
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const root = mkdtempSync(join(out, 'data-'))
  const book = await start(BOOK, MINI, join(root, 'book'))
  let mini
  let miniOpen = false
  const { w } = book
  const dialog = w.getByRole('dialog', { name: 'Neues Projekt' })
  const shot = async (name) => {
    for (const dark of [false, true]) {
      await w.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark)
      await sleep(200)
      await w.screenshot({ path: join(out, `${name}-${dark ? 'dark' : 'light'}.png`) })
    }
    await w.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  const open = async () => {
    await w.locator('nav').getByText('Runa').first().waitFor()
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+n' : 'Control+Shift+n')
    await dialog.waitFor()
  }
  const device = async (name) => {
    await dialog.getByRole('button', { name: 'Gerät', exact: true }).click()
    await w.getByRole('option', { name }).click()
  }
  const state = async () => (await book.inv('projects.devices'))[1]?.state
  const look = () => Promise.all([book.inv('devices.refresh'), mini.inv('devices.refresh')])
  const names = async (c) => (await c.inv('projects.list')).map((p) => p.name).sort()
  const opened = (name) => until(async () => (await dialog.count()) === 0 && (await w.locator('main, body').first().innerText()).includes(name))
  try {
    await w.reload()
    await open()
    await sleep(500)
    check('without another computer: no device field, old tab name', (await dialog.getByRole('button', { name: 'Gerät', exact: true }).count()) === 0 && (await dialog.getByRole('tab', { name: 'Ordner auf diesem Mac' }).count()) === 1)
    await w.keyboard.press('Escape')
    mini = await start(MINI, BOOK, join(root, 'mini'))
    miniOpen = true
    for (const p of ['Hausautomation', 'Kundenseite', 'Notizen']) mkdirSync(join(mini.projects, p))
    await mini.inv('projects.create', { name: 'Hausautomation', path: join(mini.projects, 'Hausautomation'), color: '#2E7D57' })
    check('both know each other', !!(await until(async () => (await look()) && (await state()) === 'ready', 30000)), await book.inv('projects.devices'))

    // Folder: another path per computer, browse there, create a folder there
    await open()
    await dialog.getByPlaceholder('z. B. atelier').fill('Gartenplaner')
    await dialog.getByPlaceholder('/Users/…/Projekte/name').fill('/nur/auf/dem/macbook')
    await dialog.getByRole('button', { name: 'Gerät', exact: true }).click()
    await sleep(200)
    await shot('1-device')
    await w.getByRole('option', { name: /Mac mini/ }).click()
    check('tab is called "Ordner"', (await dialog.getByRole('tab', { name: 'Ordner', exact: true }).count()) === 1)
    check('the path is not taken along', (await dialog.getByPlaceholder('Ordner auf Mac mini wählen').inputValue()) === '' && (await dialog.getByRole('button', { name: 'Projekt anlegen' }).isDisabled()))
    await dialog.getByRole('button', { name: 'Wählen' }).click()
    const picker = w.getByTestId('folder-picker')
    await picker.getByText('Kundenseite').waitFor()
    await sleep(250)
    await shot('2-folders')
    await picker.getByText('Neuer Ordner hier').click()
    await picker.getByPlaceholder('Name des Ordners').fill('Gartenplaner')
    await picker.getByRole('button', { name: 'Erstellen' }).click()
    await w.getByRole('button', { name: '„Gartenplaner“ verwenden' }).click()
    check('path from there', (await dialog.getByPlaceholder('Ordner auf Mac mini wählen').inputValue()) === join(mini.projects, 'Gartenplaner'))
    await sleep(200)
    await shot('3-filled')
    await dialog.getByRole('button', { name: 'Projekt anlegen' }).click()
    check('created there and opened here', !!(await opened('Gartenplaner')) && (await names(mini)).includes('Gartenplaner'), await names(mini))
    check('no second project here', !(await names(book)).includes('Gartenplaner'), await names(book))
    await sleep(600)
    await shot('4-opened')
    const garden = (await mini.inv('projects.list')).find((p) => p.name === 'Gartenplaner')
    await book.inv('threads.start', { projectId: garden.id, title: 'Erster Thread', prompt: 'Hallo' })
    check('threads run there', (await mini.inv('threads.list', garden.id)).length === 1)

    // GitHub with the sign-in over there
    writeFileSync(join(mini.data, 'signedout'), '')
    await open()
    await dialog.getByRole('tab', { name: 'Von GitHub' }).click()
    await device(/Mac mini/)
    await dialog.getByText('Auf Mac mini nicht bei GitHub angemeldet').waitFor()
    // Each computer keeps its own clone folder when switching back and forth
    await dialog.getByText(mini.projects, { exact: true }).waitFor()
    await device(/MacBook/)
    await sleep(600)
    check('clone folder of this computer after switching back', (await dialog.getByText(mini.projects, { exact: true }).count()) === 0 && (await dialog.getByText(book.projects, { exact: true }).count()) === 1, await dialog.innerText())
    await device(/Mac mini/)
    await dialog.getByText('Auf Mac mini nicht bei GitHub angemeldet').waitFor()
    await dialog.getByText(mini.projects, { exact: true }).waitFor()
    await sleep(250)
    await shot('5-github-signed-out')
    rmSync(join(mini.data, 'signedout'))
    await dialog.getByRole('button', { name: 'Neu laden' }).click()
    await dialog.getByRole('option', { name: /rezepte/ }).click()
    await sleep(250)
    await shot('6-github')
    await dialog.getByRole('button', { name: 'Klonen und anlegen' }).click()
    check('cloned there', !!(await opened('rezepte')) && existsSync(join(mini.projects, 'rezepte', '.git')) && !(await names(book)).includes('rezepte'), readdirSync(mini.projects))

    // The Mac mini goes away in the middle of a clone
    writeFileSync(join(mini.data, 'slow'), '')
    await open()
    await dialog.getByRole('tab', { name: 'Von GitHub' }).click()
    await device(/Mac mini/)
    await dialog.getByRole('option', { name: /wetterstation/ }).click()
    await dialog.getByRole('button', { name: 'Klonen und anlegen' }).click()
    await until(() => readdirSync(mini.projects).some((f) => f.startsWith('.alraune-clone-')))
    // Like a power cut: no chance to answer or to clean up
    const child = mini.app.process()
    child.kill('SIGKILL')
    await closeTestApp(mini.app)
    miniOpen = false
    await dialog.getByText('Die Verbindung zu Mac mini ist abgebrochen.').waitFor({ timeout: 60000 })
    check('inputs stay', (await dialog.getByRole('button', { name: 'Gerät', exact: true }).innerText()).includes('Mac mini') && (await dialog.getByText('mini/wetterstation').count()) + (await dialog.getByText('Projekte/wetterstation').count()) > 0)
    await dialog.getByRole('button', { name: 'Gerät', exact: true }).click()
    await sleep(200)
    await shot('7-offline')
    check('offline: visible, not selectable', (await w.getByRole('option', { name: /Mac mini.*nicht erreichbar/s }).count()) === 1)
    await w.keyboard.press('Escape')
    await sleep(200)
    check('Escape closes only the list', (await w.getByRole('option').count()) === 0 && (await dialog.count()) === 1)
    rmSync(join(mini.data, 'slow'))
    mini = await start(MINI, BOOK, mini.data)
    miniOpen = true
    check('nothing half is left', JSON.stringify(readdirSync(mini.projects).sort()) === JSON.stringify(['Gartenplaner', 'Hausautomation', 'Kundenseite', 'Notizen', 'rezepte']), readdirSync(mini.projects))
    await until(async () => (await look()) && (await state()) === 'ready', 30000)
    const again = dialog.getByRole('button', { name: 'Klonen und anlegen' })
    await until(() => again.isEnabled())
    await again.click()
    check('the second try creates one', !!(await opened('wetterstation')) && (await names(mini)).filter((x) => x === 'wetterstation').length === 1, await names(mini))

    // On this computer, as before. The chat of the project just opened takes the focus once it is there
    await sleep(1000)
    await open()
    mkdirSync(join(book.projects, 'laden'))
    await dialog.getByPlaceholder('z. B. atelier').fill('Laden')
    await dialog.getByPlaceholder('/Users/…/Projekte/name').fill(join(book.projects, 'laden'))
    await dialog.getByRole('button', { name: 'Projekt anlegen' }).click()
    check('created here only', !!(await opened('Laden')) && (await names(book)).includes('Laden') && !(await names(mini)).includes('Laden'), [await names(book), await names(mini)])
    for (const e of [...mini.errors, ...book.errors]) failed.push(`page error: ${e}`)
    if (failed.length) throw new Error(`${failed.length} failed: ${failed.join(', ')}`)
  } catch (e) {
    await w.screenshot({ path: join(out, 'error.png') }).catch(() => {})
    throw e
  } finally {
    await Promise.all([...(miniOpen ? [closeTestApp(mini.app)] : []), closeTestApp(book.app)])
  }
}
if (require.main === module)
  main().then(
    () => process.exit(0),
    (e) => {
      console.error(e)
      process.exit(1)
    }
  )
