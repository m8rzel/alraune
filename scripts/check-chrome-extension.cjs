// Check run "Chrome extension": test instance (own data folder, never the real one) in "Chrome with Alraune profile" mode,
// but with Chrome for Testing from Playwright and the extension loaded (extensions/chrome) – never Marcel's Chrome profile.
// Sets up the connection via the settings channel, runs the fake harness scene browser-tour, opens the
// side panel and the popup, checks tab group, badge, message and stop, and saves screenshots.
// Calls no model and no service.
//
//   npx electron-vite build && CHECK_OUT=<folder> PLAYWRIGHT_PATH=<playwright> node scripts/check-chrome-extension.cjs
// Window images via screencapture (needs the macOS "Screen Recording" permission), side panel/popup via CDP.
const { join } = require('node:path')
const { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync, chmodSync, readdirSync } = require('node:fs')
const { createServer } = require('node:http')
const { execFileSync } = require('node:child_process')
const { tmpdir, homedir } = require('node:os')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(tmpdir(), 'alraune-ext-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const EXT_ID = 'nekiokkgegjibofmklchepphlejnljjc'

function findChromeForTesting() {
  const base = join(homedir(), 'Library/Caches/ms-playwright')
  const dirs = readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()
  for (const d of dirs) {
    const p = join(base, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
    if (existsSync(p)) return p
  }
  throw new Error('Chrome for Testing (Playwright) not found')
}

const PAGE = `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Testladen</title>
<style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;margin:0;background:#F6F7F9;color:#1B1E24}
header{background:#fff;border-bottom:1px solid #E3E5EA;padding:18px 40px;font-weight:600;font-size:20px}
main{max-width:720px;margin:40px auto;padding:0 24px}.card{background:#fff;border:1px solid #E3E5EA;border-radius:14px;padding:28px}
input{font:inherit;padding:10px 12px;border:1px solid #C9CDD6;border-radius:9px;width:280px}
a.btn{display:inline-block;margin-top:18px;padding:10px 18px;border-radius:9px;background:#1B1E24;color:#fff;text-decoration:none}</style></head>
<body><header>Testladen</header><main><div class="card"><h1>Willkommen</h1><p>Eine lokale Seite für den Prüflauf.</p>
<label>Suche <input aria-label="Suche" placeholder="Wonach suchst du?"></label><br><a class="btn" href="/weiter">Weiter</a></div></main></body></html>`
const PAGE2 = `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Weiter</title>
<style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;margin:0;background:#F6F7F9}main{max-width:720px;margin:60px auto;padding:0 24px}</style></head>
<body><main><h1>Zweite Seite</h1><p>Hier ist der Agent nach dem Klick gelandet.</p></main></body></html>`

/** Minimal CDP client over WebSocket (Node 22+), flat sessions. */
async function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)))
  let n = 0
  const wait = new Map()
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && wait.has(m.id)) {
      const [res, rej] = wait.get(m.id)
      wait.delete(m.id)
      m.error ? rej(new Error(m.error.message)) : res(m.result)
    }
  }
  const send = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      const id = ++n
      wait.set(id, [res, rej])
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  const attach = async (targetId) => (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  const evaluate = async (sessionId, expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId)
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
    return r.result.value
  }
  return { send, attach, evaluate, close: () => ws.close() }
}

/** Windows of the Chrome process with our profile (for screencapture -l). */
function windowsOf(profileDir) {
  let pid
  try {
    pid = execFileSync('pgrep', ['-f', '--', `--user-data-dir=${profileDir}`]).toString().trim().split('\n')[0]
  } catch {
    return []
  }
  const swift = `import CoreGraphics
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
for w in list where (w["kCGWindowOwnerPID"] as? Int) == ${Number(pid)} {
  let b = w["kCGWindowBounds"] as! [String: Double]
  print("\\(w["kCGWindowNumber"] as! Int) \\(w["kCGWindowLayer"] as! Int) \\(Int(b["Width"] ?? 0)) \\(Int(b["Height"] ?? 0))")
}`
  try {
    return execFileSync('swift', ['-e', swift], { timeout: 90_000 })
      .toString()
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [id, layer, w, h] = l.split(' ').map(Number)
        return { id, layer, w, h }
      })
  } catch {
    return []
  }
}

;(async () => {
  mkdirSync(out, { recursive: true })
  const data = mkdtempSync(join(tmpdir(), 'alraune-ext-data-'))
  const userData = join(data, 'electron')
  const profileDir = join(userData, 'chrome-profile')
  // Launch script: Chrome for Testing with the extension and an extra debug port (only for this check run). Without
  // --use-mock-keychain a fresh profile waits for the macOS keychain and loads no page.
  const wrapper = join(data, 'chrome-for-testing.sh')
  writeFileSync(wrapper, `#!/bin/sh\nexec '${findChromeForTesting()}' --load-extension='${join(repo, 'extensions/chrome')}' --remote-debugging-port=0 --use-mock-keychain --window-size=1400,900 "$@"\n`)
  chmodSync(wrapper, 0o755)
  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(req.url.startsWith('/weiter') ? PAGE2 : PAGE)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${server.address().port}/`
  const app = await launchTestApp(_electron, {
    executablePath: join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo],
    env: {
      ...process.env,
      LEITSTAND_DATA_DIR: data,
      LEITSTAND_TEST: '1',
      LEITSTAND_CHROME_PATH: wrapper,
      LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'),
      FAKE_HARNESS_SCENARIO: 'browser-tour',
      FAKE_HARNESS_TOUR_MS: process.env.FAKE_HARNESS_TOUR_MS || '9000',
      LEITSTAND_PEER_PORT: process.env.LEITSTAND_PEER_PORT || '55612'
    }
  })
  if (process.env.DEBUG) {
    app.process().stdout.on('data', (d) => process.stdout.write('[app] ' + d))
    app.process().stderr.on('data', (d) => process.stdout.write('[app!] ' + d))
  }
  const result = { checks: {}, shots: [], out }
  const check = (name, ok, detail) => {
    result.checks[name] = ok ? 'ok' : `FEHLT${detail ? `: ${detail}` : ''}`
    console.log(ok ? '✓' : '✗', name, detail ?? '')
  }
  let c = null
  try {
    const w = await app.firstWindow()
    await sleep(1500)
    await w.evaluate(() => localStorage.setItem('leitstand.onboardingDone', 'true'))
    await w.reload()
    await sleep(2500)
    const inv = (ch, ...a) => w.evaluate(([ch, a]) => window.leitstand.invoke(ch, ...a), [ch, a])
    await inv('browser.setEngine', 'chrome-profile')
    const before = await inv('browser.extensionStatus')
    check('Status before: not set up', !before.hostInstalled && !before.connected)
    const installed = await inv('browser.installExtensionHost')
    check('Connection set up', installed.hostInstalled, JSON.stringify(installed))
    check('Host manifest in profile', existsSync(join(profileDir, 'NativeMessagingHosts', 'work.alraune.bridge.json')))

    const inbox = await inv('inbox.ensure')
    const t = await inv('threads.start', { projectId: inbox.id, title: 'Check test shop', prompt: `Tour: ${url}`, harness: 'claude-code' })
    const answer = async () => {
      for (const d of await inv('decisions.list', inbox.id)) if (d.status === 'open') await inv('decisions.answer', d.id, 'o1')
    }
    // wait until Chrome is running and the extension is connected
    let st = null
    for (let k = 0; k < 60; k++) {
      await answer()
      st = await inv('browser.extensionStatus')
      if (st.connected && existsSync(join(profileDir, 'DevToolsActivePort'))) break
      await sleep(500)
    }
    check('Extension connected', st.connected, JSON.stringify(st))
    const [port, path] = readFileSync(join(profileDir, 'DevToolsActivePort'), 'utf8').trim().split('\n')
    c = await cdp(`ws://127.0.0.1:${port}${path}`)
    const targets = async () => (await c.send('Target.getTargets')).targetInfos
    const sw = (await targets()).find((x) => x.type === 'service_worker' && x.url.startsWith(`chrome-extension://${EXT_ID}/`))
    check('Extension loaded (service worker)', !!sw)
    const swS = await c.attach(sw.targetId)
    // Cross-check directly on the socket (like the host program): does Alraune report the running session?
    const bridgeSessions = async () => {
      const cfg = JSON.parse(readFileSync(join(userData, 'extension-bridge.json'), 'utf8'))
      return await new Promise((resolve) => {
        const s = require('node:net').createConnection(cfg.socket)
        let buf = ''
        s.setEncoding('utf8')
        s.on('connect', () => s.write(JSON.stringify({ type: 'hello', token: cfg.token, extensionVersion: 'pruef', protocol: 1 }) + '\n'))
        s.on('data', (d) => {
          buf += d
          for (const line of buf.split('\n').slice(0, -1)) {
            const m = JSON.parse(line)
            if (m.type === 'sessions') {
              s.destroy()
              resolve(m.sessions)
            }
          }
        })
        s.on('error', () => resolve(null))
        setTimeout(() => (s.destroy(), resolve(null)), 3000)
      })
    }

    // wait until typing (step 3), then open the side panel
    for (let k = 0; k < 40; k++) {
      await answer()
      const s = await c.evaluate(swS, `chrome.action.getBadgeText({})`)
      const det = await inv('threads.get', t.id)
      if (process.env.DEBUG && k % 10 === 9) console.log('dec', JSON.stringify(await inv('decisions.list', inbox.id)).slice(0, 600))
      if (process.env.DEBUG && k % 10 === 9) console.log('msgs', JSON.stringify(det.messages.map((m) => [m.kind, m.role, String(m.content).slice(0, 160)])))
      if (process.env.DEBUG) console.log('dbg', k, JSON.stringify(s), det.thread.status, (JSON.stringify(det.messages).match(/"action":"\w+"/g) || []).join(','), JSON.stringify((await bridgeSessions())?.map((x) => x.step)))
      if (s && JSON.stringify(det.messages).includes('"action":"type"')) break
      await sleep(500)
    }
    const bs = await bridgeSessions()
    check('Alraune reports the session on the socket', Array.isArray(bs) && bs.length === 1, JSON.stringify(bs?.map((x) => ({ ...x, thumbnails: x.thumbnails.length, steps: x.steps.length }))))
    const info = await c.evaluate(
      swS,
      `(async () => { const ws = await chrome.windows.getAll({ populate: true }); const g = await chrome.tabGroups.query({});
        return { windows: ws.map(w => ({ id: w.id, tabs: w.tabs.map(t => ({ url: t.url, groupId: t.groupId })) })), groups: g.map(x => ({ id: x.id, title: x.title, color: x.color, windowId: x.windowId })),
                 badge: await chrome.action.getBadgeText({}), badgeColor: await chrome.action.getBadgeBackgroundColor({}) } })()`
    )
    const agentWin = info.windows.find((x) => x.tabs.some((tb) => tb.url.startsWith(url)))
    const group = info.groups.find((g) => g.title === 'Alraune')
    check('Tab group "Alraune" blue in the agent window', !!group && group.color === 'blue' && agentWin && group.windowId === agentWin.id, JSON.stringify(info.groups))
    check('Badge shows 1', info.badge === '1', `${info.badge} ${JSON.stringify(info.badgeColor)}`)
    const shot = async (sessionId, name) => {
      const r = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId)
      writeFileSync(join(out, name), Buffer.from(r.data, 'base64'))
      result.shots.push(name)
    }
    const winShot = async (name) => {
      const wins = windowsOf(profileDir).filter((x) => x.layer === 0).sort((a, b) => b.w * b.h - a.w * a.h)
      if (!wins.length) return console.log('no window for', name)
      try {
        execFileSync('screencapture', ['-x', '-o', `-l${wins[0].id}`, join(out, name)])
        result.shots.push(name)
      } catch (e) {
        console.log('screencapture:', e.message.split('\n')[0])
      }
    }
    // Popup: from the toolbar icon only when Chrome is in front – I don't force that on Marcel's machine. Otherwise the same page in
    // a small separate window of the extension (same data, same connection).
    let popupWhere = 'toolbar'
    const opened = await c.evaluate(swS, `chrome.action.openPopup({ windowId: ${agentWin.id} }).then(() => true, () => false)`)
    if (!opened) {
      popupWhere = 'own window'
      await c.evaluate(swS, `chrome.windows.create({ url: 'popup.html', type: 'popup', width: 340, height: 420, focused: false }).then(() => true)`)
    }
    let popup = null
    for (let k = 0; k < 20 && !popup; k++) {
      await sleep(300)
      popup = (await targets()).find((x) => x.url.startsWith(`chrome-extension://${EXT_ID}/popup.html`))
    }
    check(`Popup open (${popupWhere})`, !!popup)
    const ppS = await c.attach(popup.targetId)
    await c.send('Page.enable', {}, ppS)
    if (!opened) await c.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 380, deviceScaleFactor: 2, mobile: false }, ppS)
    await sleep(600)
    const popupText = await c.evaluate(ppS, 'document.body.innerText')
    check('Popup shows the working agent', /1 working|1 arbeitet/.test(popupText) && /Working now|Arbeitet gerade/i.test(popupText) && !/\bnull\b/.test(popupText), popupText.slice(0, 200))
    await shot(ppS, '06-popup-hell.png')
    await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, ppS)
    await sleep(300)
    await shot(ppS, '07-popup-dunkel.png')
    await c.send('Emulation.setEmulatedMedia', { features: [] }, ppS)
    // Open the side panel in the agent window – as a user click (sidePanel.open requires a gesture)
    await c.evaluate(ppS, `chrome.sidePanel.open({ windowId: ${agentWin.id} })`)
    if (!opened) await c.evaluate(ppS, 'window.close()').catch(() => {})
    let panel = null
    for (let k = 0; k < 20 && !panel; k++) {
      await sleep(300)
      panel = (await targets()).find((x) => x.url === `chrome-extension://${EXT_ID}/sidepanel.html`)
    }
    check('Side panel open', !!panel)
    const pS = await c.attach(panel.targetId)
    await c.send('Page.enable', {}, pS)
    await sleep(800)
    const panelText = await c.evaluate(pS, 'document.body.innerText')
    check('Side panel shows thread and step', /Check test shop/.test(panelText) && /Typing|Clicking|Reading|Opening|Tippt|Klickt|Liest|Öffnet/.test(panelText), panelText.slice(0, 200))

    await shot(pS, '01-seitenleiste-hell.png')
    await winShot('02-fenster-seitenleiste-tabgruppe-overlay.png')
    // once more after the click (step 4), then with a thumbnail after the screenshot (step 5)
    for (let k = 0; k < 40; k++) {
      await answer()
      if (/Screenshot|Bildschirmfoto/.test(await c.evaluate(pS, 'document.body.innerText'))) break
      await sleep(500)
    }
    // no window image right after the agent's screenshot: Chrome briefly shows the page scaled down meanwhile
    await sleep(2500)
    await c.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, pS)
    await sleep(400)
    await shot(pS, '04-seitenleiste-dunkel.png')
    await winShot('05-fenster-seitenleiste-dunkel.png')
    await c.send('Emulation.setEmulatedMedia', { features: [] }, pS)

    // Message to the thread via the input field
    await c.evaluate(pS, `(() => { const t = document.querySelector('.reply textarea'); t.value = 'Please check the second page afterwards too'; t.dispatchEvent(new Event('input')); document.querySelector('.reply .btn.primary').click() })()`)
    await sleep(1500)
    const note = await c.evaluate(pS, `document.querySelector('.note')?.textContent || ''`)
    const det1 = await inv('threads.get', t.id)
    check('Message arrives in the thread', JSON.stringify(det1.messages).includes('Please check the second page afterwards too'), note)

    // Stop in the side panel
    await c.evaluate(pS, `document.querySelector('.btn.stop').click()`)
    let stopped = null
    for (let k = 0; k < 20; k++) {
      await sleep(500)
      stopped = (await inv('threads.get', t.id)).thread.status
      if (!['running', 'queued'].includes(stopped)) break
    }
    check('Stop halts the thread', ['stopped', 'needs_you', 'review', 'done'].includes(stopped), stopped)
    await sleep(1000)
    // The agent window closes on stop – usually its side panel with it
    const after = await c.evaluate(pS, 'document.body.innerText').catch(() => '(window closed)')
    check('Window closed or side panel without a running agent', !/\bworking\b|arbeitet/.test(after), after.slice(0, 160))
  } catch (e) {
    console.error('Error:', e.message)
    result.error = e.message
  } finally {
    c?.close()
    await closeTestApp(app)
    server.close()
    await sleep(2500)
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
  console.log(JSON.stringify(result, null, 1))
  if (result.error || Object.values(result.checks).some((v) => v !== 'ok')) process.exit(1)
})().catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
