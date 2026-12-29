// Check run "images and videos directly in the chat": the fake harness attaches a video and images with result_attach. Checks
// that they appear large in the thread and in the project chat, that the video plays and seeks, and saves screenshots.
// Usage (after npx electron-vite build, needs ffmpeg):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-chat-media.cjs
const { join } = require('path')
const { execFileSync } = require('child_process')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-media-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ffmpeg = (...a) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a])

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const folder = mkdtempSync(join(out, 'project-'))
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=390x844:r=30:d=8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(folder, 'zwischenstand.mp4'))
  ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:d=1', '-frames:v', '1', join(folder, 'breit.png'))
  ffmpeg('-f', 'lavfi', '-i', 'smptebars=s=390x844:d=1', '-frames:v', '1', join(folder, 'hoch.png'))
  const original = readFileSync(join(folder, 'breit.png'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), FAKE_HARNESS_SCENARIO: 'attach-media', LEITSTAND_PEER_PORT: '55617' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(5000)
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  w.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const shot = (name) => w.screenshot({ path: join(out, `${name}.png`) })
  // Plays the last video (in the thread, if one is open) and seeks in it
  const playback = () =>
    w.getByTestId('chat-video').last().evaluate(async (v) => {
      v.muted = true
      const wait = (ms) => new Promise((r) => setTimeout(r, ms))
      await v.play()
      await wait(700)
      const played = v.currentTime
      v.pause()
      v.currentTime = 6
      await wait(500)
      return { played, at: v.currentTime, duration: v.duration, width: v.videoWidth, error: v.error?.message ?? null }
    })
  const good = (p) => p.played > 0.1 && Math.abs(p.at - 6) < 0.1 && Math.abs(p.duration - 8) < 0.2 && p.width === 390 && !p.error
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    await inv('ui.setLocale', 'de').catch(() => {})
    const p = await inv('projects.create', { name: 'dreamride', path: folder })
    const title = 'Video vom Zwischenstand'
    const th = await inv('threads.start', { projectId: p.id, title, prompt: 'Zeig mir den Stand\nAttach: zwischenstand.mp4\nAttach: breit.png, hoch.png', harness: 'claude-code' })
    for (let k = 0; k < 60; k++) {
      await sleep(250)
      if (!['running', 'queued'].includes((await inv('threads.get', th.id)).thread.status)) break
    }
    // The original is gone, as after applying a worktree: the chat still has its copy
    for (const f of ['zwischenstand.mp4', 'breit.png', 'hoch.png']) rmSync(join(folder, f))
    await w.reload()
    await sleep(2500)
    await w.keyboard.press('Escape')
    await w.getByText('dreamride', { exact: true }).first().click()
    await sleep(2500)
    check('project chat: video', (await w.getByTestId('chat-video').count()) === 1, await w.getByTestId('chat-video').count())
    check('project chat: two images', (await w.getByTestId('chat-image').locator('img').count()) === 2, await w.getByTestId('chat-image').count())
    const chat = await playback()
    check('project chat: video plays and seeks', good(chat), chat)
    await shot('1-project-chat')
    // Right click: keep the menu and the dialog instead of showing them, native ones cannot be driven from here
    const saved = join(out, 'saved.png')
    rmSync(saved, { force: true })
    await app.evaluate(({ Menu, dialog, clipboard }, saved) => {
      Menu.prototype.popup = function () { globalThis.lastMenu = this }
      dialog.showSaveDialog = async (_win, o) => ((globalThis.saveName = o.defaultPath), { canceled: false, filePath: saved })
      clipboard.clear()
    }, saved)
    const run = (label) => app.evaluate(({ BrowserWindow }, label) => {
      const win = BrowserWindow.getAllWindows()[0]
      globalThis.lastMenu.items.find((i) => i.label === label).click({}, win, win.webContents)
    }, label)
    const labels = () => app.evaluate(() => globalThis.lastMenu?.items.map((i) => i.label || '-') ?? [])
    await w.getByTestId('chat-image').first().click({ button: 'right' })
    await sleep(400)
    const forImage = await labels()
    check('right click on an image: menu', forImage.includes('Bild kopieren') && forImage.includes('Bild sichern unter …'), forImage)
    await run('Bild sichern unter …')
    await run('Bild kopieren')
    await sleep(500)
    check('saves the original', existsSync(saved) && readFileSync(saved).equals(original), await app.evaluate(() => globalThis.saveName))
    const size = await app.evaluate(async ({ clipboard, nativeImage }) => {
      const item = (await clipboard.read())[0]
      return item ? nativeImage.createFromBuffer(Buffer.from(await (await item.getType('image/png')).arrayBuffer())).getSize() : {}
    })
    check('copies the original', size.width === 1280 && size.height === 720, size)
    await w.getByTestId('chat-video').first().click({ button: 'right', position: { x: 60, y: 60 } })
    await sleep(400)
    const forVideo = await labels()
    check('right click on a video: menu', forVideo.includes('Video sichern unter …') && !forVideo.includes('Bild kopieren'), forVideo)
    await w.getByTestId('chat-image').first().click()
    await sleep(1200)
    await shot('2-image-large')
    await w.keyboard.press('ArrowRight')
    await sleep(500)
    await w.keyboard.press('Escape')
    await w.locator('button[title="Thread öffnen"]', { hasText: title }).first().click()
    await sleep(2500)
    // The project chat stays open next to the thread
    const both = [await w.getByTestId('chat-video').count(), await w.getByTestId('chat-image').count()]
    check('thread: video and images', both[0] === 2 && both[1] === 4, both)
    const thread = await playback()
    check('thread: video plays and seeks', good(thread), thread)
    await shot('3-thread')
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
