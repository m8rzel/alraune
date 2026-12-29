// Check run "Set up with agent": test instance with a local registry, a local provider site that shows a new key once and
// an MCP server that wants this key. The fake harness (scenario connector-setup) plays the agent. Saves screenshots and
// fails if the connector is not connected at the end or the key shows up in the chat.
// Usage (Linux, after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-connector-setup.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const { createServer } = require('http')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-setup-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const KEY = 'acme_live_9fK2mQ7xV4bT1cZ8rW5n'

;(async () => {
  mkdirSync(out, { recursive: true })
  const data = mkdtempSync(join(out, 'data-'))
  let base = ''
  const srv = createServer((req, res) => {
    const json = (body, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    const html = (body) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<!doctype html><title>Acme CRM</title><body style="font:16px sans-serif;padding:40px">${body}`)
    const item = {
      server: {
        name: 'com.acme/mcp', title: 'Acme CRM', description: 'Read and update customers and deals', version: '1.2.0', websiteUrl: 'https://acme.example',
        remotes: [{ type: 'streamable-http', url: `${base}/mcp`, headers: [{ name: 'Authorization', value: 'Bearer {api_key}', isRequired: true, isSecret: true, description: 'API key from the Acme settings' }] }]
      },
      _meta: {}
    }
    if (req.url.startsWith('/v0.1/servers/')) return json(item)
    if (req.url.startsWith('/v0.1/servers')) return json({ servers: [item], metadata: {} })
    if (req.url === '/settings') return html('<h1>API keys</h1><a href="/created">Create key</a>')
    if (req.url === '/created') return html(`<h1>Key created</h1><p>Copy it now, it is shown only once.</p><input readonly aria-label="API key" value="${KEY}">`)
    let raw = ''
    req.on('data', (d) => (raw += d)).on('end', () => {
      if (req.headers.authorization !== `Bearer ${KEY}`) return json({ error: 'invalid key' }, 401)
      const m = JSON.parse(raw || '{}')
      if (m.id === undefined) return res.writeHead(202).end()
      json({ jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'acme', version: '1' } } : { tools: ['list_customers', 'list_deals', 'update_deal'].map((name) => ({ name, inputSchema: { type: 'object' } })) } })
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${srv.address().port}`
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: {
      ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_CATALOG_URL: base, LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55614',
      FAKE_HARNESS_SCENARIO: 'connector-setup', FAKE_HARNESS_SETUP_URL: `${base}/settings`, FAKE_HARNESS_TOUR_MS: '400'
    }
  })
  const log = []
  app.process().stdout.on('data', (d) => log.push(String(d)))
  app.process().stderr.on('data', (d) => log.push(String(d)))
  // Linux without a keyring: this throwaway instance may store its test values without one
  if (process.platform === 'linux') await app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true))
  const w = await app.firstWindow()
  const shot = (name) => w.screenshot({ path: join(out, name + '.png') })
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    await inv('ui.setLocale', 'de').catch(() => {})
    // An existing connector whose key no longer works: gets the button in the list
    const old = await inv('hub.connectors.save', { name: 'helpdesk', transport: 'http', url: `${base}/mcp`, headers: [{ key: 'Authorization', value: 'Bearer old' }] })
    await inv('hub.connectors.check', old.id)
    await w.reload()
    await sleep(2500)
    await w.keyboard.press('Escape')
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await sleep(800)
    await w.getByText('Connectors', { exact: true }).last().click()
    await w.getByRole('button', { name: 'Mit Agent einrichten' }).waitFor()
    await sleep(500)
    await shot('1-list')
    await w.getByRole('button', { name: 'Katalog' }).click()
    await w.getByPlaceholder(/MCP-Server suchen/).fill('acme')
    await w.getByText('Acme CRM').first().click()
    await sleep(500)
    await shot('2-catalog')
    await w.getByRole('button', { name: 'Mit Agent einrichten' }).last().click()
    await w.getByText('Eingebaut', { exact: true }).last().click()
    await sleep(400)
    await shot('3-dialog')
    await w.getByRole('button', { name: 'Chat starten' }).click()
    await w.getByRole('button', { name: /Einmal erlauben/ }).first().click({ timeout: 20000 })
    let con
    for (let i = 0; i < 60 && con?.status !== 'ok'; i++) {
      await sleep(500)
      con = (await inv('hub.connectors.list')).find((c) => c.name !== 'helpdesk')
    }
    await sleep(2500)
    await shot('4-chat')
    const chat = JSON.stringify(await inv('threads.list', 'prj_inbox').then((l) => inv('threads.get', l[0].id)))
    console.log(JSON.stringify({ connector: con && [con.name, con.status, con.statusDetail], keyInChat: chat.includes(KEY), out }, null, 1))
    if (con?.status !== 'ok') throw new Error('the connector should be connected')
    if (chat.includes(KEY) || log.join('').includes(KEY)) throw new Error('the key must not show up in chat or log')
  } catch (e) {
    await shot('error').catch(() => {})
    throw e
  } finally {
    writeFileSync(join(out, 'app.log'), log.join(''))
    srv.close()
    await closeTestApp(app)
  }
})().then(() => process.exit(0)).catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
