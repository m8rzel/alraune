// Check run "Watching in the browser": a test instance (own data folder, never the real one) with the fake harness (scene
// browser-tour) does a round on a local test page – open, read, type, click, screenshot – and
// continuously saves images of the browser window, which should show the cursor, frame and status bar.
// Calls no model and no service.
//
//   npx electron-vite build && BROWSER_MODE=builtin CHECK_OUT=<folder> PLAYWRIGHT_PATH=<playwright> node scripts/check-browser-tour.cjs
//   BROWSER_MODE=chrome-profile …   Chrome with its own profile (in the temporary data folder); images via screencapture
//                                   of the Chrome window (needs the macOS "Screen Recording" permission for the terminal)
const { join } = require('node:path')
const { mkdirSync, mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { createServer } = require('node:http')
const { execFileSync } = require('node:child_process')
const { tmpdir } = require('node:os')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const MODE = process.env.BROWSER_MODE || 'builtin'
const out = process.env.CHECK_OUT || mkdtempSync(join(tmpdir(), 'alraune-tour-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const PAGE = `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Testladen</title>
<style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;margin:0;background:#F6F7F9;color:#1B1E24}
header{background:#fff;border-bottom:1px solid #E3E5EA;padding:18px 40px;font-weight:600;font-size:20px}
main{max-width:720px;margin:40px auto;padding:0 24px}.card{background:#fff;border:1px solid #E3E5EA;border-radius:14px;padding:28px}
input{font:inherit;padding:10px 12px;border:1px solid #C9CDD6;border-radius:9px;width:320px}
a.btn{display:inline-block;margin-top:18px;padding:10px 18px;border-radius:9px;background:#1B1E24;color:#fff;text-decoration:none}</style></head>
<body><header>Testladen</header><main><div class="card"><h1>Willkommen</h1><p>Eine lokale Seite für den Prüflauf.</p>
<label>Suche <input aria-label="Suche" placeholder="Wonach suchst du?"></label><br><a class="btn" href="/weiter">Weiter</a></div></main></body></html>`
const PAGE2 = `<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Weiter</title>
<style>body{font:16px/1.5 -apple-system,system-ui,sans-serif;margin:0;background:#F6F7F9}main{max-width:720px;margin:60px auto;padding:0 24px}</style></head>
<body><main><h1>Zweite Seite</h1><p>Hier ist der Agent nach dem Klick gelandet.</p></main></body></html>`

/** Window ID of the Chrome window (process with our profile folder) for screencapture -l. */
function chromeWindowId(profileDir) {
  let pid
  try {
    pid = execFileSync('pgrep', ['-f', '--', `--user-data-dir=${profileDir}`]).toString().trim().split('\n')[0]
  } catch {
    return null
  }
  const swift = `import CoreGraphics
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
var best: (Int, Double)? = nil
for w in list where (w["kCGWindowOwnerPID"] as? Int) == ${Number(pid)} && (w["kCGWindowLayer"] as? Int) == 0 {
  let b = w["kCGWindowBounds"] as! [String: Double]; let area = (b["Width"] ?? 0) * (b["Height"] ?? 0)
  if best == nil || area > best!.1 { best = (w["kCGWindowNumber"] as! Int, area) }
}
if let b = best { print(b.0) }`
  try {
    return execFileSync('swift', ['-e', swift], { timeout: 60_000 }).toString().trim() || null
  } catch {
    return null
  }
}

;(async () => {
  mkdirSync(out, { recursive: true })
  const data = mkdtempSync(join(tmpdir(), 'alraune-tour-data-'))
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
      LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'),
      FAKE_HARNESS_SCENARIO: 'browser-tour',
      FAKE_HARNESS_TOUR_MS: process.env.FAKE_HARNESS_TOUR_MS || '2600',
      LEITSTAND_PEER_PORT: process.env.LEITSTAND_PEER_PORT || '55611'
    }
  })
  const shots = []
  try {
    const w = await app.firstWindow()
    await sleep(1500)
    await w.evaluate(() => localStorage.setItem('leitstand.onboardingDone', 'true'))
    await w.reload()
    await sleep(2500)
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    console.log('Browser:', JSON.stringify(await inv('browser.setEngine', MODE)))
    const inbox = await inv('inbox.ensure')
    const t = await inv('threads.start', { projectId: inbox.id, title: 'Check test shop', prompt: `Tour: ${url}`, harness: 'claude-code' })
    const profileDir = join(data, 'chrome-profile')
    let chromeWin = null
    let lastTool = ''
    for (let k = 0; k < 90; k++) {
      await sleep(700)
      // Website permission: allow once
      for (const d of await inv('decisions.list', inbox.id)) if (d.status === 'open') await inv('decisions.answer', d.id, 'o1')
      const det = await inv('threads.get', t.id)
      const tools = det.messages.filter((m) => m.kind === 'activity' || m.kind === 'tool').map((m) => JSON.stringify(m.meta ?? m.content).match(/"action":"(\w+)"/g) ?? [])
      lastTool = String(tools.flat().pop() ?? '').replace(/"action":"|"/g, '') || lastTool
      const name = `${String(shots.length + 1).padStart(2, '0')}-${MODE}-${lastTool || 'start'}.png`
      if (MODE === 'builtin') {
        const b64 = await app.evaluate(async ({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows().find((x) => /browser/i.test(x.getTitle()) && !x.isDestroyed())
          if (!win) return null
          try {
            return (await win.webContents.capturePage()).toPNG().toString('base64')
          } catch {
            return null
          }
        })
        if (b64 && k % 2 === 0) writeFileSync(join(out, name), Buffer.from(b64, 'base64')), shots.push(name)
      } else {
        chromeWin = chromeWin || chromeWindowId(profileDir)
        if (chromeWin && k % 2 === 0) {
          try {
            execFileSync('screencapture', ['-x', '-o', `-l${chromeWin}`, join(out, name)])
            shots.push(name)
          } catch (e) {
            console.log('screencapture:', e.message.split('\n')[0])
          }
        }
      }
      if (!['running', 'queued'].includes(det.thread.status) && k > 4) break
    }
    const det = await inv('threads.get', t.id)
    const last = det.messages.filter((m) => m.role !== 'user').map((m) => String(m.content)).filter(Boolean).pop()
    console.log(JSON.stringify({ mode: MODE, status: det.thread.status, last: (last || '').slice(0, 400), shots, out }, null, 1))
  } finally {
    await closeTestApp(app)
    server.close()
    // Chrome (own profile) quits with the app; wait briefly until it has released its files
    await sleep(2500)
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
})().catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
