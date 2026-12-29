// Check run "links as tags": types, pastes, deletes and sends web addresses in the input field of a test instance (fake harness)
// and compares the text with what a plain text field would hold. Saves screenshots.
// Usage (Linux, after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-link-tags.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-links-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const URL1 = 'https://claude.ai/code/artifact/085f57b4-5e64-4d26-8f3f-b1a05cc4ca69'
const URL2 = 'https://github.com/m8rzel/alraune/pull/2'
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55614' }
  })
  const w = await app.firstWindow()
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  const failed = []
  let n = 0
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
    const field = w.locator('[contenteditable][role=combobox]').last()
    const key = (k, times = 1) => (async () => { for (let i = 0; i < times; i++) await w.keyboard.press(k) })()
    const type = (s) => w.keyboard.type(s)
    const clip = (s) => app.evaluate(({ clipboard }, s) => clipboard.writeText(s), s)
    const readClip = () => app.evaluate(({ clipboard }) => clipboard.readText())
    const paste = async (s) => { await clip(s); await key(`${MOD}+v`); await sleep(80) }
    const state = () => field.evaluate((el) => {
      const walk = (x) => x.nodeType === 3 ? x.data : x.dataset?.link ?? (x.nodeName === 'BR' ? '' : [...x.childNodes].map(walk).join(''))
      return { text: walk(el), tags: [...el.querySelectorAll('[data-link]')].map((t) => t.textContent) }
    })
    const expect = async (name, text, tags) => {
      n++
      const s = await state()
      const ok = s.text === text && s.tags.length === tags
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify({ got: s, want: { text, tags } })}`}`)
      if (!ok) failed.push(name)
    }
    const clear = async () => { await key(`${MOD}+a`); await key('Backspace') }
    const shot = (name) => w.screenshot({ path: join(out, `${name}.png`) })

    await field.click()
    await shot('0-empty')
    await type('ja dann bau das so, link kommt von hier: ')
    await paste(URL1)
    await expect('paste makes a tag', `ja dann bau das so, link kommt von hier: ${URL1}`, 1)
    await shot('1-pasted')
    await type(' danke')
    await expect('typing on behind the tag', `ja dann bau das so, link kommt von hier: ${URL1} danke`, 1)
    await key('ArrowLeft', 6)
    await type('!')
    await expect('arrow keys: ! in front of " danke"', `ja dann bau das so, link kommt von hier: ${URL1}! danke`, 1)
    await key('ArrowLeft', 2)
    await type('X ')
    await expect('arrow keys skip the tag as one', `ja dann bau das so, link kommt von hier: X ${URL1}! danke`, 1)
    await key('Delete')
    await expect('Delete removes the whole tag', 'ja dann bau das so, link kommt von hier: X ! danke', 0)
    await key(`${MOD}+z`)
    await expect('undo brings the tag back', `ja dann bau das so, link kommt von hier: X ${URL1}! danke`, 1)
    await key(`${MOD}+Shift+z`)
    await expect('redo', 'ja dann bau das so, link kommt von hier: X ! danke', 0)
    await clear()
    await expect('empty again', '', 0)

    await type(`siehe ${URL2}`)
    await expect('an address being typed stays text', `siehe ${URL2}`, 0)
    await type(' ok')
    await expect('finished with a space', `siehe ${URL2} ok`, 1)
    await key('Backspace', 3)
    await expect('tag stays when deleting behind it', `siehe ${URL2}`, 1)
    await key('Backspace')
    await expect('Backspace removes the whole tag', 'siehe ', 0)
    await paste(URL2)
    await key('Shift+Enter')
    await type('neue Zeile')
    await expect('line break behind a tag', `siehe ${URL2}\nneue Zeile`, 1)
    await key('Shift+Enter', 2)
    await type('x')
    await expect('empty lines', `siehe ${URL2}\nneue Zeile\n\nx`, 1)
    await key(`${MOD}+a`)
    await key(`${MOD}+c`)
    n++
    if ((await readClip()) !== `siehe ${URL2}\nneue Zeile\n\nx`) failed.push('copy yields full addresses')
    await key(`${MOD}+x`)
    await expect('cut', '', 0)
    await key(`${MOD}+v`)
    await sleep(80)
    await expect('paste back', `siehe ${URL2}\nneue Zeile\n\nx`, 1)
    await clear()

    await paste(URL1)
    await type(' eins zwei')
    await key(process.platform === 'darwin' ? 'Alt+Backspace' : 'Control+Backspace')
    await expect('delete a word', `${URL1} eins `, 1)
    await key('Home')
    await type('A ')
    await expect('text in front of a tag at the start', `A ${URL1} eins `, 1)
    await key('Shift+End')
    await type('b')
    await expect('typing over a selection with a tag', 'A b', 0)
    await clear()
    await type('/')
    await sleep(300)
    n++
    if (!(await w.getByRole('listbox').count())) failed.push('slash list')
    await key('Enter')
    await sleep(200)
    n++
    if (!(await w.getByRole('button', { name: /^Entfernen|entfernen$/ }).count())) failed.push('slash pill')
    await key('Backspace')
    await expect('slash text is gone', '', 0)

    await paste(URL2)
    await type(' x')
    const tagBox = await field.locator('[data-link]').boundingBox()
    await w.mouse.click(tagBox.x + tagBox.width - 5, tagBox.y + tagBox.height / 2)
    await type(',')
    await expect('click on the right of a tag', `${URL2}, x`, 1)
    await w.mouse.click(tagBox.x + 3, tagBox.y + tagBox.height / 2)
    await type('Da')
    await expect('click on the left of a tag, typing directly in front', `Da${URL2}, x`, 1)
    await clear()

    await w.keyboard.insertText('eins\n\nzwei')
    await expect('several lines inserted at once', 'eins\n\nzwei', 0)
    await clear()

    // IME (dead keys, Chinese …)
    const cdp = await w.context().newCDPSession(w)
    await paste(URL1)
    await type(' ')
    await cdp.send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 })
    await cdp.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 })
    await cdp.send('Input.insertText', { text: '日本' })
    await sleep(80)
    await expect('IME input', `${URL1} 日本`, 1)
    await clear()

    await paste(Array.from({ length: 30 }, (_, i) => `Zeile ${i}`).join('\n'))
    n++
    const box = await field.evaluate((el) => ({ h: el.clientHeight, top: el.scrollTop, max: el.scrollHeight - el.clientHeight }))
    if (box.h > 262 || box.max - box.top > 4) failed.push(`long text scrolls to the cursor ${JSON.stringify(box)}`)
    await clear()

    await type('ja dann bau das so, link kommt von hier: ')
    await paste(URL1)
    await type(' und ')
    await paste(`${URL2} sowie https://www.example.com/blog/2026/eine-ziemlich-lange-adresse?ref=x`)
    await shot('2-three')
    const sent = (await state()).text
    await key('Enter')
    await sleep(4000)
    await shot('3-sent')
    const bubble = w.locator('.bg-userbubble').first()
    n++
    const hrefs = await bubble.locator('a').evaluateAll((l) => l.map((a) => a.getAttribute('href')))
    if (hrefs.length !== 3 || hrefs[0] !== URL1) failed.push(`sent message ${JSON.stringify(hrefs)}`)
    n++
    const copied = await bubble.evaluate((el) => { getSelection().selectAllChildren(el); return getSelection().toString() })
    if (copied !== sent) failed.push(`copying the sent message ${JSON.stringify(copied)}`)
    await w.evaluate(() => { document.documentElement.classList.add('dark'); document.documentElement.dataset.theme = 'dark' })
    await shot('4-dark')
    if (errors.length) failed.push(`page errors: ${errors.join(' | ')}`)
    console.log(JSON.stringify({ checks: n, failed, out }, null, 1))
    if (failed.length) throw new Error(`${failed.length} failed`)
  } catch (e) {
    await w.screenshot({ path: join(out, 'error.png') }).catch(() => {})
    throw e
  } finally {
    writeFileSync(join(out, 'errors.log'), errors.join('\n'))
    await closeTestApp(app)
  }
})().then(() => process.exit(0)).catch((e) => {
  console.error('Check run aborted:', e.message)
  process.exit(1)
})
