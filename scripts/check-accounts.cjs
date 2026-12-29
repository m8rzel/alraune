// Check run "several accounts": test instance with the fake Claude Code, whose login depends on the config folder. Adds a
// second account, switches after a limit and saves screenshots of settings, limit message, picker and usage.
// Usage: PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-accounts.cjs   (first: npx electron-vite build)
// Linux without a display: xvfb-run, ELECTRON_BIN=node_modules/electron/dist/electron. Calls no model and no service.
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-accounts-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const main = join(data, 'claude-main')
  mkdirSync(main, { recursive: true })
  const login = (dir, o) => writeFileSync(join(dir, 'fake-login.json'), JSON.stringify(o))
  login(main, { authMethod: 'claude.ai', subscriptionType: 'max', email: 'privat@example.com', limited: true })
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, CLAUDE_CONFIG_DIR: main, CODEX_HOME: join(data, 'codex-main'), LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), FAKE_HARNESS_ACCOUNTS: '1', LEITSTAND_PEER_PORT: process.env.LEITSTAND_PEER_PORT || '55603' }
  })
  const log = []
  app.process().stdout.on('data', (d) => log.push(String(d)))
  app.process().stderr.on('data', (d) => log.push(String(d)))
  const w = await app.firstWindow()
  const shot = (name) => w.screenshot({ path: join(out, name + '.png') })
  try {
    await sleep(1500)
    await w.evaluate((lang) => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify(lang))
    }, process.env.CHECK_LANG || 'de')
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    await inv('ui.setLocale', process.env.CHECK_LANG || 'de').catch(() => {})
    await w.reload()
    await sleep(2500)
    await w.keyboard.press('Escape')

    // Settings: add an account, sign it in ("user" writes the login file), name both
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await sleep(800)
    await w.getByText('Harnesses', { exact: true }).last().click()
    await sleep(800)
    await shot('1-settings-single')
    const box = w.getByTestId('accounts-claude-code')
    await box.getByText(/Account hinzufügen|Add account/).click()
    await w.keyboard.type('Arbeit')
    await shot('2-add')
    await w.keyboard.press('Enter')
    await w.getByTestId('account-login').waitFor({ timeout: 15000 })
    await sleep(600)
    await shot('3-login')
    const added = (await inv('harness.list')).find((h) => h.id === 'claude-code').accounts[1]
    const dir = /CLAUDE_CONFIG_DIR='([^']+)'/.exec(added.loginCommand)[1]
    login(dir, { authMethod: 'claude.ai', subscriptionType: 'pro', email: 'arbeit@example.com' })
    await w.getByText(/Claude Pro/).first().waitFor({ timeout: 15000 })
    await shot('4-signed-in')
    await inv('accounts.rename', 'claude-code', 'main', 'Privat')
    await w.keyboard.press('Escape')
    await sleep(800)
    await shot('5-settings-two')
    await w.keyboard.press('Escape')

    // Thread: main account is at its limit, continue with the other one
    const project = await inv('projects.create', { name: 'Demo', path: mkdtempSync(join(data, 'project-')) })
    const t = await inv('threads.start', { projectId: project.id, title: 'Accounts testen', prompt: 'Hallo', harness: 'claude-code' })
    const idle = async () => {
      for (let k = 0; k < 80; k++) {
        await sleep(250)
        const d = await inv('threads.get', t.id)
        if (k > 2 && !['running', 'queued'].includes(d.thread.status)) return d
      }
      throw new Error('thread still running')
    }
    await idle()
    await w.reload()
    await sleep(2000)
    await w.getByText('Demo', { exact: true }).first().click()
    await sleep(800)
    await w.getByText('Accounts testen').first().click()
    await sleep(1500)
    // The transcript sticks to its end: scroll up by hand
    await w.getByTestId('limit-accounts').evaluate((el) => {
      let box = el.parentElement
      while (box && box.scrollHeight <= box.clientHeight + 20) box = box.parentElement
      box?.dispatchEvent(new WheelEvent('wheel', { deltaY: -500, bubbles: true }))
      box?.scrollTo(0, Math.max(0, box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - 250))
    })
    await sleep(600)
    await shot('6-limit')
    await w.getByTestId('limit-accounts').getByRole('button').first().click()
    await sleep(1000)
    const d = await idle()
    await sleep(800)
    await shot('7-continued')
    await w.getByRole('button', { name: /^Harness, /i }).last().click()
    await sleep(500)
    await shot('8-picker')
    await w.keyboard.press('Escape')

    // Project settings, then usage
    await w.getByRole('button', { name: /^(Projekteinstellungen|Project settings)/ }).first().click()
    await w.getByTestId('project-accounts').scrollIntoViewIfNeeded()
    await sleep(400)
    await shot('10-project')
    await w.keyboard.press('Escape')
    await sleep(300)
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await sleep(600)
    await w.getByText(/^(Nutzung|Usage)$/).last().click()
    await sleep(800)
    await shot('9-usage')
    console.log(JSON.stringify({ status: d.thread.status, messages: d.messages.map((m) => `${m.role}/${m.kind}: ${m.content.slice(0, 120)}`), account: await inv('accounts.thread', t.id), out }, null, 1))
  } catch (e) {
    await shot('error').catch(() => {})
    throw e
  } finally {
    writeFileSync(join(out, 'app.log'), log.join(''))
    // The terminal opened for the sign-in stays open and would hold the pipes: do not wait for it
    await closeTestApp(app)
  }
})().then(() => process.exit(0)).catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
