// Screenshots the Chrome extension popup in all states (light/dark) and generates the toolbar icons.
// Runs in Chrome for Testing (Playwright cache or LEITSTAND_TEST_CHROME_PATH), headless, with a fresh profile in a
// temp folder – never Marcel's Chrome. The popup is loaded via a local HTTP server, chrome.* is mocked
// (states as sent by the app). Also checks that "null" or "undefined" never appears as text.
//
//   node scripts/shoot-extension-popup.cjs <output-folder>      → <folder>/popup-<state>-<hell|dunkel>.png
//   node scripts/shoot-extension-popup.cjs --icons              → extensions/chrome/icons/toolbar-<light|dark>-<n>.png
const { spawn } = require('node:child_process')
const { createServer } = require('node:http')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } = require('node:fs')
const { homedir, tmpdir } = require('node:os')
const { extname, join, normalize } = require('node:path')
const { release, reportLeftover, track } = require('./lib/test-app.cjs')

const repo = join(__dirname, '..')
const extDir = join(repo, 'extensions/chrome')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function findCft() {
  if (process.env.LEITSTAND_TEST_CHROME_PATH) return process.env.LEITSTAND_TEST_CHROME_PATH
  const base = join(homedir(), 'Library/Caches/ms-playwright')
  for (const d of readdirSync(base).filter((x) => /^chromium-\d+$/.test(x)).sort().reverse()) {
    const p = join(base, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
    if (existsSync(p)) return p
  }
  throw new Error('Chrome for Testing not found (Playwright cache or LEITSTAND_TEST_CHROME_PATH)')
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json' }

function serve() {
  return new Promise((resolve) => {
    const srv = createServer((req, res) => {
      const rel = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '')
      const file = join(extDir, rel)
      if (!file.startsWith(extDir) || !existsSync(file)) return res.writeHead(404).end()
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(readFileSync(file))
    })
    srv.listen(0, '127.0.0.1', () => resolve(srv))
  })
}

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
  return { send, close: () => ws.close() }
}

async function launch() {
  reportLeftover()
  const profile = mkdtempSync(join(tmpdir(), 'alraune-popup-'))
  const proc = spawn(findCft(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' })
  track(proc)
  const portFile = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await sleep(100)
  const [port, path] = readFileSync(portFile, 'utf8').trim().split('\n')
  const browser = await cdp(`ws://127.0.0.1:${port}${path}`)
  const stop = async () => {
    browser.close()
    await release(proc)
    rmSync(profile, { recursive: true, force: true })
  }
  return { browser, stop }
}

async function newPage(browser) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true })
  const send = (m, p) => browser.send(m, p, sessionId)
  await send('Page.enable')
  await send('Runtime.enable')
  return { send, close: () => browser.send('Target.closeTarget', { targetId }) }
}

const now = Date.now()
const ago = (s) => new Date(now - s * 1000).toISOString()
const SESSIONS = [
  { key: 'thr_1', threadId: 'thr_1', threadTitle: 'Test checkout flow with coupon', projectName: 'shop', harness: 'Claude Code', running: true, step: 'Clicks "Redeem coupon"', url: 'http://localhost:5173/checkout', title: 'Checkout', updatedAt: ago(2) },
  { key: 'thr_2', threadId: 'thr_2', threadTitle: 'Login form: check error messages and take screenshots for the ticket', projectName: 'portal', harness: 'Codex', running: true, step: null, url: 'http://localhost:3000/login', title: 'Sign in', updatedAt: ago(8) },
  { key: 'thr_3', threadId: 'thr_3', threadTitle: 'Measure dashboard load times', projectName: 'admin', harness: 'Gemini CLI', running: true, step: 'Reads the page', url: 'http://localhost:4200/', title: 'Dashboard', updatedAt: ago(20) },
  { key: 'thr_4', threadId: 'thr_4', threadTitle: 'Click through footer links', projectName: 'website', harness: 'OpenCode', running: false, step: 'Done', url: 'http://localhost:8080/', title: null, updatedAt: ago(400) }
]
const STATES = {
  leer: { app: true, reason: null, sessions: [SESSIONS[3]], appVersion: '0.9.4' },
  arbeitet: { app: true, reason: null, sessions: SESSIONS, appVersion: '0.9.4' },
  getrennt: { app: false, reason: 'not-running', sessions: [], appVersion: null },
  einrichten: { app: false, reason: 'host-missing', sessions: [], appVersion: null },
  verbinde: { app: null, reason: 'connecting', sessions: [], appVersion: null }
}

const MESSAGES = JSON.parse(readFileSync(join(extDir, '_locales/en/messages.json'), 'utf8'))

/** chrome.* for the popup, returns the state like background.js */
const stub = (state) => `(() => {
  const state = ${JSON.stringify(state)}
  const port = {
    onMessage: { addListener: (f) => setTimeout(() => f({ type: 'state', state }), 0) },
    onDisconnect: { addListener: () => {} },
    postMessage: () => {}
  }
  const messages = ${JSON.stringify(MESSAGES)}
  const getMessage = (key, subs = []) => {
    const m = messages[key]
    if (!m) return key === '@@ui_locale' ? 'en' : ''
    const fill = (text) => text.replace(/\\$(\\d)/g, (_, n) => String([].concat(subs)[n - 1] ?? ''))
    return fill(m.message.replace(/\\$(\\w+)\\$/g, (_, name) => m.placeholders?.[name.toLowerCase()]?.content ?? ''))
  }
  window.chrome = {
    i18n: { getMessage },
    runtime: { connect: () => port, getManifest: () => ({ version: '0.3.0' }), getURL: (p) => p },
    windows: { getCurrent: () => Promise.resolve({ id: 1 }) },
    tabs: { create: () => Promise.resolve() },
    action: { setIcon: () => Promise.resolve() },
    sidePanel: { open: () => Promise.resolve(), setOptions: () => Promise.resolve() }
  }
})()`

async function shootPopup(out) {
  mkdirSync(out, { recursive: true })
  const srv = await serve()
  const base = `http://127.0.0.1:${srv.address().port}`
  const { browser, stop } = await launch()
  const problems = []
  try {
    for (const [name, state] of Object.entries(STATES)) {
      for (const [scheme, label] of [
        ['light', 'hell'],
        ['dark', 'dunkel']
      ]) {
        const page = await newPage(browser)
        await page.send('Emulation.setDeviceMetricsOverride', { width: 340, height: 600, deviceScaleFactor: 2, mobile: false })
        await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
        const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', { source: stub(state) })
        await page.send('Page.navigate', { url: `${base}/popup.html` })
        await sleep(700)
        const { result } = await page.send('Runtime.evaluate', {
          expression: `JSON.stringify({ h: Math.ceil(document.documentElement.getBoundingClientRect().height), text: document.body.innerText, fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family) })`,
          returnByValue: true
        })
        const info = JSON.parse(result.value)
        if (/\bnull\b|\bundefined\b/.test(info.text)) problems.push(`${name}/${label}: "null"/"undefined" in text`)
        if (!info.text.trim()) problems.push(`${name}/${label}: empty`)
        const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 340, height: info.h, scale: 1 }, captureBeyondViewport: true })
        writeFileSync(join(out, `popup-${name}-${label}.png`), Buffer.from(shot.data, 'base64'))
        console.log(`popup-${name}-${label}.png  ${info.h}px  fonts: ${[...new Set(info.fonts)].join(', ')}`)
        await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
        await page.close()
      }
    }
  } finally {
    await stop()
    srv.close()
  }
  if (problems.length) {
    console.error(problems.join('\n'))
    process.exitCode = 1
  }
}

/** Toolbar icons: K1 without a tile, gaps at the crossings transparent (canvas "destination-out"). */
async function makeIcons() {
  const svgText = readFileSync(join(extDir, 'icons/k1.svg'), 'utf8')
  const { browser, stop } = await launch()
  try {
    const page = await newPage(browser)
    const { result } = await page.send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        const doc = new DOMParser().parseFromString(${JSON.stringify(svgText)}, 'image/svg+xml')
        const paths = [...doc.querySelectorAll('path')].map((p) => ({ d: p.getAttribute('d'), stroke: p.getAttribute('stroke'), w: Number(p.getAttribute('stroke-width')), cap: p.getAttribute('stroke-linecap') || 'butt' }))
        // Crop: bounding box of the drawing plus half the stroke width, square
        const all = paths.flatMap((p) => [...p.d.matchAll(/(-?[0-9.]+) (-?[0-9.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]))
        const xs = all.map((a) => a[0]), ys = all.map((a) => a[1])
        const pad = 6.5
        const minX = Math.min(...xs) - pad, maxX = Math.max(...xs) + pad, minY = Math.min(...ys) - pad, maxY = Math.max(...ys) + pad
        const side = Math.max(maxX - minX, maxY - minY)
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2
        const out = {}
        for (const [variant, ink] of [['light', '#1F1F23'], ['dark', '#EDEDEF']]) {
          for (const size of [16, 32, 48, 128]) {
            const c = document.createElement('canvas')
            c.width = c.height = size
            const g = c.getContext('2d')
            const k = size / side
            g.setTransform(k, 0, 0, k, -(cx - side / 2) * k, -(cy - side / 2) * k)
            g.lineJoin = 'round'
            for (const p of paths) {
              g.lineWidth = p.w
              g.lineCap = p.cap
              const gap = /^#fff/i.test(p.stroke)
              g.globalCompositeOperation = gap ? 'destination-out' : 'source-over'
              g.strokeStyle = gap ? '#000' : ink
              g.stroke(new Path2D(p.d))
            }
            out[variant + '-' + size] = c.toDataURL('image/png').split(',')[1]
          }
        }
        return out
      })()`
    })
    for (const [k, b64] of Object.entries(result.value)) {
      const file = join(extDir, 'icons', `toolbar-${k}.png`)
      writeFileSync(file, Buffer.from(b64, 'base64'))
      console.log(file)
    }
  } finally {
    await stop()
  }
}

const arg = process.argv[2]
;(arg === '--icons' ? makeIcons() : shootPopup(arg || mkdtempSync(join(tmpdir(), 'alraune-popup-shots-')))).catch((e) => {
  console.error(e)
  process.exit(1)
})
