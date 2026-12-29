#!/usr/bin/env node
// Fixed check run "fresh first start with real sign-ins" – exactly the state of a new user:
// packaged app, real home folder (real CLI logins), fresh data folder (temporary, never the real one), no project,
// PATH as when launched from the Finder. Sends no message (costs nothing), writes nothing to the real data folder.
//
//   npm run dist:dir && node scripts/check-first-start.cjs
//   LEITSTAND_CHECK_SEND=1 …  additionally a chat without a project with Claude haiku (one short run on the subscription):
//                             own folder, reply, entry under "Chats", no project card
//
// Playwright: PLAYWRIGHT_MODULE=/path/to/node_modules/playwright (Alraune does not ship it).
//
// Plus the "as with a real mouse" stage (scripts/lib/ui-audit.cjs): in every sidebar state (open, closed,
// sliding over), in full screen (only simulated as an event, the window stays where it is) and narrow, no clickable
// element may sit under a title bar drag region or be covered by another element. The user's mouse
// stays free: everything runs via Playwright in the test instance's window, no macOS permission needed.
const { mkdtempSync, rmSync, existsSync } = require('node:fs')
const { auditUi } = require('./lib/ui-audit.cjs')
const { tmpdir, homedir } = require('node:os')
const { join, resolve } = require('node:path')

const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
// LEITSTAND_APP=/path/Alraune.app checks a build in a different dist folder
const APP = process.env.LEITSTAND_APP ? join(resolve(process.env.LEITSTAND_APP), 'Contents/MacOS/Alraune') : resolve(__dirname, '../dist/mac-arm64/Alraune.app/Contents/MacOS/Alraune')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const problems = []
const check = (ok, text) => {
  console.log(`${ok ? '✓' : '✗'} ${text}`)
  if (!ok) problems.push(text)
}

/** "As with a real mouse" stage: drag regions and overlap in all states. */
async function uiAudit(app, w, data) {
  const size = (wd, h) => app.evaluate(({ BrowserWindow }, [wd, h]) => BrowserWindow.getAllWindows()[0].setContentSize(wd, h), [wd, h])
  const fullscreen = (on) =>
    app.evaluate(({ BrowserWindow }, on) => BrowserWindow.getAllWindows()[0].webContents.send('leitstand:event', { type: 'window.fullscreen', on }), on)
  const collapsed = () => w.evaluate(() => !document.querySelector('[role=toolbar][aria-label="Title bar"] [aria-label^="Hide sidebar"]'))
  const setCollapsed = async (want) => {
    if ((await collapsed()) !== want) {
      await w.keyboard.press('Meta+Backslash')
      await sleep(500)
    }
  }
  const go = async (name) => {
    const was = await collapsed()
    await setCollapsed(false)
    // Only click in the sidebar (headings and cards carry the same names), then check the switch
    const before = await w.evaluate(() => document.body.innerText.length)
    await w.locator('nav').getByText(name, { exact: true }).first().click()
    await sleep(800)
    if ((await w.evaluate(() => document.body.innerText.length)) === before) console.log(`  Note: view "${name}" unchanged`)
    await setCollapsed(was)
  }
  const found = []
  const run = async (state) => {
    const r = await auditUi(w, state)
    for (const p of r.problems) found.push(`${state}: ${p.kind === 'drag' ? 'under drag region' : `covered by ${p.by}`} – "${p.label}" at ${p.at}`)
  }
  // A project, so the project view and headers are checked too (temporary folder, belongs to the test data folder)
  const folder = mkdtempSync(join(data, 'projekt-'))
  await w.evaluate((f) => window.leitstand.invoke('projects.create', { name: 'Check project', path: f }), folder)
  await sleep(800)
  const VIEWS = ['Projects', 'Your library', 'Check project']
  // Harnesses, connectors, skills, plugins and devices have been in Settings instead of the sidebar since 961409e
  const SETTINGS = ['Harnesses', 'Routing', 'Connectors', 'Skills', 'Plugins', 'Devices']
  const inSettings = async (name, state) => {
    const nav = w.locator('nav[aria-label="Settings sections"]')
    if (!(await nav.count())) {
      await w.keyboard.press('Meta+Comma')
      await sleep(600)
      check((await nav.count()) > 0, `Settings open with ⌘, (${state})`)
    }
    await nav.getByText(name, { exact: true }).first().click()
    await sleep(700)
    await run(`${state}, Settings → ${name}`)
  }
  for (const [wd, h, tag] of [[1440, 900, 'wide'], [760, 700, 'narrow']]) {
    await size(wd, h)
    await sleep(600)
    for (const c of [false, true]) {
      await setCollapsed(c)
      for (const v of VIEWS) {
        await go(v)
        await run(`${tag}, sidebar ${c ? 'closed' : 'open'}, ${v}`)
      }
    }
    for (const n of SETTINGS) await inSettings(n, tag)
    await w.keyboard.press('Escape')
    await sleep(400)
    await w.mouse.move(3, Math.round(h / 2))
    await sleep(900)
    await run(`${tag}, sidebar sliding over`)
    await w.mouse.move(Math.round(wd / 2), Math.round(h / 2))
    await sleep(700)
    await fullscreen(true)
    await sleep(400)
    await run(`${tag}, full screen, sidebar closed`)
    await setCollapsed(false)
    await run(`${tag}, full screen, sidebar open`)
    await fullscreen(false)
    await sleep(300)
  }
  await size(1440, 900)
  for (const f of found) console.log('  ' + f)
  check(found.length === 0, `as with a real mouse: nothing clickable under drag regions or covered${found.length ? ` – ${found.length} finding(s)` : ''}`)
}

;(async () => {
  if (!existsSync(APP)) throw new Error(`Packaged app missing: ${APP} – run npm run dist:dir first`)
  const data = mkdtempSync(join(tmpdir(), 'leitstand-first-start-'))
  // real data folder ("Alraune" since the migration, "leitstand" before): must not be created or changed by the check run
  const real = join(homedir(), 'Library', 'Application Support', existsSync(join(homedir(), 'Library', 'Application Support', 'Alraune')) ? 'Alraune' : 'leitstand')
  const realBefore = existsSync(real)
  const app = await launchTestApp(_electron, {
    executablePath: APP,
    env: { HOME: homedir(), USER: process.env.USER, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(__dirname, 'fake-harness'), LEITSTAND_DATA_DIR: data, LEITSTAND_PEER_PORT: '47911' }
  })
  try {
    const w = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
    const errors = []
    w.on('pageerror', (e) => errors.push(e.message))
    await sleep(4000)
    check((await w.getByTestId('onboarding').count()) > 0, 'Setup appears on first start')
    const skip = w.getByRole('button', { name: /Skip|Later/ }).first()
    if (await skip.count()) await skip.click()
    await sleep(1200)

    const harnesses = await w.evaluate(() => window.leitstand.invoke('harness.list'))
    console.log('  Harnesses:', harnesses.map((h) => `${h.id}=${h.status}`).join(', '))
    check(harnesses.some((h) => h.status === 'connected'), 'at least one harness signed in (real logins are found)')
    check(harnesses.filter((h) => h.status === 'not_installed').length < harnesses.length, 'CLIs are found with the Finder PATH')

    const picker = w.getByRole('button', { name: /Message target/ })
    check((await picker.count()) === 1 && !(await picker.isDisabled()), 'Harness picker on the home screen is usable (without a project)')
    const placeholder = (await w.locator('[contenteditable][role=combobox]').first().getAttribute('aria-placeholder')) ?? ''
    check(!/project first/i.test(placeholder), `Input possible without a project ("${placeholder}")`)
    await picker.click()
    await sleep(400)
    const dialog = w.getByRole('dialog', { name: 'Message target' })
    const enabled = await dialog.locator('button:not([disabled])').count()
    check(enabled >= 2, `Picker shows selectable entries (${enabled})`)
    const logos = await dialog.locator('[data-harness-logo]').evaluateAll((els) => els.map((e) => e.getAttribute('data-harness-logo')))
    const missing = harnesses.map((h) => h.id).filter((id) => !logos.includes(id))
    check(missing.length === 0, `Initials for every harness in the picker${missing.length ? ' – missing: ' + missing.join(', ') : ''}`)
    await w.keyboard.press('Escape')
    const ring = await w.locator('svg circle[stroke-dasharray="2 3"]').count()
    check(ring === 0, 'no dashed ring that looks like a loading spinner')
    if (process.env.LEITSTAND_CHECK_SEND === '1') {
      await picker.click()
      await sleep(300)
      await dialog.getByRole('button', { name: /^Claude Code/ }).click()
      const haiku = dialog.getByRole('button', { name: /haiku/i }).first()
      if (await haiku.count()) await haiku.click()
      await w.keyboard.press('Escape')
      await w.locator('[contenteditable][role=combobox]').first().fill('Reply only with the word OK. No tools, no files.')
      await w.keyboard.press('Enter')
      const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
      let d
      for (let i = 0; i < 24; i++) {
        await sleep(5000)
        const ts = await inv('threads.list', 'prj_inbox')
        d = ts[0] && (await inv('threads.get', ts[0].id))
        if (d && !['running', 'queued'].includes(d.thread.status)) break
      }
      check(!!d && d.thread.status !== 'error', `Chat without a project ran (${d?.thread.status ?? 'no thread'})`)
      check(!!d?.thread.worktreePath && d.thread.worktreePath.startsWith(join(data, 'scratch')) && existsSync(d.thread.worktreePath), 'own scratch folder')
      check(!!d?.messages.some((m) => m.role !== 'user' && /OK/.test(String(m.content))), 'reply received')
      check((await w.getByRole('navigation').getByText('Chats').count()) > 0, 'chat in the sidebar under "Chats"')
      check((await inv('projects.list')).length === 0, 'no project created')
    }
    await uiAudit(app, w, data)
    check(errors.length === 0, `no errors in the UI${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`)
    check(existsSync(real) === realBefore, 'real data folder untouched')
  } finally {
    await closeTestApp(app)
    rmSync(data, { recursive: true, force: true })
  }
  if (problems.length) {
    console.error(`\n${problems.length} problem(s).`)
    process.exit(1)
  }
  console.log('\nFirst start OK.')
})().catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
