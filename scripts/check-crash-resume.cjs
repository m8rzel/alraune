// Check run "crash and resume": the app is killed hard while threads work, then started again on the same data folder.
// Usage (after npx electron-vite build): node scripts/check-crash-resume.cjs   (CHECK_OUT=<folder> for the screenshots)
// Needs no Playwright: starts its own test instances (own data folder, fake harness) and talks to them via DevTools.
// Ends only the instances it started, through their own process handle; the fake harness ends itself (FAKE_HARNESS_TERM_FILE).
const { spawn } = require('node:child_process')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const repo = join(__dirname, '..')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('node:os').tmpdir(), 'alraune-crash-'))
mkdirSync(out, { recursive: true })
const data = mkdtempSync(join(out, 'data-'))
const folder = mkdtempSync(join(out, 'project-'))
const termFile = join(out, 'term-now')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const check = (name, ok, got) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${got === undefined ? '' : ' ' + JSON.stringify(got)}`)
  if (!ok) failed++
}
const until = async (what, ms = 40000) => {
  for (const end = Date.now() + ms; ; await sleep(200)) {
    const r = await Promise.resolve(what()).catch(() => null)
    if (r || Date.now() > end) return r
  }
}

/** Generous limit: on a busy computer quitting takes its time, only a hang must fail. */
const quits = async (app) => {
  const from = Date.now()
  app.child.kill('SIGTERM') // Electron turns this into an ordinary quit
  const end = await Promise.race([app.gone, sleep(90000)])
  check('quits by itself', !!end, `${((Date.now() - from) / 1000).toFixed(1)} s`)
  if (!end) console.log(app.log().slice(-1500))
}

let current = null
async function launch() {
  const bin = process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
  const env = { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55731', FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '400', FAKE_HARNESS_STEP_MS: '500', FAKE_HARNESS_TERM_FILE: termFile }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(bin, [repo, '--remote-debugging-port=0', ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  current = child
  let log = ''
  child.stdout.on('data', (d) => (log += d))
  child.stderr.on('data', (d) => (log += d))
  const gone = new Promise((r) => child.once('exit', (code, signal) => r({ code, signal })))
  const port = (await until(() => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(log)))?.[1]
  if (!port) throw new Error(`no DevTools port:\n${log.slice(-1500)}`)
  const page = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((p) => p.type === 'page' && !p.url.startsWith('devtools')))
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
  let n = 0
  const waiting = new Map()
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    waiting.get(d.id)?.(d)
  }
  const cdp = (method, params) => new Promise((r) => (waiting.set(++n, r), ws.send(JSON.stringify({ id: n, method, params }))))
  const js = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? 'evaluate failed')
    return r.result?.result?.value
  }
  await until(() => js('!!window.leitstand'))
  return {
    child,
    gone,
    log: () => log,
    js,
    inv: (c, ...a) => js(`window.leitstand.invoke(${[c, ...a].map((x) => JSON.stringify(x)).join(',')})`),
    shot: async (name) => writeFileSync(join(out, name), Buffer.from((await cdp('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'))
  }
}
const records = () => {
  const db = new DatabaseSync(join(data, 'leitstand.db'), { readOnly: true })
  try {
    return JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'threads.activeRuns'").get()?.value ?? '{}').value ?? {}
  } finally {
    db.close()
  }
}
/** The fake harness reports no checklist: written straight into the test database, as the tool would. */
const setChecklist = (threadId, items) => {
  const db = new DatabaseSync(join(data, 'leitstand.db'))
  try {
    items.forEach(([text, state], i) => db.prepare('INSERT INTO checklist_items (id, thread_id, position, text, state) VALUES (?, ?, ?, ?, ?)').run(`check-${i}`, threadId, i, text, state))
  } finally {
    db.close()
  }
}
const alive = (pid) => {
  try {
    process.kill(pid, 0) // only asks, signal 0 ends nothing
    return true
  } catch {
    return false
  }
}

;(async () => {
  let app = await launch()
  await app.js("localStorage.setItem('leitstand.onboardingDone','true'); localStorage.setItem('leitstand.language', JSON.stringify('de'))")
  const p = await app.inv('projects.create', { name: 'Onlineshop', path: folder })
  const ids = []
  for (const title of ['Startseite umbauen', 'Warenkorb testen', 'Von Hand gestoppt']) ids.push((await app.inv('threads.start', { projectId: p.id, title, prompt: 'Hallo', harness: 'claude-code' })).id)
  const [a, b, stopped] = ids
  const get = (id) => app.inv('threads.get', id)
  const status = async (id) => (await get(id)).thread.status
  await until(() => [a, b, stopped].every((id) => records()[id]?.started))
  await app.inv('threads.stop', stopped)
  setChecklist(a, [['Bestand ansehen', 'done'], ['Kopfbereich umbauen', 'doing'], ['Prüfen', 'todo']])
  const before = records()
  const folderBefore = (await get(a)).thread.worktreePath
  check('running threads are on record, the stopped one is not', !!before[a]?.pid && !!before[b]?.pid && !before[stopped])

  console.log('--- hard crash')
  app.child.kill('SIGKILL')
  await app.gone
  console.log('     old harness processes still alive:', [a, b].map((id) => alive(before[id].pid)))
  app = await launch()
  const again = await until(async () => {
    const r = records()
    return (await status(a)) === 'running' && (await status(b)) === 'running' && r[a]?.pid && r[b]?.pid && r
  })
  check('both threads continue without a click', !!again, [await status(a), await status(b)])
  check('old processes are gone, new ones work', !!again && [a, b].every((id) => !alive(before[id].pid) && again[id].pid !== before[id].pid && alive(again[id].pid)))
  check('same work folder, history kept', (await get(a)).thread.worktreePath === folderBefore && (await get(a)).messages.some((m) => m.content === 'Hallo'))
  check('the thread stopped by hand stays stopped', (await status(stopped)) === 'stopped')
  check('no error message in the threads', (await Promise.all([a, b].map(get))).every((d) => !d.messages.some((m) => m.kind === 'error')))

  console.log('--- normal quit with running threads')
  await quits(app)
  check('no harness process is left', [a, b].every((id) => !alive(again[id].pid)))
  app = await launch()
  check('both continue again', !!(await until(async () => (await status(a)) === 'running' && (await status(b)) === 'running' && records()[a]?.pid && records()[b]?.pid)))

  console.log('--- harness ended from outside, the app goes on')
  writeFileSync(termFile, '')
  check('interrupted, not failed', !!(await until(async () => (await status(a)) === 'stopped' && (await status(b)) === 'stopped')), [await status(a), await status(b)])
  rmSync(termFile)
  const d = await get(a)
  check('readable sentence instead of an exit code', !d.messages.some((m) => m.kind === 'error') && /von außen beendet|ended from outside/.test(d.messages.at(-1).content), d.messages.at(-1).content)
  const notice = await until(() => app.inv('threads.interruptedNotice'))
  check('notice with button', notice?.threads.length === 2, notice?.threads.map((t) => t.title))
  await sleep(1000)
  await app.js("document.querySelector('[data-testid=interrupted-notice] button[aria-expanded]')?.click()")
  await sleep(500)
  await app.shot('1-notice.png')
  await app.js("[...document.querySelectorAll('[data-testid=interrupted-notice] li button')].find((b) => b.textContent.includes('Startseite'))?.click()")
  await sleep(1500)
  check('checklist stands still: pause symbol, nothing turns', await app.js("!!document.querySelector('[title=\"Started, run is paused\"] svg, [title=\"Angefangen, Lauf ruht\"] svg') && !document.querySelector('.animate-spin-slow')"))
  check('button to continue at the message', await app.js("[...document.querySelectorAll('button')].filter((b) => !b.closest('[data-testid=interrupted-notice]')).some((b) => /^(Resume|Fortsetzen)$/.test(b.textContent.trim()))"))
  await app.shot('2-interrupted-thread.png')
  await quits(app)
  current = null
})()
  .catch((err) => {
    failed++
    console.error(err)
  })
  .finally(() => {
    current?.kill('SIGKILL')
    console.log(out)
    process.exit(failed ? 1 : 0)
  })
