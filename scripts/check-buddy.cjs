// Check run "desk buddy": the app against the device simulator (buddy/). Switch on and pair in the settings, answer a card by
// touch, speak a task. The voice comes from a substitute helper; the real recognition is not part of this run.
// Usage (after npx electron-vite build and cd buddy/firmware && pio run -e sim):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-buddy.cjs
const { createHmac } = require('crypto')
const { mkdirSync, mkdtempSync, writeFileSync } = require('fs')
const { connect, createServer } = require('net')
const tls = require('tls')
const { join } = require('path')
const { pathToFileURL } = require('url')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-buddy-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const failed = []
const check = (name, ok, got) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
  if (!ok) failed.push(name)
}
async function until(what, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(80)) {
    const v = await what()
    if (v) return v
  }
  return null
}

;(async () => {
  const { SimDevice, toPng } = await import(pathToFileURL(join(repo, 'buddy/sim/device.mjs')).href)
  const data = mkdtempSync(join(out, 'data-'))
  // Short path: Unix sockets allow only about 100 characters
  const socket = join(mkdtempSync('/tmp/buddy-'), 's')
  const helper = join(out, 'dictation-helper')
  writeFileSync(helper, `#!/usr/bin/env node
console.log(JSON.stringify({ type: 'ready' }))
let n = 0
process.stdin.on('data', (d) => (n += d.length)).on('end', () => {
  console.log(JSON.stringify({ type: 'final', text: n > 3000 && process.argv.includes('--stdin-audio') ? 'Bau auf der Startseite einen Kalender ein' : '', task: 0 }))
})
`, { mode: 0o755 })

  const device = new SimDevice()
  const more = device.size.units - 320
  const toDevice = []
  let connections = 0
  let commit = ''
  let hello = {}
  let cable = null
  const server = createServer((s) => {
    connections++
    cable = s
    s.setEncoding('utf8')
    device.onLine = (l) => {
      const m = JSON.parse(l)
      if (m.t === 'hello') hello = m
      if (m.t === 'pair_code') commit = m.c
      s.write(l)
    }
    s.on('data', (d) => (toDevice.push(d), device.write(d)))
    s.on('error', () => {})
  }).listen(socket)

  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_BUDDY_SOCKET: socket, LEITSTAND_DICTATION_HELPER: helper, LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), FAKE_HARNESS_SCENARIO: 'tool-calls', LEITSTAND_PEER_PORT: '55623' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(8000)
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  const frames = {}
  const frame = async (name) => (frames[name] = await device.frame())
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    await inv('ui.setLocale', 'de').catch(() => {})
    const p = await inv('projects.create', { name: 'Webshop', path: mkdtempSync(join(out, 'project-')) })
    await w.reload()
    await sleep(1200)
    check('off by default: nothing is opened', connections === 0 && !(await inv('buddy.status')).enabled, connections)

    await w.getByRole('button', { name: 'Geräte', exact: true }).first().click()
    const box = w.getByTestId('buddy-setting')
    await box.scrollIntoViewIfNeeded()
    await box.getByRole('switch').first().click()
    const pair = box.getByRole('button', { name: 'Koppeln' })
    await pair.waitFor()
    await sleep(1000)
    check('switched on: still nothing opened before the click', connections === 0, connections)
    await pair.click()
    await box.getByLabel('Code vom Display').waitFor()
    await frame('code')
    await w.screenshot({ path: join(out, 'settings-code.png') })
    let code = ''
    for (let i = 0; !code && i < 1e6; i++) {
      const c = String(i).padStart(6, '0')
      if (createHmac('sha256', c).update(`code|${hello.nh}|${hello.nd}`).digest('hex') === commit) code = c
    }
    const wrong = code === '111111' ? '222222' : '111111'
    await box.getByLabel('Code vom Display').fill(wrong)
    await box.getByRole('button', { name: 'Koppeln' }).click()
    check('a wrong code is refused', !!(await box.getByText('Das ist nicht der Code auf dem Display.').waitFor().then(() => true, () => false)))
    await box.getByLabel('Code vom Display').fill(code)
    await box.getByRole('button', { name: 'Koppeln' }).click()
    check('paired and connected', !!(await until(async () => (await inv('buddy.status')).link === 'connected')), await inv('buddy.status'))
    await sleep(300)
    await w.screenshot({ path: join(out, 'settings-connected.png') })
    const own = async () => (await inv('buddy.status')).settings
    check('the device reports its settings', (await own())?.vol === 40, await own())
    await box.getByRole('switch', { name: 'Stumm' }).click()
    check('a switch in the window changes the device', !!(await until(async () => (await own())?.mute === true)))
    await device.tap(220, 18)
    await device.tap(120, 66)
    await frame('settings')
    await device.tap(120, 116)
    check('a tap on the device changes the window', !!(await until(async () => !(await box.getByRole('switch', { name: 'Stumm' }).isChecked().catch(() => true)))))
    await box.getByTestId('buddy-device-settings').scrollIntoViewIfNeeded()
    await w.screenshot({ path: join(out, 'settings-device.png') })
    for (let i = 0; i < 2; i++) await device.tap(20, 18)

    const th = await inv('threads.start', { projectId: p.id, title: 'Menü für das Handy bauen', harness: 'claude-code', prompt: `Call: decision_request ${JSON.stringify({ question: 'Wo soll das Menü auf dem Handy sitzen?', options: ['Unten als Leiste', 'Oben links'] })}` })
    const lit = await until(async () => (await device.light()).r > 0, 20_000)
    check('a question lights up the device', !!lit, await inv('decisions.list', p.id))
    await sleep(900)
    await frame('question')
    await device.tap(120, 212 + more)
    const d = await until(async () => (await inv('decisions.list', p.id)).find((x) => x.status === 'answered'))
    check('the tap answers the card', d && d.options.find((o) => o.id === d.answer || o.label === d.answer)?.label === 'Unten als Leiste', d)
    check('the light goes out', !!(await until(async () => (await device.light()).r === 0)))
    await sleep(3000)
    await frame('home')

    await device.tap(210, 295 + more)
    // An own logo goes through the real image code of Electron; the project is the first tile, 104 … 136 of 240 units
    await inv('projects.setIcon', p.id, await w.evaluate(() => {
      const c = Object.assign(document.createElement('canvas'), { width: 64, height: 64 })
      const g = c.getContext('2d')
      g.fillStyle = '#ff0000'
      g.fillRect(0, 0, 64, 64)
      return c.toDataURL('image/png')
    }))
    const red = async () => {
      const f = await device.frame()
      const v = f.readUInt16LE((Math.round((58 * device.size.width) / 240) * device.size.width + device.size.width / 2) * 2)
      return v >> 11 > 28 && (v & 0x7ff) === 0
    }
    check('the logo of the project is on the display', !!(await until(red)), toDevice.join('').length)
    await frame('logo')
    await device.tap(120, 158 + more / 2)
    await sleep(900)
    await frame('listen')
    await device.tap(120, 158 + more / 2)
    await sleep(1200)
    await frame('confirm')
    const chat = async () => (await inv('chat.list', p.id)).filter((m) => m.role === 'user')
    check('nothing is sent before the confirmation', (await chat()).length === 0, await chat())
    await device.tap(175, 240 + more)
    const m = await until(async () => (await chat())[0])
    check('after it the text is in the project chat', m?.content === 'Bau auf der Startseite einen Kalender ein' && m.meta?.via === 'buddy', m)
    await sleep(300)
    await frame('sent')

    // Without a cable: password typed in the window, then the "cable" is pulled and the device calls over TLS, against the real
    // TLS of Electron. The bridge does what src/air.cpp does on the board
    const wireless = box.getByTestId('buddy-wireless')
    await wireless.getByRole('switch', { name: 'Kabellos' }).click()
    await wireless.getByText('Heimnetz').waitFor()
    await wireless.getByRole('button', { name: 'Verbinden' }).first().click()
    await wireless.getByLabel('WLAN-Passwort').fill('geheim123')
    await wireless.scrollIntoViewIfNeeded()
    await w.screenshot({ path: join(out, 'settings-wifi-password.png') })
    await wireless.getByLabel('WLAN-Passwort').press('Enter')
    check('joined with the password from the window', !!(await until(async () => (await inv('buddy.status')).wifi?.radio === 'online')))
    await until(async () => (await device.tls()).address)
    device.power(4100, true)
    await sleep(100)
    device.power(3900, false)
    server.close()
    cable.destroy()
    const to = await until(async () => {
      const t = await device.tls()
      return t.wanted ? t : null
    })
    check('cable out: the device wants to connect without it', !!to)
    const dial = (key) => new Promise((resolve, reject) => {
      const s = tls.connect({ host: '127.0.0.1', port: to.address.port, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', ciphers: 'ECDHE-PSK-AES128-CBC-SHA:@SECLEVEL=0', checkServerIdentity: () => undefined, pskCallback: () => ({ psk: Buffer.from(key, 'hex'), identity: to.identity }) })
      s.setEncoding('utf8')
      s.once('secureConnect', () => resolve(s)).once('error', reject)
    })
    check('a wrong key is refused', await dial('ab'.repeat(32)).then(() => false, () => true))
    const air = await dial(to.key)
    device.onAirLine = (l) => air.write(l)
    air.on('data', (d) => (toDevice.push(d), device.writeAir(d))).on('close', () => device.airClosed()).on('error', () => {})
    check('no ticket for coming back without the key', !air.getTLSTicket())
    check('connected without a cable', !!(await until(async () => {
      const s = await inv('buddy.status')
      return s.link === 'connected' && s.way === 'air' && s.settings
    })), await inv('buddy.status'))
    await sleep(6000)
    check('and it stays connected', (await inv('buddy.status')).way === 'air')
    await wireless.scrollIntoViewIfNeeded()
    await w.screenshot({ path: join(out, 'settings-wireless.png') })
    await frame('wireless')

    // Off means off: nobody can even reach the port. On again it is the same port, and the device comes back by itself
    const open = () => new Promise((r) => {
      const c = connect(to.address.port, '127.0.0.1', () => (c.destroy(), r(true)))
      c.on('error', () => r(false))
    })
    check('while it is on, the app listens', await open())
    await inv('buddy.setEnabled', false)
    check('buddy switched off: nothing listens', !(await open()))
    await inv('buddy.setEnabled', true)
    check('switched on again: it listens again', !!(await until(open)))
    await wireless.getByRole('switch', { name: 'Kabellos' }).click()
    check('wireless switched off: nothing listens', !!(await until(async () => !(await open()))))
    await wireless.getByRole('switch', { name: 'Kabellos' }).click()
    check('and with it on again it does', !!(await until(open)))

    const wire = toDevice.join('')
    const ids = [p.id, th.id, d?.id, data, repo, '/Users/'].filter((x) => x && wire.includes(x))
    check('no internal IDs and no paths went to the device', ids.length === 0, ids)

    await box.getByRole('button', { name: 'Gerät vergessen' }).click()
    await w.getByText('Diesen Buddy vergessen?').waitFor()
    await w.screenshot({ path: join(out, 'settings-forget.png') })
    check('forgetting asks first', !!(await inv('buddy.status')).paired)
    await w.getByRole('dialog').last().getByRole('button', { name: 'Gerät vergessen' }).click()
    check('forgotten: no pairing, nothing listens', !!(await until(async () => !(await inv('buddy.status')).paired && !(await open()))))

    await box.getByRole('switch').first().click()
    check('switched off: the connection is gone', !!(await until(async () => (await inv('buddy.status')).link === 'off')))
    check('no errors in the window', errors.length === 0, errors)
  } catch (err) {
    check('run', false, String(err))
    await w.screenshot({ path: join(out, 'error.png') }).catch(() => {})
  } finally {
    for (const [k, f] of Object.entries(frames)) writeFileSync(join(out, `device-${k}.png`), toPng(f, device.size))
    if (Object.keys(frames).length) writeFileSync(join(out, 'device-all.png'), toPng(Object.values(frames), device.size, 1, 14))
    await closeTestApp(app)
    server.close()
    device.close()
  }
  console.log(failed.length ? `${failed.length} failed` : 'all ok', out)
  process.exit(failed.length ? 1 : 0)
})()
