// Check run "paste a link or configuration": throwaway instance, pastes real public examples (npx, uvx, Docker) and a
// GitHub link into "Add connector", starts them without real keys and saves screenshots in light and dark.
// Needs network, npx, uvx and Docker. Usage (after npm run build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> node scripts/check-connector-paste.cjs [GitHub link]
const { join } = require('path')
const { mkdtempSync, writeFileSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-paste-'))
const link = process.argv[2] || 'https://github.com/makenotion/notion-mcp-server'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const EXAMPLES = [
  ['link', link],
  ['npx', '{"mcpServers":{"everything":{"command":"npx","args":["-y","@modelcontextprotocol/server-everything"]}}}'],
  ['uvx', 'uvx mcp-server-time'],
  ['docker', 'docker run -i --rm mcp/time'],
  ['missing', '{"broken":{"command":"alraune-no-such-program","args":[]}}'],
  ['ends', 'npx -y cowsay@1.6.0 hello']
]

;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), LEITSTAND_PEER_PORT: '55617' }
  })
  const w = await app.firstWindow()
  w.setDefaultTimeout(8000)
  const shot = (name) => w.screenshot({ path: join(out, name + '.png') })
  const button = (name) => w.getByRole('button', { name, exact: true })
  const field = w.getByPlaceholder('https://github.com/owner/repo')
  const open = async () => {
    await button('Connector hinzufügen').first().click()
    await field.waitFor()
  }
  const read = async (text) => {
    await field.fill(text)
    await button('Lesen').click()
    await w.getByText('Zurück', { exact: true }).waitFor({ timeout: 45_000 })
    await sleep(300)
  }
  const both = async (name) => {
    for (const mode of ['light', 'dark']) {
      await w.evaluate((m) => document.documentElement.classList.toggle('dark', m === 'dark'), mode)
      await sleep(350)
      await shot(`${name}-${mode}`)
    }
    await w.evaluate(() => document.documentElement.classList.remove('dark'))
  }
  const seen = {}
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
    await inv('ui.setLocale', 'de').catch(() => {})
    await w.reload()
    await sleep(2500)
    await w.keyboard.press('Escape')
    await w.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await sleep(800)
    await w.getByText('Connectors', { exact: true }).last().click()
    await sleep(800)
    await open()
    await both('1-field')
    await read(link)
    seen.preview = await w.getByRole('dialog').last().innerText()
    await both('2-preview')
    if ((await inv('hub.connectors.list')).length) throw new Error('reading must not save anything')
    await button('Abbrechen').click()
    for (const [name, text] of EXAMPLES) {
      await open()
      await read(text)
      // Never a real key
      for (const secret of await w.locator('input[type=password]').all()) await secret.fill('test-not-a-real-key')
      await button('Bestätigen und starten').click()
      const end = await Promise.race([
        button('Fertig').waitFor({ timeout: 90_000 }).then(() => 'ok'),
        w.getByRole('alert').waitFor({ timeout: 90_000 }).then(() => 'error')
      ])
      await sleep(300)
      seen[name] = [end, end === 'ok' ? '' : await w.getByRole('alert').innerText()]
      await both(`3-${name}`)
      await button(end === 'ok' ? 'Fertig' : 'Schließen').last().click()
      await sleep(300)
    }
    await both('4-list')
    const list = await inv('hub.connectors.list')
    console.log(JSON.stringify({ seen, list: list.map((c) => [c.name, c.status, c.command, c.args, c.tools]) }, null, 1))
    const bad = EXAMPLES.filter(([n]) => n !== 'link' && seen[n][0] !== (n === 'missing' || n === 'ends' ? 'error' : 'ok'))
    if (bad.length) throw new Error(`unexpected result: ${bad.map(([n]) => n).join(', ')}`)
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
