// Check run "artifacts of a project": flips through the tiles in the Threads tab, opens "Show all" and checks that the list
// only holds artifacts of the open project. Saves screenshots.
// Usage (Linux, after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-project-artifacts.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-artifacts-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const TITLES = ['Startseite Entwurf', 'Audit Bereiche', 'Ausbaustufen', 'Preisseite', 'Onboarding Ablauf', 'Einstellungen Vorschlag', 'Farbpalette', 'Wochenbericht', 'Notizen Interview', 'Roadmap 2027', 'Feature-Sheet']
const COLORS = ['#1f6f54', '#2f4bd8', '#a3561e', '#5b46c2', '#111827', '#0f766e', '#be185d', '#475569', '#b45309', '#1d4ed8', '#15803d']

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55616' }
  })
  const w = await app.firstWindow()
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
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
    const files = mkdtempSync(join(data, 'files-'))
    const add = async (projectId, title, color) => {
      const path = join(files, `${title}.html`)
      writeFileSync(path, `<!doctype html><meta charset=utf-8><body style="margin:0;font:28px sans-serif"><div style="background:${color};color:#fff;padding:60px"><h1>${title}</h1></div><p style="padding:40px">Beispielinhalt für ${title}.</p>`)
      await inv('hub.artifacts.importFile', { projectId, filePath: path, title, source: 'upload' })
      await sleep(15)
    }
    const demo = await inv('projects.create', { name: 'Demo', path: mkdtempSync(join(data, 'demo-')) })
    const other = await inv('projects.create', { name: 'Anderes', path: mkdtempSync(join(data, 'other-')) })
    for (let i = 0; i < TITLES.length; i++) await add(demo.id, TITLES[i], COLORS[i])
    await add(other.id, 'Fremdes Artefakt', '#000')
    await w.reload()
    await sleep(2500)
    await w.keyboard.press('Escape')
    await w.getByText('Demo', { exact: true }).first().click()
    await sleep(6000)
    const aside = w.getByRole('complementary', { name: 'Threads und Kontext' })
    const strip = aside.getByRole('group', { name: 'Artefakte' })
    const visible = () => strip.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return [...el.children].filter((c) => { const b = c.getBoundingClientRect(); return b.left >= r.left - 2 && b.right <= r.right + 2 }).map((c) => c.title || c.textContent)
    })
    check('8 tiles and "Show all"', (await strip.locator('> button').count()) === 9, await strip.locator('> button').count())
    check('three newest first', JSON.stringify(await visible()) === JSON.stringify(TITLES.slice(-3).reverse()), await visible())
    check('no arrow to the left at the start', (await aside.getByLabel('Vorherige Artefakte').count()) === 0)
    await shot('1-start')
    await aside.getByLabel('Weitere Artefakte').click()
    await sleep(900)
    check('next three', JSON.stringify(await visible()) === JSON.stringify(TITLES.slice(-6, -3).reverse()), await visible())
    await shot('2-next')
    await aside.getByLabel('Weitere Artefakte').click()
    await sleep(900)
    check('"Show all" at the end, no arrow to the right', (await visible()).includes('Alle anzeigen') && (await aside.getByLabel('Weitere Artefakte').count()) === 0, await visible())
    await shot('3-end')
    await strip.getByText('Alle anzeigen').click()
    await sleep(2500)
    const rows = () => aside.locator('.group > button:not([aria-haspopup]) .truncate').allTextContents()
    check('list: all artifacts of this project only', JSON.stringify(await rows()) === JSON.stringify([...TITLES].reverse()), await rows())
    await aside.locator('.group > button:not([aria-haspopup])').nth(2).hover()
    await shot('4-list')
    await aside.getByLabel('Suchen', { exact: true }).click()
    await w.keyboard.type('seite')
    await sleep(200)
    check('search', (await rows()).length === 2, await rows())
    await w.keyboard.press('Escape')
    await sleep(200)
    check('Esc closes only the search', (await rows()).length === TITLES.length, await rows())
    await aside.getByLabel('Sortieren und filtern').click()
    await w.getByText('Titel A–Z').click()
    await sleep(200)
    check('sorted by title', (await rows())[0] === 'Audit Bereiche', await rows())
    await aside.locator('.group > button:not([aria-haspopup])', { hasText: 'Audit Bereiche' }).click()
    await sleep(2000)
    check('opens as a tab in the content panel', (await w.getByRole('tab', { name: /Audit Bereiche/ }).count()) === 1)
    await shot('5-opened')
    await w.getByLabel('Audit Bereiche schließen').click()
    await sleep(800)
    check('back in the list after closing', (await rows()).length === TITLES.length, await rows())
    check('opened one is no longer new', !(await aside.locator('.group > button:not([aria-haspopup])', { hasText: 'Audit Bereiche' }).textContent()).includes('Neu'))
    await aside.getByText('Alle Dateien').click()
    await sleep(600)
    check('overview shows the latest five', (await rows()).length === 5, await rows())
    await shot('6-overview')
    await aside.getByText('Alle anzeigen').click()
    await sleep(300)
    await w.getByText('Anderes', { exact: true }).first().click()
    await sleep(800)
    await aside.getByRole('tab', { name: /Threads/ }).click()
    await sleep(800)
    const few = await visible()
    check('other project: its one artifact and "Show all"', few.length === 2 && few[0] === 'Fremdes Artefakt', few)
    await shot('7-few')
    await w.getByText('Demo', { exact: true }).first().click()
    await w.evaluate(() => { document.documentElement.classList.add('dark'); document.documentElement.dataset.theme = 'dark' })
    await sleep(2500)
    await shot('8-dark')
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
