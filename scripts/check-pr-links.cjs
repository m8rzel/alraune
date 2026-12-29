// Check run "pull requests with live state": a dummy gh reports the states; checks symbols in the project chat, that a merge
// shows up without doing anything, and saves screenshots (light and dark).
// Usage (after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-pr-links.cjs
const { join } = require('path')
const { chmodSync, mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-pr-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const folder = mkdtempSync(join(out, 'project-'))
  const states = join(out, 'states.json')
  const setStates = (s) => writeFileSync(states, JSON.stringify(s))
  setStates({ 61: 'MERGED', 62: 'CLOSED', 63: 'DRAFT', 64: 'OPEN' })
  const gh = join(out, 'gh.cjs')
  writeFileSync(
    gh,
    `#!${process.execPath}
const s = JSON.parse(require('fs').readFileSync(${JSON.stringify(states)}, 'utf8'))
const data = {}
for (const m of process.argv.join(' ').matchAll(/(p\\d+): repository\\([^)]*\\) \\{ pullRequest\\(number: (\\d+)\\)/g))
  data[m[1]] = s[m[2]] ? { pullRequest: { state: s[m[2]] === 'DRAFT' ? 'OPEN' : s[m[2]], isDraft: s[m[2]] === 'DRAFT', title: 'Wochencheck ' + m[2], additions: 120, deletions: 8, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] } } } : null
console.log(JSON.stringify({ data }))
`
  )
  chmodSync(gh, 0o755)
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), FAKE_HARNESS_SCENARIO: 'pr-links', LEITSTAND_GH_BIN: gh, LEITSTAND_PEER_PORT: '55619' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(5000)
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  const failed = []
  const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want)
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify({ got, want })}`}`)
    if (!ok) failed.push(name)
  }
  const shot = (name) => w.screenshot({ path: join(out, `${name}.png`) })
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    await inv('ui.setLocale', 'de').catch(() => {})
    const p = await inv('projects.create', { name: 'zwumi', path: folder })
    const th = await inv('threads.start', { projectId: p.id, title: 'Preis-Check', prompt: 'Wie steht es um die Pull Requests?', harness: 'claude-code' })
    for (let k = 0; k < 60; k++) {
      await sleep(250)
      if (!['running', 'queued'].includes((await inv('threads.get', th.id)).thread.status)) break
    }
    await w.reload()
    await sleep(2500)
    await w.keyboard.press('Escape')
    await w.getByText('zwumi', { exact: true }).first().click()
    await sleep(500)
    await w.locator('button[title="Thread öffnen"]', { hasText: 'Preis-Check' }).first().click()
    await sleep(2500)
    // The thread's own answer (the project chat may show it too)
    const links = () => w.getByTestId('pr-link').evaluateAll((l) => l.slice(-5).map((a) => [a.innerText.replace(/\u2060/g, '').trim(), a.querySelector('svg').dataset.state]))
    check('states and names', await links(), [['PR 61', 'merged'], ['62', 'closed'], ['63', 'draft'], ['PR 64', 'open'], ['PR 99', 'unknown']])
    check('tooltip', await w.getByTestId('pr-link').last().evaluate((a) => a.title), 'm8rzel/zwumi#99')
    console.log(JSON.stringify(await w.getByTestId('pr-link').nth(-2).evaluate((a) => a.title)))
    await shot('1-before')
    setStates({ 61: 'MERGED', 62: 'CLOSED', 63: 'OPEN', 64: 'MERGED' })
    await sleep(17000)
    check('merge and "ready for review" appear by themselves', (await links()).map((l) => l[1]), ['merged', 'closed', 'open', 'merged', 'unknown'])
    await shot('2-after')
    await w.emulateMedia({ colorScheme: 'dark' })
    await w.evaluate(() => document.documentElement.classList.add('dark'))
    await sleep(500)
    await shot('3-dark')
    if (errors.length) failed.push(`page errors: ${errors.join(' | ')}`)
    if (failed.length) throw new Error(`${failed.length} failed: ${failed.join(', ')}`)
  } catch (e) {
    await shot('error').catch(() => {})
    throw e
  } finally {
    await closeTestApp(app)
  }
})().then(() => process.exit(0)).catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
