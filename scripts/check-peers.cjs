// Check run "projects of the other computer": two instances on 127.0.0.1 and 127.0.0.2 with a stand-in for the Tailscale CLI.
// Looks at the MacBook's projects and chats from the Mac mini, writes there, opens an artifact and brings a project over.
// Usage (Linux, after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-peers.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const { execFileSync } = require('child_process')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-peers-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PORT = '55619'
const NODES = [
  { ID: 'n-mini', HostName: 'Mac mini', DNSName: 'mac-mini.test.ts.net.', OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.1'], UserID: 1 },
  { ID: 'n-book', HostName: 'MacBook', DNSName: 'macbook.test.ts.net.', OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.2'], UserID: 1 }
]

async function start(self, data) {
  const home = join(data, 'home')
  mkdirSync(home, { recursive: true })
  const status = { BackendState: 'Running', Self: self, Peer: Object.fromEntries(NODES.filter((n) => n !== self).map((n) => [n.ID, n])), User: { 1: { LoginName: 'test@example.com' } } }
  const cli = join(data, 'tailscale')
  writeFileSync(cli, `#!/usr/bin/env node\nconst a = process.argv[2]\nconsole.log(a === 'status' ? ${JSON.stringify(JSON.stringify(status))} : JSON.stringify({ UserProfile: { LoginName: 'test@example.com' }, Node: { StableID: '${NODES.find((n) => n !== self).ID}' } }))\n`, { mode: 0o755 })
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, HOME: home, LEITSTAND_DATA_DIR: join(data, 'data'), LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: PORT, LEITSTAND_DEVICE_NAME: self.HostName, LEITSTAND_TAILSCALE_CLI: cli }
  })
  const w = await app.firstWindow()
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  w.setDefaultTimeout(8000)
  await sleep(1500)
  await w.evaluate(() => {
    localStorage.setItem('leitstand.onboardingDone', 'true')
    localStorage.setItem('leitstand.language', JSON.stringify('de'))
  })
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  await inv('ui.setLocale', 'de').catch(() => {})
  const folder = (name) => {
    const p = join(home, 'Projekte', name)
    mkdirSync(p, { recursive: true })
    writeFileSync(join(p, 'README.md'), `# ${name}\n`)
    execFileSync('git', ['init', '-q', p])
    return p
  }
  return { app, w, inv, errors, folder }
}

;(async () => {
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const root = mkdtempSync(join(out, 'data-'))
  const book = await start(NODES[1], join(root, 'book'))
  const mini = await start(NODES[0], join(root, 'mini'))
  const shot = (name) => mini.w.screenshot({ path: join(out, `${name}.png`) })
  const until = async (what, ms = 15000) => {
    const end = Date.now() + ms
    for (;;) {
      const r = await what()
      if (r || Date.now() > end) return r
      await sleep(200)
    }
  }
  try {
    const shop = await book.inv('projects.create', { name: 'Onlineshop', path: book.folder('onlineshop'), color: '#A8357E' })
    await book.inv('projects.create', { name: 'Reiseplaner', path: book.folder('reise') })
    await mini.inv('projects.create', { name: 'Hausautomation', path: mini.folder('haus') })
    const page = join(root, 'Startseite.html')
    writeFileSync(page, '<!doctype html><meta charset=utf-8><body style="margin:0;font:28px sans-serif"><div style="background:#A8357E;color:#fff;padding:60px"><h1>Startseite vom MacBook</h1></div>')
    await book.inv('hub.artifacts.importFile', { projectId: shop.id, filePath: page, title: 'Startseite Entwurf', source: 'upload' })
    const thread = await book.inv('threads.start', { projectId: shop.id, title: 'Warenkorb umbauen', prompt: 'Bitte den Warenkorb umbauen', harness: 'claude-code' })
    await book.inv('inbox.ensure')
    await book.inv('threads.start', { projectId: 'prj_inbox', title: 'Rezept für Sonntag', prompt: 'Was koche ich Sonntag?', harness: 'claude-code' })
    await mini.inv('devices.refresh')
    check('the Mac mini sees the projects of the MacBook', (await until(async () => (await mini.inv('peers.projects')).length === 2)) === true, await mini.inv('peers.projects'))
    await mini.w.reload()
    await sleep(2500)
    await mini.w.keyboard.press('Escape')
    check('group with its name in the sidebar', (await mini.w.getByText('Auf MacBook', { exact: true }).count()) > 0)
    check('own project still there', (await mini.w.getByText('Hausautomation', { exact: true }).count()) > 0)
    check('loose chat of the MacBook in the list', (await mini.w.getByText('Rezept für Sonntag', { exact: true }).count()) > 0)
    await shot('1-sidebar')
    await mini.w.getByText('Onlineshop', { exact: true }).first().click()
    await sleep(1500)
    check('banner says where it runs', (await mini.w.getByTestId('peer-banner').count()) === 1)
    await shot('2-project')
    await mini.w.getByText('Warenkorb umbauen', { exact: true }).first().click()
    await sleep(1500)
    check('history of the thread', (await mini.w.getByText('Bitte den Warenkorb umbauen').count()) > 0)
    await mini.w.locator('[contenteditable]:not([contenteditable=false])').last().click()
    await mini.w.keyboard.type('Gruß vom Mac mini')
    await mini.w.keyboard.press('Enter')
    const arrived = await until(async () => (await book.inv('threads.get', thread.id)).messages.some((m) => m.role === 'user' && m.content.includes('Gruß vom Mac mini')))
    check('message sent from here arrives on the MacBook', !!arrived)
    check('the answer appears here', await until(async () => (await mini.w.getByText(/^Ersatz-Harness: .*Gruß vom Mac mini/).count()) > 0))
    await shot('3-thread')
    await mini.w.evaluate(() => document.activeElement?.blur())
    const back = mini.w.getByLabel('Zurück zu den Threads')
    if (await back.count()) await back.first().click()
    await sleep(500)
    await mini.w.getByText('Startseite Entwurf').first().click()
    await sleep(2000)
    const frame = mini.w.frames().find((f) => f.url().startsWith('leitstand-artifact://'))
    check('artifact of the MacBook opens here', !!frame && (await frame.getByText('Startseite vom MacBook').count()) > 0, mini.w.frames().map((f) => f.url()))
    await shot('4-artifact')
    await mini.w.getByText('Rezept für Sonntag', { exact: true }).first().click()
    await sleep(1500)
    check('loose chat opens', (await mini.w.getByText('Was koche ich Sonntag?').count()) > 0)
    await shot('5-chat')
    // Coordinator chat by call, then bring the project over
    await mini.inv('chat.send', shop.id, 'Was steht an?')
    check('project chat arrives there', await until(async () => (await book.inv('chat.list', shop.id)).some((m) => m.content === 'Was steht an?')))
    await sleep(3000)
    await mini.inv('peers.bringHere', shop.id)
    const here = await until(async () => (await mini.inv('projects.list')).find((p) => p.id === shop.id && !p.lockedByDevice), 40000)
    check('the project can be brought here', !!here, await mini.inv('handoff.status', shop.id))
    check('and then belongs to this computer', await until(async () => !(await mini.inv('peers.projects')).some((p) => p.id === shop.id)))
    check('the MacBook now controls it on the Mac mini', !!(await until(async () => (await book.inv('peers.projects')).find((p) => p.id === shop.id && p.device.name === 'Mac mini'))))
    await sleep(1000)
    await shot('6-brought-here')
    for (const e of [...mini.errors, ...book.errors]) failed.push(`page error: ${e}`)
    if (failed.length) throw new Error(`${failed.length} failed: ${failed.join(', ')}`)
  } catch (e) {
    await shot('error').catch(() => {})
    throw e
  } finally {
    await Promise.all([closeTestApp(mini.app), closeTestApp(book.app)])
  }
  process.exit(0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
