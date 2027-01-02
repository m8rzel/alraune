// Check run "changes at the target of a device handoff": two instances on this computer with throwaway folders.
// Hands a project over and back, changes it on the wrong side and looks at the question in the window.
// Usage (after npx electron-vite build): PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-handoff-changes.cjs
const { join } = require('path')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('fs')
const { execFileSync } = require('child_process')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-handoff-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
// Both listen on 127.0.0.1 with their own port; 127.0.0.2 stands for "the other one" and is redirected in the main process.
const NODES = [
  { ID: 'n-book', HostName: 'MacBook', port: 55631 },
  { ID: 'n-mini', HostName: 'Mac mini', port: 55632 }
]
const node = (n, ip) => ({ ID: n.ID, HostName: n.HostName, DNSName: `${n.HostName.toLowerCase().replace(' ', '-')}.test.ts.net.`, OS: 'macOS', Online: true, TailscaleIPs: [ip], UserID: 1 })

async function start(self, other, data) {
  const home = join(data, 'home')
  mkdirSync(home, { recursive: true })
  const status = { BackendState: 'Running', Self: node(self, '127.0.0.1'), Peer: { [other.ID]: node(other, '127.0.0.2') }, User: { 1: { LoginName: 'test@example.com' } } }
  const cli = join(data, 'tailscale')
  writeFileSync(cli, `#!/usr/bin/env node\nconsole.log(process.argv[2] === 'status' ? ${JSON.stringify(JSON.stringify(status))} : JSON.stringify({ UserProfile: { LoginName: 'test@example.com' }, Node: { StableID: '${other.ID}' } }))\n`, { mode: 0o755 })
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, HOME: home, LEITSTAND_DATA_DIR: join(data, 'data'), LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: String(self.port), LEITSTAND_DEVICE_NAME: self.HostName, LEITSTAND_TAILSCALE_CLI: cli }
  })
  await app.evaluate((_, [from, to]) => {
    const real = globalThis.fetch
    globalThis.fetch = (url, init) => real(typeof url === 'string' ? url.replace(`http://127.0.0.2:${from}`, `http://127.0.0.1:${to}`) : url, init)
    const http = process.getBuiltinModule('node:http')
    const request = http.request
    http.request = (o, ...rest) => request(o?.host === '127.0.0.2' ? { ...o, host: '127.0.0.1', port: to } : o, ...rest)
    process.getBuiltinModule('node:module').syncBuiltinESMExports()
  }, [self.port, other.port])
  const w = await app.firstWindow()
  w.setDefaultTimeout(8000)
  await sleep(1000)
  await w.evaluate(() => {
    localStorage.setItem('leitstand.onboardingDone', 'true')
    localStorage.setItem('leitstand.language', JSON.stringify('de'))
  })
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  await inv('ui.setLocale', 'de').catch(() => {})
  return { app, w, inv, home }
}

;(async () => {
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const until = async (what, ms = 15000) => {
    const end = Date.now() + ms
    for (;;) {
      const r = await what()
      if (r || Date.now() > end) return r
      await sleep(150)
    }
  }
  const root = mkdtempSync(join(out, 'data-'))
  const [book, mini] = await Promise.all([start(NODES[0], NODES[1], join(root, 'book')), start(NODES[1], NODES[0], join(root, 'mini'))])
  const shot = (d, name) => d.w.screenshot({ path: join(out, `${name}.png`) })
  try {
    const dir = join(book.home, 'Projekte', 'onlineshop')
    mkdirSync(join(dir, 'src'), { recursive: true })
    for (const f of ['README.md', 'src/warenkorb.ts', 'src/kasse.ts']) writeFileSync(join(dir, f), `// ${f}\n`)
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'add', '.')
    git(dir, 'commit', '-q', '-m', 'Start')
    const shop = await book.inv('projects.create', { name: 'Onlineshop', path: dir, color: '#A8357E' })
    const lockOf = async (d) => (await d.inv('projects.list')).find((p) => p.id === shop.id)?.lockedByDevice
    const ready = (d, id) => until(async () => (await d.inv('devices.refresh')).some((x) => x.id === id && x.leitstandRunning), 30000)
    check('both see each other', (await ready(book, 'n-mini')) && (await ready(mini, 'n-book')))
    // There and back with work on the active side only: no question
    check('first handoff without a question', (await book.inv('handoff.start', shop.id, 'n-mini', { ask: true })) === null)
    const there = (await mini.inv('projects.list')).find((p) => p.id === shop.id).path
    writeFileSync(join(there, 'src/kasse.ts'), '// auf dem Mac mini weitergearbeitet\n')
    check('taking back without a question', (await book.inv('handoff.reclaim', shop.id, { ask: true })) === null)
    check('and it is here again', await until(async () => !(await lockOf(book))))
    writeFileSync(join(dir, 'README.md'), 'auf dem MacBook weitergearbeitet\n')

    // Changes on the Mac mini, where the project is locked
    writeFileSync(join(there, 'angebot.md'), 'nur auf dem Mac mini\n')
    writeFileSync(join(there, 'src/warenkorb.ts'), '// von Hand geändert\n')
    git(there, 'add', 'src/warenkorb.ts')
    git(there, 'commit', '-q', '-m', 'Rabatt')
    // The same calls as the phone app
    const phone = async (channel, ...args) => {
      const r = await fetch(`http://127.0.0.1:${NODES[0].port}/leitstand/remote/call`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-leitstand': '1' }, body: JSON.stringify({ channel, args }) })
      const body = await r.json()
      if (!r.ok) throw new Error(JSON.stringify(body))
      return body.result
    }
    const openCard = async () => (await phone('decisions.list', shop.id)).find((d) => d.status === 'open')
    await phone('handoff.start', shop.id, 'n-mini')
    const card = await openCard()
    check('phone: a question card, nothing moved', /Auf Mac mini gibt es Änderungen/.test(card?.question ?? '') && !(await lockOf(book)), card)

    await book.w.reload()
    await sleep(1500)
    await book.w.keyboard.press('Escape')
    await book.w.getByText('Onlineshop', { exact: true }).first().click()
    await book.w.getByRole('button', { name: /Trotzdem ersetzen/ }).first().waitFor()
    await sleep(500)
    await shot(book, '4-fragekarte')
    await phone('decisions.answer', card.id, card.options.find((o) => o.label === 'Abbrechen').id)
    await sleep(500)
    check('canceled on the phone: nothing moved, no card left', !(await openCard()) && !(await lockOf(book)) && existsSync(join(there, 'angebot.md')))
    await book.w.getByRole('button', { name: 'Projektoptionen' }).first().click()
    await book.w.getByText('Auf anderem Gerät weitermachen').first().click()
    const dialog = book.w.getByRole('dialog').first()
    await dialog.getByRole('button', { name: /Mac mini/ }).click()
    const go = dialog.getByRole('button', { name: 'Umziehen' })
    await go.click()
    const question = book.w.getByTestId('handoff-changes')
    await question.waitFor()
    await sleep(400)
    await shot(book, '1-hinweis')
    check('names what would be lost', /main[\s\S]*eigene Commits[\s\S]*src\/warenkorb\.ts[\s\S]*angebot\.md/.test(await question.innerText()), await question.innerText())
    check('cancel is the default', (await book.w.evaluate(() => document.activeElement?.textContent)) === 'Abbrechen')
    await book.w.keyboard.press('Enter')
    await question.waitFor({ state: 'detached' })
    check('canceled: nothing replaced', existsSync(join(there, 'angebot.md')) && !(await lockOf(book)))
    await go.click()
    await book.w.getByRole('dialog').getByRole('button', { name: 'Trotzdem ersetzen' }).click()
    check('replaced after the confirmation', (await until(async () => (await lockOf(book)) === 'Mac mini')) && !existsSync(join(there, 'angebot.md')))
    await sleep(500)
    await shot(book, '2-fertig')
    const backup = join(root, 'mini/data/handoff/replaced', shop.id, 'project')
    check('backup with file and commit', existsSync(join(backup, 'angebot.md')) && git(backup, 'log', '--oneline').includes('Rabatt'))
    await dialog.getByRole('button', { name: 'Schließen' }).last().click()

    // Taking back over a change made here meanwhile
    writeFileSync(join(dir, 'hier.md'), 'nur auf dem MacBook\n')
    await book.w.getByRole('button', { name: /^(Zurückholen|Hierher holen)$/ }).first().click()
    await question.waitFor()
    await sleep(400)
    await shot(book, '3-zurueckholen')
    check('taking back asks too', /hier\.md/.test(await question.innerText()))
    await book.w.getByRole('dialog').getByRole('button', { name: 'Trotzdem ersetzen' }).click()
    check('taken back after the confirmation', await until(async () => !(await lockOf(book))))
    check('the file is in the backup here', readFileSync(join(root, 'book/data/handoff/replaced', shop.id, 'project/hier.md'), 'utf8').includes('MacBook'))

    // Started on the phone, confirmed on the card in the window
    writeFileSync(join(there, 'spaet.md'), 'wieder nur auf dem Mac mini\n')
    await phone('handoff.start', shop.id, 'n-mini')
    check('phone: asks again for a new change', /spaet\.md/.test((await openCard())?.question ?? '') && !(await lockOf(book)))
    await book.w.locator('button:enabled', { hasText: 'Trotzdem ersetzen' }).click()
    check('confirmed on the card: moved', (await until(async () => (await lockOf(book)) === 'Mac mini')) && !existsSync(join(there, 'spaet.md')))
    if (failed.length) throw new Error(`${failed.length} failed: ${failed.join(', ')}`)
  } catch (e) {
    await shot(book, 'error').catch(() => {})
    throw e
  } finally {
    await Promise.all([closeTestApp(book.app), closeTestApp(mini.app)])
  }
  process.exit(0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
