// Check run "several accounts per connector": test instance with a local MCP server that requires OAuth. Connects a
// second account through the UI (the "browser" is a small script that follows the sign-in) and saves screenshots.
// Usage (Linux, after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-connector-accounts.cjs
const { join } = require('path')
const { chmodSync, mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const { spawn } = require('child_process')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-connectors-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  // shell.openExternal calls xdg-open: stand-in that follows the redirect like a browser with a signed-in user
  const bin = join(data, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> "${data}/opened.txt"\nexec curl -s -L --noproxy '*' -o /dev/null "$1"\n`)
  chmodSync(join(bin, 'xdg-open'), 0o755)
  const srv = spawn(process.execPath, [join(repo, 'tests/fixtures/echo-mcp.mjs'), '--http', '--oauth'], { stdio: ['ignore', 'pipe', 'inherit'] })
  process.on('exit', () => srv.kill())
  const url = JSON.parse(await new Promise((r) => srv.stdout.once('data', (d) => r(String(d).split('\n')[0])))).url
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55613' }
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
    const project = await inv('projects.create', { name: 'Demo', path: mkdtempSync(join(data, 'project-')) })
    const first = await inv('hub.connectors.save', { name: 'gmail', transport: 'http', url, auth: 'oauth' })
    await inv('hub.connectors.oauthSignIn', first.id)
    await w.reload()
    await sleep(2500)
    await w.keyboard.press('Escape')
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await sleep(800)
    await w.getByText('Connectors', { exact: true }).last().click()
    await sleep(800)
    await w.getByText('Weiteres Konto verbinden').click()
    await w.keyboard.type('Arbeit')
    await w.getByPlaceholder('z. B. Privat').fill('Privat')
    await sleep(300)
    await shot('1-dialog')
    await w.getByRole('button', { name: 'Hinzufügen und anmelden' }).click()
    await w.getByText('gmail · Arbeit', { exact: true }).first().waitFor({ timeout: 10000 })
    await sleep(3000)
    await shot('2-connectors')
    const list = await inv('hub.connectors.list')
    await w.keyboard.press('Escape')
    await sleep(400)
    await w.getByText('Demo', { exact: true }).first().click()
    await sleep(1000)
    // Input field: pick one account with "/"
    const field = w.locator('[contenteditable][role=combobox]').last()
    await field.click()
    await w.keyboard.type('/gmail')
    await sleep(600)
    await shot('3-slash')
    await w.keyboard.press('ArrowDown')
    await w.keyboard.press('Enter')
    await sleep(500)
    await shot('4-pill')
    const signedIn = list.map((c) => [c.name, c.account, c.status, c.oauth && c.oauth.signedIn])
    console.log(JSON.stringify({ signedIn, pick: (await inv('hub.connectors.forPick', { kind: 'draft', projectId: project.id })).map((c) => [c.name, c.account, c.on]), out }, null, 1))
    if (list.length !== 2 || !list.every((c) => c.status === 'ok' && c.oauth.signedIn)) throw new Error('both accounts should be signed in')
  } catch (e) {
    await shot('error').catch(() => {})
    throw e
  } finally {
    writeFileSync(join(out, 'app.log'), log.join(''))
    srv.kill()
    await closeTestApp(app)
  }
})().then(() => process.exit(0)).catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
