// Check run "scheduled tasks on several computers": two instances on 127.0.0.1 with a stand-in for the Tailscale CLI. Creates a task
// for the Mac mini on the MacBook, runs and pauses it from there, hands a project off with and without its task, takes the Mac mini away.
// Usage (after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-schedule-devices.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const { execFileSync } = require('child_process')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-schedule-devices-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (what, ms = 15000) => {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const r = await what()
    if (r || Date.now() > end) return r
  }
}
const node = (ID, HostName, port) => ({ port, ID, HostName, DNSName: `${ID}.test.ts.net.`, OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.1'], UserID: 1 })
const BOOK = node('n-book', 'MacBook', '55651')
const MINI = node('n-mini', 'Mac mini', '55652')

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
  let miniOpen = true
  const shot = (c, name) => c.w.screenshot({ path: join(out, `${name}.png`) })
  const tasksOf = async (c, id = 'here') => (await c.inv('hub.schedules.devices')).find((d) => d.id === id)?.tasks ?? []
  const rows = (c) => c.w.getByTestId('schedule-row').allInnerTexts()
  const openList = async (c) => {
    await c.w.reload()
    await c.w.keyboard.press('Escape')
    await c.w.locator('nav').getByText('Onlineshop', { exact: true }).or(c.w.locator('nav').getByText('Hausautomation', { exact: true })).first().waitFor()
    await c.w.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
    await c.w.keyboard.type('Geplante Aufgaben')
    await c.w.getByText('Geplante Aufgaben', { exact: true }).last().click()
    await sleep(700)
  }
  const pick = async (label, option) => {
    await w.getByRole('button', { name: label, exact: true }).last().click()
    await w.getByRole('option', { name: option }).click()
  }
  try {
    const shop = await book.make('Onlineshop', '#A8357E')
    const haus = await mini.make('Hausautomation', '#2f8f4e')
    const base = { frequency: 'daily', time: '08:00', weekdays: [], mode: 'coordinator', prompt: 'Kurzer Stand bitte.' }
    await book.inv('hub.schedules.save', { ...base, projectId: shop.id, title: 'Bestellungen prüfen' })
    // A busy computer can miss the short time for an answer, and the app itself only looks again after a minute
    const look = () => Promise.all([book.inv('devices.refresh'), mini.inv('devices.refresh')])
    check('both know each other', !!(await until(async () => (await look()) && (await book.inv('hub.schedules.devices'))[1]?.state === 'ready' && (await mini.inv('hub.schedules.devices'))[1]?.state === 'ready'), 30000), await book.inv('hub.schedules.devices'))

    await openList(book)
    await w.getByRole('button', { name: 'Neue Aufgabe' }).click()
    await w.getByPlaceholder('z. B. Morgenbericht').fill('Morgenbericht')
    await w.getByRole('button', { name: 'Gerät', exact: true }).click()
    await sleep(250)
    await shot(book, '1-device-field')
    await w.getByRole('option', { name: /Mac mini/ }).click()
    check('says that the project is not there', (await w.getByText('„Onlineshop“ liegt auf MacBook, nicht auf Mac mini.').count()) === 1)
    check('and cannot be saved', await w.getByRole('button', { name: 'Speichern' }).isDisabled())
    await sleep(200)
    await shot(book, '2-project-not-there')
    await pick('Projekt', /Hausautomation/)
    await w.getByPlaceholder('Was soll jedes Mal passieren?').fill('Fasse die Nacht zusammen.')
    await w.getByRole('button', { name: 'Speichern' }).click()
    check('stored on the Mac mini only', !!(await until(async () => (await tasksOf(mini)).length === 1)) && (await tasksOf(book)).length === 1, await tasksOf(mini))
    await openList(mini)
    await until(async () => (await rows(mini)).length === 2)
    await until(async () => (await rows(book)).length === 2)
    const titles = async (c) => (await rows(c)).map((x) => x.split('\n')[0])
    check('the same list on both', JSON.stringify(await titles(book)) === JSON.stringify(await titles(mini)) && (await titles(book)).length === 2, [await titles(book), await titles(mini)])
    await shot(book, '3-list-macbook')
    await shot(mini, '3-list-mac-mini')

    const [report] = await tasksOf(mini)
    await book.inv('hub.schedules.runNow', report.id, 'n-mini')
    check('runs on the Mac mini', !!(await until(async () => (await mini.inv('chat.list', haus.id)).some((m) => m.content.includes('Fasse die Nacht')))))
    await w.getByTestId('schedule-row').filter({ hasText: 'Morgenbericht' }).getByRole('switch').click()
    check('paused from here', !!(await until(async () => (await tasksOf(mini))[0].enabled === false)))
    await w.getByTestId('schedule-row').filter({ hasText: 'Morgenbericht' }).getByRole('switch').click()
    await until(async () => (await tasksOf(mini))[0].enabled)

    // Device handoff: the question in the dialog, then without moving the task along
    await w.locator('nav').getByText('Onlineshop', { exact: true }).first().click()
    await sleep(600)
    await w.getByRole('button', { name: 'Projektoptionen' }).click()
    await w.getByRole('menuitem', { name: 'Auf anderem Gerät weitermachen' }).click()
    await w.getByTestId('move-schedules').waitFor()
    await sleep(500)
    await shot(book, '4-handoff-question')
    await w.keyboard.press('Escape')
    // Started like from the phone or the chat: the question comes as a card, and canceling moves nothing
    const card = async () => until(async () => (await book.inv('decisions.list', shop.id)).find((d) => d.status === 'open' && d.meta?.handoff))
    const answer = async (label) => {
      const d = await card()
      await book.inv('decisions.answer', d.id, d.options.find((o) => o.label === label).id)
    }
    await book.inv('handoff.start', shop.id, 'n-mini')
    await card()
    await sleep(500)
    await shot(book, '9-card')
    await answer('Abbrechen')
    await sleep(1000)
    check('card canceled: nothing moved', (await tasksOf(book))[0]?.waitsFor === null && !(await tasksOf(mini)).some((x) => x.projectId === shop.id))
    await book.inv('handoff.start', shop.id, 'n-mini')
    await answer('Hier lassen')
    await until(async () => (await tasksOf(book))[0]?.waitsFor === 'Mac mini', 40000)
    check('handed off, the task stays and waits', (await tasksOf(book))[0]?.waitsFor === 'Mac mini' && !(await tasksOf(mini)).some((x) => x.projectId === shop.id), await tasksOf(book))
    await openList(book)
    const button = w.getByRole('button', { name: 'Nach Mac mini umziehen' })
    await until(async () => (await button.count()) === 1)
    await shot(book, '5-paused')
    await button.click()
    check('moved on request, exists once', !!(await until(async () => (await tasksOf(mini)).length === 2 && (await tasksOf(book)).length === 0)), [await tasksOf(book), await tasksOf(mini)])

    // Back again with its tasks
    await until(async () => (await tasksOf(book, 'n-mini')).length === 2)
    await w.locator('nav').getByText('Onlineshop', { exact: true }).first().click()
    const back = w.getByRole('button', { name: /^(Zurückholen|Hierher holen)$/ }).first()
    await back.click()
    await w.getByRole('dialog').getByRole('button', { name: 'Dort lassen' }).waitFor()
    await sleep(300)
    await shot(book, '7-back-question')
    await w.keyboard.press('Escape')
    await sleep(1500)
    check('closing the question fetches nothing', (await tasksOf(mini)).length === 2 && !(await tasksOf(mini)).some((x) => x.waitsFor))
    // Both questions when fetching: work that only exists here, canceled at the warning
    const fs = require('node:fs')
    const here = join((await book.inv('projects.list')).find((p) => p.id === shop.id).path, 'nur-hier.md')
    fs.writeFileSync(here, 'x')
    await back.click()
    await w.getByRole('dialog').getByRole('button', { name: 'Mit umziehen' }).click()
    await w.getByTestId('handoff-changes').waitFor()
    await w.getByRole('dialog').getByRole('button', { name: 'Abbrechen' }).click()
    await sleep(1500)
    check('fetching canceled at the warning: nothing moved', fs.existsSync(here) && (await tasksOf(mini)).length === 2 && !(await tasksOf(mini)).some((x) => x.waitsFor) && (await tasksOf(book)).length === 0)
    fs.rmSync(here)
    // A file that shows up here for a moment during the transfer: the other computer starts over, and the tasks still come along
    await book.app.evaluate(({ BrowserWindow }, file) => {
      const fs = process.getBuiltinModule('node:fs')
      const { webContents } = BrowserWindow.getAllWindows()[0]
      const send = webContents.send.bind(webContents)
      globalThis.restarts = 0
      webContents.send = (channel, e, ...rest) => {
        if (e?.type === 'handoff.progress' && e.phase === 'transferring' && e.percent === 0 && !globalThis.restarts) fs.writeFileSync(file, 'x')
        if (e?.type === 'handoff.progress' && e.phase === 'failed') {
          globalThis.restarts++
          fs.rmSync(file, { force: true })
        }
        return send(channel, e, ...rest)
      }
    }, here)
    await back.click()
    await w.getByRole('dialog').getByRole('button', { name: 'Mit umziehen' }).click()
    check('fetched back with its task', !!(await until(async () => (await tasksOf(book)).some((x) => x.projectId === shop.id && x.enabled && !x.waitsFor), 40000)) && (await tasksOf(mini)).length === 1, [await tasksOf(book), await tasksOf(mini)])

    check('although the transfer started over', (await book.app.evaluate(() => globalThis.restarts)) === 1)

    // And there again, this time with the box in the dialog checked
    // The view redraws after the import and would close the menu
    await back.waitFor({ state: 'detached' })
    await sleep(1500)
    await w.getByRole('button', { name: 'Projektoptionen' }).click()
    await w.getByRole('menuitem', { name: 'Auf anderem Gerät weitermachen' }).click()
    await w.getByTestId('move-schedules').getByRole('checkbox').click()
    const dialog = w.getByRole('dialog')
    await dialog.getByRole('button', { name: /Mac mini/ }).first().click()
    // Work that only exists over there: the warning comes after the question about the tasks
    const there = (await mini.inv('projects.list')).find((p) => p.id === shop.id).path
    require('node:fs').writeFileSync(require('node:path').join(there, 'nur-dort.md'), 'x')
    const go = dialog.getByRole('button', { name: /^(Umziehen|Verschieben)$/ })
    await go.click()
    await w.getByTestId('handoff-changes').waitFor()
    await sleep(300)
    await shot(book, '8-warning-after-question')
    await w.getByRole('button', { name: 'Abbrechen' }).last().click()
    await sleep(1500)
    check('warning canceled: project and tasks stay', (await tasksOf(book)).some((x) => x.projectId === shop.id && x.enabled && !x.waitsFor) && (await tasksOf(mini)).length === 1 && require('node:fs').existsSync(require('node:path').join(there, 'nur-dort.md')), [await tasksOf(book), await tasksOf(mini)])
    await go.click()
    await w.getByRole('dialog').getByRole('button', { name: 'Trotzdem ersetzen' }).click()
    check('moved along by the box in the dialog', !!(await until(async () => (await tasksOf(mini)).filter((x) => x.enabled && !x.waitsFor).length === 2 && (await tasksOf(book)).length === 0, 40000)), [await tasksOf(book), await tasksOf(mini)])
    await openList(book)

    await closeTestApp(mini.app)
    miniOpen = false
    check('offline: still listed', !!(await until(async () => (await book.inv('hub.schedules.devices'))[1]?.state === 'offline', 30000)) && (await tasksOf(book, 'n-mini')).length === 2)
    await until(async () => (await w.getByText('Letzter bekannter Stand').count()) > 0)
    check('and locked', await w.getByTestId('schedule-row').filter({ hasText: 'Morgenbericht' }).getByRole('switch').isDisabled())
    await shot(book, '6-offline')
    for (const e of [...mini.errors, ...book.errors]) failed.push(`page error: ${e}`)
    if (failed.length) throw new Error(`${failed.length} failed: ${failed.join(', ')}`)
  } catch (e) {
    await shot(book, 'error').catch(() => {})
    throw e
  } finally {
    await Promise.all([...(miniOpen ? [closeTestApp(mini.app)] : []), closeTestApp(book.app)])
  }
  process.exit(0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
