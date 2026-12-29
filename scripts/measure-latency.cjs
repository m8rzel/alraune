// Response time measurement: Leitstand test instance versus a direct CLI call in the same folder.
// Usage: npm run measure:latency  (environment: MEASURE_HARNESS=claude-code|codex, MEASURE_MODEL=haiku, MEASURE_RUNS=2)
// Each run costs a short call on the harness subscription. The real data folder stays untouched (own test folder).
const { join } = require('path')
const { mkdtempSync, rmSync, existsSync } = require('fs')
const { tmpdir } = require('os')
const { spawn } = require('child_process')
const repo = join(__dirname, '..')
// Playwright: PLAYWRIGHT_PATH (folder of an installed playwright), otherwise from node_modules
const pw = process.env.PLAYWRIGHT_PATH || 'playwright'
const { _electron } = require(pw)
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const harness = process.env.MEASURE_HARNESS || 'claude-code'
const model = process.env.MEASURE_MODEL || (harness === 'claude-code' ? 'haiku' : undefined)
const runs = Number(process.env.MEASURE_RUNS || 2)
const prompt = 'Antworte nur mit dem Wort OK. Keine Werkzeuge.'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function cli(dir) {
  const args = harness === 'claude-code'
    ? ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...(model ? ['--model', model] : [])]
    : ['exec', '--json', '--skip-git-repo-check', ...(model ? ['-m', model] : []), prompt]
  const bin = harness === 'claude-code' ? 'claude' : 'codex'
  return new Promise((resolve) => {
    const t0 = performance.now(); let first = null; let buf = ''
    const p = spawn(bin, args, { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] })
    p.stdout.on('data', (d) => {
      buf += d
      if (first === null && (harness === 'claude-code' ? /"text_delta"/ : /"agent_message"/).test(buf)) first = Math.round(performance.now() - t0)
    })
    if (harness === 'claude-code') p.stdin.end(prompt); else p.stdin.end()
    p.on('close', () => resolve({ firstText: first, done: Math.round(performance.now() - t0) }))
  })
}

// Measures real harness runs (costs quota): only with explicit opt-in
if (process.env.LEITSTAND_ALLOW_REAL_HARNESS !== '1') {
  console.error('Real harness runs are blocked. To measure: LEITSTAND_ALLOW_REAL_HARNESS=1 node scripts/measure-latency.cjs')
  process.exit(2)
}

;(async () => {
  const data = mkdtempSync(join(tmpdir(), 'leitstand-measure-'))
  const app = await launchTestApp(_electron, {
    executablePath: join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_ALLOW_REAL_HARNESS: '1', LEITSTAND_PEER_PORT: '47830' }
  })
  const timings = []
  app.process().stdout.on('data', (d) => { for (const l of String(d).split('\n')) if (l.startsWith('[timing]')) timings.push(l) })
  const w = await app.firstWindow()
  await sleep(3000)
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  // Record events in the window: time of the first visible text
  await w.evaluate(() => {
    window.__marks = []
    window.leitstand.onEvent((e) => { if (e.type === 'message.delta' || (e.type === 'message.created' && e.message?.role === 'thread')) window.__marks.push({ t: performance.now(), threadId: e.threadId }) })
  })
  const rows = []
  try {
    const inbox = await inv('inbox.ensure')
    let threadId = null
    for (let i = 0; i < runs; i++) {
      // Follow-up message: wait briefly as in everyday use so the prewarmed process is ready
      if (threadId) await sleep(Number(process.env.MEASURE_PAUSE_MS || 6000))
      const t0 = await w.evaluate(() => performance.now())
      if (!threadId) threadId = (await inv('threads.start', { projectId: inbox.id, title: 'Messlauf', prompt, harness, ...(model ? { model } : {}) })).id
      else await inv('threads.send', threadId, prompt)
      let d
      for (let k = 0; k < 120; k++) { await sleep(250); d = await inv('threads.get', threadId); if (!['running', 'queued'].includes(d.thread.status) && k > 2) break }
      const seen = await w.evaluate(([id, t0]) => { const m = window.__marks.find((x) => x.threadId === id && x.t > t0); window.__marks = []; return m ? Math.round(m.t - t0) : null }, [threadId, t0])
      rows.push({ run: i === 0 ? 'Leitstand neu' : 'Leitstand Folge', seenInUi: seen })
    }
    // New chat, prewarmed as on the home screen (input focused, harness fixed)
    if (harness === 'claude-code') {
      await inv('threads.prewarmNew', { projectId: inbox.id, harness, model: model ?? null })
      await sleep(Number(process.env.MEASURE_PAUSE_MS || 6000))
      const t0 = await w.evaluate(() => performance.now())
      const id = (await inv('threads.start', { projectId: inbox.id, title: 'Messlauf warm', prompt, harness, ...(model ? { model } : {}) })).id
      for (let k = 0; k < 120; k++) { await sleep(250); const d = await inv('threads.get', id); if (!['running', 'queued'].includes(d.thread.status) && k > 2) break }
      const seen = await w.evaluate(([id, t0]) => { const m = window.__marks.find((x) => x.threadId === id && x.t > t0); window.__marks = []; return m ? Math.round(m.t - t0) : null }, [id, t0])
      rows.push({ run: 'Leitstand new, prewarmed', seenInUi: seen })
    }
    console.log('Test instance marks (ms since sending):')
    for (const l of timings) console.log('  ' + l)
    const scratch = mkdtempSync(join(tmpdir(), 'leitstand-measure-cli-'))
    for (let i = 0; i < runs; i++) rows.push({ run: 'CLI direkt', ...(await cli(scratch)) })
    rmSync(scratch, { recursive: true, force: true })
  } finally {
    await closeTestApp(app)
    rmSync(data, { recursive: true, force: true })
  }
  console.table(rows)
})().catch((e) => { console.error('Messlauf abgebrochen:', e.message); process.exit(1) })
