// Check run "right-click menu": right-clicks links, selected text, the input field and the sidebar of a test instance (fake harness),
// reads the native menu that would open and runs its entries.
// Usage (Linux, after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-context-menu.cjs
const { join } = require('path')
const { mkdtempSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-context-menu-'))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const URL1 = 'https://github.com/m8rzel/alraune/pull/2'

;(async () => {
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: mkdtempSync(join(out, 'data-')), LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55615' }
  })
  const w = await app.firstWindow()
  const failed = []
  const check = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want)
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify({ got, want })}`}`)
    if (!ok) failed.push(name)
  }
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    await w.evaluate(() => window.leitstand.invoke('ui.setLocale', 'de')).catch(() => {})
    await w.reload()
    await sleep(2500)
    await w.keyboard.press('Escape')
    // Keep the menu instead of showing it: a native menu cannot be driven from here
    await app.evaluate(({ Menu }) => {
      Menu.prototype.popup = function () { globalThis.lastMenu = this }
    })
    const rightClick = async (x, y) => {
      await app.evaluate(() => { globalThis.lastMenu = null })
      await w.mouse.click(x, y, { button: 'right' })
      await sleep(250)
      return app.evaluate(() => globalThis.lastMenu?.items.map((i) => (i.type === 'separator' ? '-' : `${i.label}${i.enabled ? '' : ' (off)'}`)) ?? [])
    }
    const run = async (label) => {
      await app.evaluate(({ BrowserWindow }, label) => {
        const win = BrowserWindow.getAllWindows()[0]
        globalThis.lastMenu.items.find((i) => i.label === label).click({}, win, win.webContents)
      }, label)
      await sleep(250)
    }
    const setClip = (s) => app.evaluate(({ clipboard }, s) => clipboard.writeText(s), s)
    const readClip = () => app.evaluate(({ clipboard }) => clipboard.readText())
    const center = async (loc) => {
      const b = await loc.boundingBox()
      return [b.x + b.width / 2, b.y + b.height / 2]
    }

    const field = w.locator('[contenteditable][role=combobox]').last()
    await field.click()
    await setClip(`Hallo Welt ${URL1}`)
    check('empty input field', await rightClick(...(await center(field))), ['Ausschneiden (off)', 'Kopieren (off)', 'Einfügen', '-', 'Alles auswählen (off)'])
    await run('Einfügen')
    check('paste keeps the link as a tag', await field.locator('[data-link]').count(), 1)
    const [fx, fy] = await center(field)
    await rightClick(fx, fy)
    await run('Alles auswählen')
    check('input field with a selection', await rightClick(fx, fy), ['Ausschneiden', 'Kopieren', 'Einfügen', '-', 'Alles auswählen'])
    await run('Ausschneiden')
    check('cut yields the full address', await readClip(), `Hallo Welt ${URL1}`)
    await rightClick(fx, fy)
    await run('Einfügen')
    await w.keyboard.press('Enter')
    await sleep(4000)

    const bubble = w.locator('.bg-userbubble').first()
    const link = await center(bubble.locator('a').first())
    await setClip('')
    check('link', await rightClick(...link), ['Link öffnen', 'Link kopieren', 'Linktext kopieren'])
    await run('Link kopieren')
    check('link copied', await readClip(), URL1)

    const word = await bubble.evaluate((el) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      while (walk.nextNode()) {
        const at = walk.currentNode.data.indexOf('Welt')
        if (at < 0) continue
        const r = document.createRange()
        r.setStart(walk.currentNode, at)
        r.setEnd(walk.currentNode, at + 4)
        const b = r.getBoundingClientRect()
        return [b.x + b.width / 2, b.y + b.height / 2]
      }
    })
    await w.mouse.dblclick(...word)
    await sleep(300)
    check('selected text', await rightClick(...word), ['Kopieren'])
    await run('Kopieren')
    check('text copied', (await readClip()).trim(), 'Welt')
    check('reply field stays open', await w.getByRole('dialog', { name: 'Auf Auswahl antworten' }).count(), 1)
    await w.screenshot({ path: join(out, 'selection.png') })
    await w.keyboard.press('Escape')

    // The sidebar keeps its own menu; no second one on top
    const chat = w.getByText('Hallo Welt').first()
    check('own menu in the sidebar: no native one', await rightClick(...(await center(chat))), [])
    check('own menu in the sidebar is open', await w.getByRole('menu').count(), 1)
    await w.screenshot({ path: join(out, 'sidebar.png') })
    console.log(JSON.stringify({ failed, out }))
    if (failed.length) throw new Error(`${failed.length} failed`)
  } catch (e) {
    await w.screenshot({ path: join(out, 'error.png') }).catch(() => {})
    throw e
  } finally {
    await closeTestApp(app)
  }
})().then(() => process.exit(0)).catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
