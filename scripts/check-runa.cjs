// Check run "Runa": called into the chat, goal saved, hand-over, task, own view, heartbeat – in the real window with the fake
// harness (scenario "runa"). Looks at figure, texts and dark mode.
// Usage (after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-runa.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-runa-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const folder = mkdtempSync(join(out, 'project-'))
  const app = await _electron.launch({
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), FAKE_HARNESS_SCENARIO: 'runa', LEITSTAND_PEER_PORT: '55619' }
  })
  app.process().stderr.on('data', (b) => /\[runa\]/.test(String(b)) && console.log('  app:', String(b).trim().slice(0, 400)))
  const w = await app.firstWindow()
  w.setDefaultTimeout(30000)
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const shot = (name) => w.screenshot({ path: join(out, `${name}.png`), timeout: 60000 })
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  // The software-rendered fur keeps the page busy: click without waiting for it to become stable
  const click = (l) => l.dispatchEvent('click')
  const until = async (fn, ms = 30000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(250)) if (await fn()) return true
    return false
  }
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    await inv('ui.setLocale', 'de').catch(() => {})
    const p = await inv('projects.create', { name: 'startseite', path: folder })
    await w.reload()
    await sleep(2000)
    await w.keyboard.press('Escape')
    await w.getByText('startseite', { exact: true }).first().click()
    await click(w.getByRole('tab', { name: 'Runa' }))
    check('figure loads in 3D', await until(async () => (await w.getByTestId('runa-figure').getAttribute('data-live')) === 'true'))
    await sleep(2500)
    await shot('1-panel')
    await click(w.getByRole('button', { name: 'Runa dazuholen' }))
    await sleep(700)
    await shot('2-looking')
    const card = w.getByTestId('runa-message').first()
    await card.waitFor()
    await sleep(1500)
    await shot('3-answer')
    const said = await card.innerText()
    check('message with objection and evidence', /B, aber mit dem Bild aus A\./.test(said) && /Zeile 12/.test(said), said)
    await click(card.getByRole('button', { name: 'Als Ziel speichern' }))
    await card.getByText('Als Ziel gespeichert').waitFor()
    check('goal saved', (await inv('runa.brief', p.id)).goal === 'Mehr Downloads über die Startseite.', await inv('runa.brief', p.id))
    await click(card.getByRole('button', { name: 'An den Koordinator geben' }))
    await card.getByText('An den Koordinator gegeben').waitFor()
    check('coordinator got it', await until(async () => (await inv('chat.list', p.id)).some((m) => m.role === 'coordinator' && !m.meta.runa)), await inv('chat.list', p.id))
    await sleep(500)
    await click(card.getByRole('button', { name: 'Bleib dran, bis das Ziel erreicht ist' }))
    check('round 1, then content', await until(async () => {
      const m = (await inv('runa.overview')).mandates[0]
      return m && m.round === 1 && m.note === 'Jetzt führt es zum Ziel.'
    }), await inv('runa.overview'))
    await sleep(1500)
    await shot('4-stays')

    const before = (await inv('chat.list', p.id)).filter((m) => m.meta.runa).length
    await w.locator('[contenteditable][role=combobox]').last().focus()
    const field = () => w.locator('[contenteditable][role=combobox]').last().evaluate((el) => [el.textContent, el.querySelectorAll('[data-link]').length].join('|'))
    await w.keyboard.type('Hallo @Runa')
    check('"@Runa" becomes a tag at once', (await field()) === 'Hallo Runa|1', await field())
    await shot('4a-tag')
    await w.keyboard.type('way')
    check('a longer word is no tag', (await field()) === 'Hallo @Runaway|0', await field())
    for (let i = 0; i < 3; i++) await w.keyboard.press('Backspace')
    check('tag again', (await field()) === 'Hallo Runa|1', await field())
    await w.keyboard.press('Backspace')
    check('backspace deletes the whole tag', (await field()) === 'Hallo |0', await field())
    await w.keyboard.type('@Runa, passt das jetzt?')
    await shot('4b-typed')
    await w.keyboard.press('Enter')
    check('"@Runa" typed in the chat', await until(async () => (await inv('chat.list', p.id)).filter((m) => m.meta.runa).length === before + 1), (await inv('chat.list', p.id)).slice(-2))
    check('sent as full text, shown as a tag', (await inv('chat.list', p.id)).some((m) => m.role === 'user' && m.content === 'Hallo @Runa, passt das jetzt?') && (await w.getByTestId('mention-tag').count()) === 1)
    await sleep(800)
    await shot('4c-sent')
    await w.evaluate(() => document.documentElement.classList.add('dark'))
    await shot('4d-sent-dark')
    await w.evaluate(() => document.documentElement.classList.remove('dark'))
    await click(w.getByRole('button', { name: 'Runa', exact: true }).first())
    await w.getByTestId('runa-mandate').waitFor()
    await sleep(3000)
    await shot('5-today')
    await w.getByRole('textbox', { name: 'Nachricht an Runa' }).fill('Sag der Startseite, sie soll die Preise prüfen')
    await w.keyboard.press('Enter')
    check('passes on', await until(async () => /Weitergegeben an: startseite/.test(await w.getByTestId('runa-speech').innerText())), await w.getByTestId('runa-speech').innerText())
    await shot('6-told')
    await click(w.getByRole('tab', { name: 'Auftrag geben' }))
    await click(w.getByRole('combobox', { name: 'Projekt' }).or(w.getByRole('button', { name: 'Projekt', exact: true })).first()).catch(() => {})
    await sleep(500)
    await click(w.getByRole('option', { name: 'startseite' }).first())
    await w.getByTestId('runa-form').getByRole('radio', { name: /Gestaltung/ }).waitFor()
    await click(w.getByRole('radio', { name: /Gestaltung/ }))
    await sleep(3000)
    await shot('7-task')
    await click(w.getByRole('tab', { name: 'Herzschlag' }))
    await w.getByTestId('runa-heartbeat').waitFor()
    await sleep(800)
    await shot('8-heartbeat')
    await w.evaluate(() => document.documentElement.classList.add('dark'))
    await click(w.getByRole('tab', { name: 'Heute' }))
    await sleep(3000)
    await shot('9-today-dark')
    await w.setViewportSize({ width: 900, height: 700 }).catch(() => {})
    await sleep(2000)
    await shot('10-narrow')
    check('no page errors', errors.length === 0, errors)
  } catch (err) {
    failed.push('run')
    console.log('FAIL run', String(err).slice(0, 600))
    await shot('fail').catch(() => {})
  }
  await app.close().catch(() => {})
  console.log(failed.length ? `${failed.length} failed` : 'all good', out)
  process.exit(failed.length ? 1 : 0)
})()
