// Check run "also add on my other devices": two instances with throwaway data on 127.0.0.1 and a stand-in for the Tailscale CLI.
// Adds connectors on the MacBook through the dialogs and looks at the Mac mini: key goes along, device away and back, already
// there, existing connectors of both after pairing (list, one button, sign-ins), one OAuth session on the MacBook that signs in both, missing program, older version, checkbox off. Reads both databases and logs for the test key.
// Usage (after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-connector-share.cjs
const { join } = require('path')
const { spawn } = require('child_process')
const { createServer } = require('http')
const { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-connector-share-'))
mkdirSync(out, { recursive: true })
const KEY = 'test-key-never-in-plain-text-4711'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// The windows cover each other: macOS pauses the one behind, a real mouse click would wait forever
const press = (locator) => locator.evaluate((el) => el.click())
const until = async (what, ms = 15000) => {
  for (const end = Date.now() + ms; ; await sleep(150)) {
    const r = await what()
    if (r || Date.now() > end) return r
  }
}
const node = (ID, HostName, port) => ({ port, ID, HostName, DNSName: `${ID}.test.ts.net.`, OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.1'], UserID: 1 })
const BOOK = node('n-book', 'MacBook', '55651')
const MINI = node('n-mini', 'Mac mini', '55652')
const logs = []

async function start(self, other, data) {
  const home = join(data, 'home')
  mkdirSync(home, { recursive: true })
  const who = JSON.stringify({ UserProfile: { LoginName: 'test@example.com' }, Node: { StableID: other.ID } })
  const cli = join(data, 'tailscale')
  const seen = (online) => {
    const status = JSON.stringify({ BackendState: 'Running', Self: self, Peer: { [other.ID]: { ...other, Online: online } }, User: { 1: { LoginName: 'test@example.com' } } })
    writeFileSync(cli, `#!/usr/bin/env node\nconsole.log(process.argv[2] === 'status' ? ${JSON.stringify(status)} : ${JSON.stringify(who)})\n`, { mode: 0o755 })
  }
  seen(true)
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    // The throwaway home folder has no keychain: without the stand-in macOS would ask for one and block the app
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : ['--use-mock-keychain'])],
    env: { ...process.env, HOME: home, LEITSTAND_DATA_DIR: join(data, 'data'), LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: self.port, LEITSTAND_DEVICE_NAME: self.HostName, LEITSTAND_TAILSCALE_CLI: cli }
  })
  for (const s of [app.process().stdout, app.process().stderr]) s?.on('data', (d) => logs.push(String(d)))
  const w = await app.firstWindow()
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  w.on('console', (m) => logs.push(m.text()))
  w.setDefaultTimeout(8000)
  const answers = () => fetch(`http://127.0.0.1:${self.port}/leitstand/hello`).then(() => true, () => false)
  if (!(await until(answers))) throw new Error(`${self.HostName}: peer server did not start`)
  // One loopback address for both: each listens on its own port and from now on looks for the other one on its port
  const look = (port) => app.evaluate((_e, p) => void (process.env.LEITSTAND_PEER_PORT = p), port)
  await look(other.port)
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  await w.evaluate(() => {
    localStorage.setItem('leitstand.onboardingDone', 'true')
    localStorage.setItem('leitstand.language', JSON.stringify('de'))
  })
  await inv('ui.setLocale', 'de').catch(() => {})
  await w.reload()
  await sleep(1500)
  await w.keyboard.press('Escape')
  const connectors = async () => {
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await sleep(500)
    await press(w.getByText('Connectors', { exact: true }).last())
    await w.getByRole('button', { name: 'Connector hinzufügen', exact: true }).first().waitFor()
  }
  const both = async (name) => {
    for (const mode of ['light', 'dark']) {
      await w.evaluate((m) => document.documentElement.classList.toggle('dark', m === 'dark'), mode)
      await sleep(250)
      await w.screenshot({ path: join(out, `${name}-${mode}.png`) })
    }
    await w.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  return { app, w, inv, errors, seen, look, connectors, both, list: () => inv('hub.connectors.list') }
}

/** The same test server as in the unit tests: every sign-in page agrees by itself. */
async function oauthServer() {
  const proc = spawn(process.execPath, [join(repo, 'tests/fixtures/echo-mcp.mjs'), '--http', '--oauth'], { stdio: ['ignore', 'pipe', 'inherit'] })
  const line = await new Promise((r) => proc.stdout.once('data', (d) => r(String(d).split('\n')[0])))
  return { proc, url: JSON.parse(line).url }
}
const agree = async (page) => fetch((await fetch(page, { redirect: 'manual' })).headers.get('location'))

/** A small MCP server that wants the key. */
function mcp() {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      if (req.headers.authorization !== `Bearer ${KEY}`) return res.writeHead(401, { 'www-authenticate': 'Bearer' }).end()
      if (req.method !== 'POST') return res.writeHead(405).end()
      const m = JSON.parse(body)
      if (m.id === undefined) return res.writeHead(202).end()
      const result = m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'crm', version: '1' } } : { tools: [{ name: 'list_customers', description: 'Kunden auflisten', inputSchema: { type: 'object' } }] }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }))
    })
  })
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)))
}

;(async () => {
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const root = mkdtempSync(join(out, 'data-'))
  const server = await mcp()
  const url = `http://127.0.0.1:${server.address().port}`
  const oauth = await oauthServer()
  const oauthOld = await oauthServer()
  const book = await start(BOOK, MINI, join(root, 'book'))
  const mini = await start(MINI, BOOK, join(root, 'mini'))
  // Sign-in pages do not open in the user's browser, they are only noted
  await book.app.evaluate(({ shell }) => {
    globalThis.pages = []
    shell.openExternal = async (u) => void globalThis.pages.push(u)
  })
  const page = (n) => until(() => book.app.evaluate((_e, i) => globalThis.pages[i], n))
  const { w } = book
  const button = (name) => w.getByRole('button', { name, exact: true })
  const field = w.getByPlaceholder('https://github.com/owner/repo')
  const share = w.getByRole('checkbox', { name: 'Auch auf Mac mini hinzufügen' })
  const there = async (name) => (await mini.list()).find((c) => c.name === name)
  const here = async (name) => (await book.list()).find((c) => c.name === name)
  const open = async () => {
    await press(button('Connector hinzufügen').first())
    await field.waitFor()
  }
  const paste = async (config) => {
    await open()
    await field.fill(JSON.stringify(config))
    await press(button('Lesen'))
    await w.getByText('Zurück', { exact: true }).waitFor()
  }
  try {
    // Same Tailscale account, but not paired: nothing goes over. Paired here with the button, there with the same code
    for (const x of [book, mini]) await x.inv('devices.refresh')
    check('the Mac mini is offered', (await until(async () => (await book.inv('hub.connectors.otherDevices')).length === 1)) === true)
    await book.connectors()
    await mini.connectors()

    await paste({ crm: { url: `${url}/mcp`, headers: { Authorization: `Bearer ${KEY}` } } })
    check('checkbox with the name of the device, on by default', (await share.getAttribute('aria-checked')) === 'true')
    await book.both('1-paste')
    await press(button('Speichern und prüfen'))
    check('not paired: the key stays here', (await until(async () => (await here('crm'))?.pending[0]?.reason === 'unpaired')) && !(await there('crm')), await here('crm'))
    await press(button('Fertig'))
    await press(button('Koppeln').first())
    await button('Code ist gleich').waitFor()
    await until(() => w.getByLabel(/^Sicherheitscode/).count())
    await book.both('1b-pair')
    const code = await book.inv('devices.pairingCode', MINI.ID)
    check('both show the same code', code === (await mini.inv('devices.pairingCode', BOOK.ID)))
    // Connectors from before the pairing, on both
    const auth = (key) => [{ key: 'Authorization', value: `Bearer ${key}` }]
    await book.inv('hub.connectors.save', { name: 'bestand', transport: 'http', url: `${url}/bestand`, headers: auth(KEY) })
    const shared = [await book.inv('hub.connectors.save', { name: 'gemeinsam', transport: 'http', url: `${url}/gemeinsam`, headers: auth(KEY) }), await mini.inv('hub.connectors.save', { name: 'gemeinsam', transport: 'http', url: `${url}/gemeinsam`, headers: auth('anderer') })]
    await book.inv('hub.connectors.save', { name: 'tickets', transport: 'http', url: `${url}/tickets-a`, headers: auth(KEY) })
    await mini.inv('hub.connectors.save', { name: 'tickets', transport: 'http', url: `${oauthOld.url}/tickets-b` })
    await mini.inv('hub.connectors.save', { name: 'wetter', transport: 'http', url: `${url}/wetter`, headers: auth(KEY) })
    const mail = await book.inv('hub.connectors.save', { name: 'mail', transport: 'http', url: oauthOld.url, auth: 'oauth' })
    const first = book.inv('hub.connectors.oauthSignIn', mail.id)
    await agree(await page(0))
    await first
    await press(button('Code ist gleich'))
    await w.getByText(/Bestätige den Code jetzt auch auf Mac mini/).waitFor()
    check('confirmed only here: says so, still nothing over there', (await until(async () => (await here('crm')).pending[0]?.reason === 'unpairedThere')) && !(await there('crm')), await here('crm'))
    await mini.inv('devices.pair', BOOK.ID, code)
    await book.inv('devices.refresh')
    const box = (name) => w.getByTestId('bring-connectors').getByRole('checkbox', { name, exact: true })
    await box('bestand').waitFor()
    check('existing: the list appears by itself, all ticked', (await box('bestand').getAttribute('aria-checked')) === 'true' && (await box('wetter').getAttribute('aria-checked')) === 'true' && !(await box('gemeinsam').count()))
    check('existing: nothing has gone over yet', !(await there('bestand')) && !(await here('wetter')))
    await book.both('1c-existing')
    await press(w.getByRole('button', { name: /^\d+ hinzufügen$/ }))
    await w.getByTestId('bring-sign-in').waitFor()
    await book.both('1d-existing-sign-in')
    check('existing: both ways in one go', (await there('bestand')) && (await here('wetter')) && !(await there('mail')))
    await press(w.getByRole('dialog', { name: 'Bei „mail“ anmelden' }).getByRole('button', { name: 'Anmelden', exact: true }))
    await agree(await page(1))
    const mailThere = await until(async () => ((await there('mail'))?.status === 'ok' ? there('mail') : null))
    check('existing: the sign-in over there is its own, the one here still works', mailThere?.oauth.signedIn && (await book.inv('hub.connectors.check', mail.id)).status === 'ok', mailThere)
    check('existing: same name, another server: both have both', (await there('tickets-2'))?.url.endsWith('tickets-a') && (await here('tickets-2'))?.url.endsWith('tickets-b'))
    const now = [await here('gemeinsam'), await there('gemeinsam')]
    check('existing: on both with other keys: untouched', now.every((x, i) => x.id === shared[i].id && x.updatedAt === shared[i].updatedAt))
    await until(async () => !(await w.getByTestId('bring-sign-in').count()))
    await press(button('Mit Mac mini abgleichen'))
    await w.getByText(/Auf beiden anders eingestellt/).waitFor()
    check('existing: a second time there is nothing to add', (await w.getByText('Alles ist schon auf beiden.').count()) === 1, await book.inv('hub.connectors.compare', MINI.ID))
    await press(w.getByRole('dialog').getByRole('button', { name: 'Schließen', exact: true }).last())
    await book.app.evaluate(() => void (globalThis.pages = []))
    const crm = await until(async () => ((await there('crm'))?.status === 'ok' ? there('crm') : null))
    check('arrives with its key and works over there', crm?.headers[0]?.hasValue === true && crm.enabled, await there('crm'))
    check('the open list over there shows it by itself', await until(async () => (await mini.w.getByText('Von MacBook übernommen').count()) > 0))

    await open()
    await w.getByPlaceholder('z. B. linear').fill('solo')
    await w.getByPlaceholder('https://mcp.example.com/mcp').fill(`${url}/solo`)
    await share.scrollIntoViewIfNeeded()
    await book.both('2-by-hand')
    await press(share)
    await press(button('Speichern und prüfen'))
    await until(() => here('solo'))
    await sleep(1500)
    check('checkbox off: stays here', !(await there('solo')) && !(await here('solo')).pending.length)

    await paste({ login: { url: oauth.url } })
    await press(button('Speichern und prüfen'))
    await until(async () => (await here('login'))?.pending[0]?.reason === 'signIn')
    check('OAuth: waits for the sign-in here', !(await there('login')) && (await here('login')).pending[0]?.reason === 'signIn', await here('login'))
    await press(button('Anmelden').last())
    await agree(await page(0))
    const second = await page(1)
    check('OAuth: a second page opens for the Mac mini', !!second && (await here('login')).oauth.signedIn && !(await there('login')))
    await w.getByTestId('connector-pending').first().scrollIntoViewIfNeeded()
    await book.both('3-second-sign-in')
    await agree(second)
    const login = await until(async () => ((await there('login'))?.status === 'ok' ? there('login') : null))
    check('OAuth: signed in on the Mac mini, nobody had to go there', login?.oauth.signedIn && login.oauth.hasRefreshToken && (await here('login')).status === 'ok', await there('login'))

    const local = await book.inv('hub.connectors.save', { name: 'lokal', transport: 'stdio', command: 'alraune-no-such-program', args: ['--api-key', KEY] })
    await book.inv('hub.connectors.share', local.id)
    check('missing program: said over there in plain words', /wurde auf diesem Computer nicht gefunden/.test((await there('lokal'))?.statusDetail ?? ''), await there('lokal'))

    await mini.inv('hub.connectors.save', { name: 'wiki-alt', transport: 'http', url: `${url}/wiki` })
    const wiki = await book.inv('hub.connectors.save', { name: 'wiki', transport: 'http', url: `${url}/wiki` })
    const again = await book.inv('hub.connectors.share', wiki.id)
    check('already there under another name: not doubled', again[0]?.result === 'exists' && !(await there('wiki')), again)

    book.seen(false)
    const save = (name) => book.inv('hub.connectors.save', { name, transport: 'http', url: `${url}/${name}`, headers: [{ key: 'Authorization', value: `Bearer ${KEY}` }] })
    for (const name of ['kalender', 'weg']) await book.inv('hub.connectors.share', (await save(name)).id)
    check('device off: the list says so', await until(async () => (await w.getByText('Mac mini: Wird dort hinzugefügt, sobald beide verbunden sind.').count()) === 2))
    await book.inv('hub.connectors.delete', (await here('weg')).id)

    // Version without this feature: its greeting names none
    const old = createServer((_q, r) => r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ app: 'leitstand', version: 5, protocol: 5, deviceName: 'Mac mini' })))
    await new Promise((r) => old.listen(0, '127.0.0.1', r))
    book.seen(true)
    await book.look(String(old.address().port))
    await book.inv('hub.connectors.share', (await save('notizen')).id)
    check('older version: short hint', await until(async () => (await w.getByText(/Mac mini: Dort ist ein Update von .* nötig/).count()) > 0))
    await w.getByTestId('connector-pending').last().scrollIntoViewIfNeeded()
    await book.both('4-waiting')
    await book.look(MINI.port)
    old.close()

    await book.inv('devices.refresh')
    check('connected again: both arrive', !!(await until(async () => (await there('kalender')) && (await there('notizen')))))
    check('nothing is waiting any more', await until(async () => (await w.getByTestId('connector-pending').count()) === 0))
    check('removed before: never arrives', !(await there('weg')))
    await mini.w.getByText('lokal', { exact: true }).first().scrollIntoViewIfNeeded()
    await mini.both('5-other-mac')
    for (const e of [...book.errors, ...mini.errors]) failed.push(`page error: ${e}`)
  } catch (e) {
    await w.screenshot({ path: join(out, 'error.png') }).catch(() => {})
    throw e
  } finally {
    server.closeAllConnections()
    server.close()
    oauth.proc.kill()
    oauthOld.proc.kill()
    await Promise.all([closeTestApp(book.app), closeTestApp(mini.app)])
  }
  // The argument typed by hand on the MacBook is readable there as before; over there it must not be
  const text = readdirSync(join(root, 'mini'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => readFileSync(join(f.parentPath, f.name), 'latin1')).join('')
  check('the key is nowhere readable on the Mac mini', text.includes('kalender') && !text.includes(KEY))
  check('the key is in no log', !logs.join('').includes(KEY))
  if (failed.length) throw new Error(`${failed.length} failed: ${failed.join(', ')}`)
  process.exit(0)
})().catch((e) => {
  console.error(e)
  process.exit(1)
})
