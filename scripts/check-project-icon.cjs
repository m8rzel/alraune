// Check run "own image as project icon": chooses an SVG and a wide PNG, switches to a symbol and back, removes the image
// and checks the file in the project folder. Saves screenshots.
// Usage (Linux, after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-project-icon.cjs
const { join } = require('path')
const { existsSync, mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-icon-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0f766e"/><path d="M14 44 28 20l8 13 5-7 9 18z" fill="#fff"/><circle cx="45" cy="18" r="5" fill="#fbbf24"/></svg>'
const WIDE = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#be185d"/><circle cx="100" cy="100" r="60" fill="#fff"/></svg>'

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55617' }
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
    const project = await inv('projects.create', { name: 'dreamride', path: mkdtempSync(join(data, 'dreamride-')), color: '#A8357E' })
    await inv('projects.create', { name: 'Webseite', path: mkdtempSync(join(data, 'web-')) })
    const file = join(project.path, '.leitstand', 'icon.png')
    await w.reload()
    await sleep(2500)
    await w.keyboard.press('Escape')
    await w.getByText('dreamride', { exact: true }).first().click()
    await sleep(1500)
    const iconButton = w.getByLabel('Projektsymbol und -farbe anpassen')
    await iconButton.click()
    await sleep(300)
    await shot('1-before')
    const input = w.locator('input[type=file][accept*="image/x-icon"]')
    await input.setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(LOGO) })
    await sleep(800)
    check('image lies in the project folder', existsSync(file))
    check('title bar shows it', (await iconButton.locator('img').count()) === 1)
    const count = await w.locator('img[src^="data:image/png"]').count()
    check('sidebar, title bar and picker show it', count >= 3, count)
    check('the picker stays open and marks it', (await w.getByLabel('Eigenes Bild', { exact: true }).getAttribute('aria-pressed')) === 'true')
    await shot('2-logo')
    await w.getByLabel('Symbol rocket').click()
    await sleep(200)
    check('symbol replaces the image, file stays', (await iconButton.locator('img').count()) === 0 && existsSync(file))
    await w.getByLabel('Initialen', { exact: true }).click()
    await sleep(200)
    check('initials despite an image', (await iconButton.textContent()).length > 0 && (await iconButton.locator('img').count()) === 0)
    await w.getByLabel('Eigenes Bild', { exact: true }).click()
    await sleep(200)
    check('back to the image', (await iconButton.locator('img').count()) === 1)
    await input.setInputFiles({ name: 'kaputt.png', mimeType: 'image/png', buffer: Buffer.from('no image') })
    await sleep(500)
    check('broken file: message, old image stays', (await w.getByText('Dieses Bild kann nicht als Symbol verwendet werden.').count()) > 0 && (await iconButton.locator('img').count()) === 1)
    // Drag & drop with a wide image: whole, with transparent margins
    await w.evaluate((svg) => {
      const dt = new DataTransfer()
      dt.items.add(new File([svg], 'breit.svg', { type: 'image/svg+xml' }))
      const el = document.querySelector('input[accept*="image/x-icon"]').parentElement
      for (const type of ['dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
    }, WIDE)
    await sleep(800)
    const px = await iconButton.locator('img').evaluate((img) => {
      const c = document.createElement('canvas')
      c.width = c.height = 256
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0)
      const a = (x, y) => [...g.getImageData(x, y, 1, 1).data]
      return { top: a(128, 20)[3], left: a(4, 128), size: [img.naturalWidth, img.naturalHeight] }
    })
    check('dropped wide image is whole and centered', px.top === 0 && px.left[0] > 170 && px.left[3] === 255 && px.size.join() === '256,256', px)
    await input.setInputFiles({ name: 'schwarz.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28"/></svg>') })
    await sleep(800)
    const corner = await iconButton.locator('img').evaluate((img) => {
      const c = document.createElement('canvas')
      c.width = c.height = 256
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0)
      return [g.getImageData(3, 3, 1, 1).data, g.getImageData(128, 128, 1, 1).data].map((d) => [...d].join())
    })
    check('black transparent logo gets a light background', corner[0] === '255,255,255,255' && corner[1] === '0,0,0,255', corner)
    await w.reload()
    await sleep(2500)
    check('still there after a reload', (await w.locator('img[src^="data:image/png"]').count()) >= 1)
    if (!(await iconButton.count())) await w.getByText('dreamride', { exact: true }).first().click()
    await sleep(800)
    await iconButton.click()
    await sleep(300)
    await input.setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(LOGO) })
    await sleep(800)
    await w.evaluate(() => { document.documentElement.classList.add('dark'); document.documentElement.dataset.theme = 'dark' })
    await sleep(300)
    await shot('3-dark')
    await w.getByLabel('Bild entfernen').click()
    await sleep(600)
    check('removed: file gone, initials back', !existsSync(file) && (await iconButton.locator('img').count()) === 0)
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
