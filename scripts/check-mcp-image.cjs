// Prüflauf „Bilder aus MCP-Werkzeugen im Verlauf“: Test-Instanz mit Ersatz-Harness (Szene mcp-image) und dem
// Test-MCP-Server als stdio-Connector „test“. Startet einen Chat, wartet auf das Ende und speichert einen Screenshot.
// Aufruf: PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<ordner> node scripts/check-mcp-image.cjs   (vorher: npx electron-vite build)
// Ruft kein Modell und keinen Dienst auf (nur die Ersatz-Harness aus scripts/fake-harness).
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-mcpimg-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const data = join(out, 'data')
  mkdirSync(data, { recursive: true })
  const app = await _electron.launch({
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
    // Einrichtung überspringen (eigener Datenordner, frische Oberfläche)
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
    await w.getByTitle(title).first().click({ timeout: 5000 }).catch((e) => console.log('Thread nicht angeklickt:', e.message))
    await sleep(2500)
    await w.screenshot({ path: join(out, 'verlauf.png') })
    // Großansicht: erstes Bild im Verlauf anklicken
    const tile = w.locator('button[aria-label$=" ansehen"]').first()
    if (await tile.count()) {
      await tile.click()
      await sleep(1500)
      await w.screenshot({ path: join(out, 'gross.png') })
    } else console.log('Keine Bild-Kachel im Verlauf')
    console.log(JSON.stringify({ status: d.thread.status, kinds: msgs.map((m) => m.kind), out }, null, 1))
  } finally {
    writeFileSync(join(out, 'app.log'), log.join(''))
    await app.close()
  }
})().catch((e) => {
  console.error('Prüflauf abgebrochen:', e.message)
  process.exit(1)
})
