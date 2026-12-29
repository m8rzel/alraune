// Check run "Images from MCP tools in the transcript": test instance with the fake harness (scene mcp-image) and the
// test MCP server as stdio connector "test". Starts a chat, waits for it to finish and saves a screenshot.
// Usage: PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-mcp-image.cjs   (first: npx electron-vite build)
// Calls no model and no service (only the fake harness from scripts/fake-harness).
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-mcpimg-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const data = join(out, 'data')
  mkdirSync(data, { recursive: true })
  const app = await launchTestApp(_electron, {
    executablePath: join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo],
    env: {
      ...process.env,
      LEITSTAND_DATA_DIR: data,
      LEITSTAND_TEST: '1',
      LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'),
      FAKE_HARNESS_SCENARIO: 'mcp-image',
      LEITSTAND_PEER_PORT: process.env.LEITSTAND_PEER_PORT || '55601'
    }
  })
  const log = []
  app.process().stdout.on('data', (d) => log.push(String(d)))
  app.process().stderr.on('data', (d) => log.push(String(d)))
  try {
    const w = await app.firstWindow()
    await w.setViewportSize?.({ width: 1280, height: 860 }).catch(() => {})
    await sleep(1500)
    // Skip setup (own data folder, fresh UI)
    await w.evaluate(() => localStorage.setItem('leitstand.onboardingDone', 'true'))
    await w.reload()
    await sleep(2500)
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    await inv('hub.connectors.save', { name: 'test', transport: 'stdio', command: process.execPath, args: [join(repo, 'scripts/test-mcp/screenshot-server.cjs')], enabled: true })
    const inbox = await inv('inbox.ensure')
    const title = 'MCP-Bild ' + Date.now().toString(36)
    const t = await inv('threads.start', { projectId: inbox.id, title, prompt: 'Mach ein Bildschirmfoto', harness: 'claude-code' })
    let d
    for (let k = 0; k < 80; k++) {
      await sleep(250)
      d = await inv('threads.get', t.id)
      if (!['running', 'queued'].includes(d.thread.status) && k > 2) break
    }
    const msgs = d.messages.map((m) => ({ kind: m.kind, role: m.role, content: String(m.content).slice(0, 160), meta: m.meta }))
    writeFileSync(join(out, 'messages.json'), JSON.stringify(msgs, null, 2))
    await w.keyboard.press('Escape').catch(() => {})
    await w.getByTitle(title).first().click({ timeout: 5000 }).catch((e) => console.log('Thread not clicked:', e.message))
    await sleep(2500)
    await w.screenshot({ path: join(out, 'verlauf.png') })
    // Pictures from tools are inside the steps line
    await w.getByTestId('steps-line').first().click({ timeout: 5000 }).catch((e) => console.log('No steps line:', e.message))
    await sleep(800)
    await w.screenshot({ path: join(out, 'schritte.png') })
    // Large view: click the first image in the transcript
    const tile = w.locator('button[aria-label^="View "]').first()
    if (await tile.count()) {
      await tile.click()
      await sleep(1500)
      await w.screenshot({ path: join(out, 'gross.png') })
    } else console.log('No image tile in the transcript')
    console.log(JSON.stringify({ status: d.thread.status, kinds: msgs.map((m) => m.kind), out }, null, 1))
  } finally {
    writeFileSync(join(out, 'app.log'), log.join(''))
    await closeTestApp(app)
  }
})().catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
