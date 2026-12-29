// Check run "3D models": the fake harness checks, creates and changes a model through the real tools; the real builder window
// constructs it. Looks at the card, the 3D view (section, measuring, drawing), all downloads and the sealing of the builder.
// Usage (after npx electron-vite build):
//   PLAYWRIGHT_PATH=<playwright> CHECK_OUT=<folder> ELECTRON_BIN=node_modules/electron/dist/electron xvfb-run -a node scripts/check-models.cjs
const { join } = require('path')
const { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } = require('fs')
const repo = join(__dirname, '..')
const { _electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { closeTestApp, launchTestApp } = require('./lib/test-app.cjs')
const out = process.env.CHECK_OUT || mkdtempSync(join(require('os').tmpdir(), 'alraune-models-'))
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const SOURCE = `const width = param('Breite', 60, { min: 50, max: 120 }), depth = 30, height = 45, wall = 5, hole = 6
const holes = [25, 45].map((x) => cylinder(hole / 2, wall + 2, { at: [x, depth / 2, -1] }))
return shape(box(width, depth, wall)).fuse(box(wall, depth, height))
  .fillet(edgeFinder().inDirection('Y').atDistance(0, [wall, depth / 2, wall]), 4)
  .cutAll(holes).val`
// Everything a hostile model could try; the build itself has to go on
const HOSTILE = `const tries = {
  fetch: () => fetch('https://example.com/'), own: () => fetch('alraune-cad://page/'), file: () => fetch('file:///etc/passwd'),
  socket: () => new Promise((ok, no) => { const s = new WebSocket('wss://example.com'); s.onopen = ok; s.onerror = no }),
  image: () => new Promise((ok, no) => { const i = new Image(); i.onload = ok; i.onerror = no; i.src = 'https://example.com/a.png' }),
  frame: () => { throw typeof require + typeof process }
}
for (const [k, f] of Object.entries(tries)) await Promise.race([Promise.resolve().then(f), new Promise((_, no) => setTimeout(no, 1500, 'timeout'))]).then(() => console.log(k + ' OPEN'), () => console.log(k + ' closed'))
return box(1, 1, 1)`
const PLACE = { type: 'place', label: 'Hinstellen', back: 'Wegnehmen', target: 'Haltewinkel', from: [0, -120, 80], start: 'away' }
const SCENES = [
  { name: 'Auf dem Tisch', room: 'workshop', model: { at: [0, -250, 0] }, objects: [{ name: 'Tasse', prop: 'mug', at: [150, -250, 0.5] }], actions: [PLACE, { type: 'push', label: 'Tasse anstoßen', target: 'Tasse', direction: [1, 0, 0] }] },
  { name: 'Fallen lassen', room: 'desk', model: { at: [0, -300, 0.5] }, loose: ['Haltewinkel'], actions: [{ type: 'drop', label: 'Fallen lassen', target: 'Haltewinkel', height: 120 }] }
]

const LOADS = [{ name: '3 kg vorn', fixed: [{ label: 'Wand', area: { min: [-1, 0, 5], max: [1, 30, 45], facing: [-1, 0, 0] } }], loads: [{ label: 'Tasche', kg: 3, area: { min: [40, 0, 4], max: [60, 30, 6], facing: [0, 0, 1] } }], material: { id: 'petg', print: { walls: 4, infill: 0.3 }, temperature: 40 } }]

const STEPS = {
  minutes: 15,
  materials: [{ name: 'Schraube 4 × 40 mit Dübel', amount: '2' }],
  steps: [
    { title: 'Drucken', text: 'Der Winkel liegt auf der Seite, {Breite} lang, ohne Stützen.', parts: ['Haltewinkel'], from: [0, -60, 0] },
    { title: 'Anschrauben', text: 'Durch beide Löcher in die Wand schrauben.', view: 'top', uses: ['2× Schraube 4 × 40'], warning: 'Vorher auf Leitungen prüfen.' }
  ]
}
;(async () => {
  const data = mkdtempSync(join(out, 'data-'))
  const folder = mkdtempSync(join(out, 'project-'))
  const app = await launchTestApp(_electron, {
    executablePath: process.env.ELECTRON_BIN || join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [repo, ...(process.platform === 'linux' ? ['--no-sandbox', '--password-store=basic', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'] : [])],
    env: { ...process.env, LEITSTAND_DATA_DIR: data, LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(repo, 'scripts/fake-harness'), FAKE_HARNESS_SCENARIO: 'tool-calls', LEITSTAND_PEER_PORT: '55618' }
  })
  app.process().stderr.on('data', (b) => /\[cad\]|\[mcp\]|\[thumbs\]/.test(String(b)) && console.log('  app:', String(b).trim().slice(0, 400)))
  const w = await app.firstWindow()
  w.setDefaultTimeout(8000)
  const errors = []
  w.on('pageerror', (e) => errors.push(String(e)))
  const failed = []
  const check = (name, ok, got) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)}`}`)
    if (!ok) failed.push(name)
  }
  const shot = (name) => w.screenshot({ path: join(out, `${name}.png`) })
  const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
  try {
    await sleep(1500)
    await w.evaluate(() => {
      localStorage.setItem('leitstand.onboardingDone', 'true')
      localStorage.setItem('leitstand.language', JSON.stringify('de'))
    })
    await inv('ui.setLocale', 'de').catch(() => {})
    const p = await inv('projects.create', { name: 'werkstatt', path: folder })
    const call = (tool, args) => `Call: ${tool} ${JSON.stringify(args)}`
    const t0 = Date.now()
    const th = await inv('threads.start', {
      projectId: p.id,
      title: 'Haltewinkel konstruieren',
      harness: 'claude-code',
      prompt: [
        'Bau mir einen Haltewinkel',
        call('model_check', { source: SOURCE }),
        call('model_check', { source: HOSTILE }),
        call('model_check', { source: 'const a = 1\nreturn nope(a)' }),
        call('model_create', { title: 'Haltewinkel', source: SOURCE }),
        call('model_create', { title: 'Noch einer', source: SOURCE }),
        call('model_update', { artifact_id: '$ID', edits: [{ old_text: 'hole = 6', new_text: 'hole = 8' }], note: 'Bohrungen 8 mm' }),
        call('model_scenes', { artifact_id: '$ID', check_only: true, scenes: [{ name: 'Luft', room: 'desk', model: { at: [0, -300, 0] }, objects: [{ name: 'Buch', prop: 'book', at: [2000, -300, 0] }] }] }),
        call('model_scenes', { artifact_id: '$ID', scenes: [{ ...SCENES[0], objects: [{ name: 'Tasse', prop: 'mug', at: [0, 0, 0], size: [3] }] }] }),
        call('model_scenes', { artifact_id: '$ID', scenes: SCENES }),
        call('model_loads', { artifact_id: '$ID', cases: [{ ...LOADS[0], fixed: [{ label: 'Wand', area: { at: [900, 0, 0], radius: 5 } }] }] }),
        call('model_loads', { artifact_id: '$ID', cases: LOADS }),
        call('model_update', { artifact_id: '$ID', edits: [{ old_text: 'wall = 5', new_text: 'wall = 6' }], note: 'Dicker' }),
        call('model_steps', { artifact_id: '$ID', instructions: { steps: [{ title: 'Falsch', text: 'x', parts: ['Deckel'] }] } }),
        call('model_steps', { artifact_id: '$ID', instructions: STEPS }),
        call('artifact_read', { artifact_id: '$ID' }),
        call('artifact_update', { artifact_id: '$ID', html: '<h1>x</h1>' }),
        call('model_read', { artifact_id: '$ID' })
      ].join('\n')
    })
    for (let k = 0; k < 1200; k++) {
      await sleep(250)
      if (!['running', 'queued'].includes((await inv('threads.get', th.id)).thread.status)) break
    }
    const said = (await inv('threads.get', th.id)).messages.filter((m) => m.kind === 'text' && m.role !== 'user').map((m) => m.content).join('\n')
    console.log(`     tools took ${((Date.now() - t0) / 1000).toFixed(1)} s`)
    require('fs').writeFileSync(join(out, 'answers.txt'), said)
    check('check: dimensions', /Built, not saved\.[\s\S]*Size 60 × 30 × 45 mm/.test(said), said.slice(0, 800))
    check('check: picture possible', !/No picture/.test(said), 'no picture')
    check('builder window sealed', (said.match(/ closed/g) || []).length === 6 && !/ OPEN/.test(said), said.match(/\w+ (closed|OPEN)/g))
    check('error names the line', /Line 2: nope is not defined/.test(said), said.slice(0, 1500))
    check('second model refused', /already has a 3D model/.test(said))
    check('page tools point to the model tools', /with model_read/.test(said) && /Change it with model_update/.test(said))
    const a = (await inv('hub.artifacts.list', p.id))[0]
    check('scenes: what falls is reported', /Checked, not saved\.[\s\S]*Buch has fallen/.test(said), said.slice(-3000))
    check('scenes: wrong input is named', /the size of mug is fixed/.test(said), said.slice(-3000))
    check('scenes: saved, film possible, no problems', /Version 3[\s\S]*No problems found/.test(said) && !/No pictures/.test(said), said.slice(-3000))
    check('loads: an area beside the part is named', /Nothing saved\. These cases cannot be computed/.test(said), said.slice(-5000))
    check('loads: computed, pictures possible', /Version 4[\s\S]*"3 kg vorn": safety factor [\d.]+/.test(said) && /The pictures show "3 kg vorn"/.test(said), said.slice(-5000))
    check('loads: computed again after a change', /Version 5[\s\S]*Load tests computed again:\n"3 kg vorn"/.test(said), said.slice(-5000))
    check('steps: unknown part is named', /Nothing saved\.\n- "Falsch": there is no part "Deckel"/.test(said), said.slice(-3000))
    check('steps: saved with pictures', /Version 6/.test(said) && !/No pictures/.test(said), said.slice(-3000))
    check('one artifact, version 6, model', a && a.version === 6 && a.isModel === true && a.kind === 'html', a)

    await w.reload()
    await sleep(2000)
    await w.keyboard.press('Escape')
    await w.getByText('werkstatt', { exact: true }).first().click()
    await sleep(4000)
    await shot('1-project')
    check('card says 3D model', (await w.getByTestId('artifact-card').first().innerText()).includes('3D-Modell'))
    await w.getByTestId('artifact-card').first().click()
    await sleep(3000)
    const frame = async () => {
      for (let k = 0; k < 40; k++) {
        for (const f of w.frames()) if (f.url().startsWith('leitstand-artifact:') && (await f.locator('.m-bar').count())) return f
        await sleep(200)
      }
      throw new Error('no 3D view')
    }
    let f = await frame()
    await shot('2-view')
    check('German controls', (await f.locator('.m-bar').first().innerText()).includes('Messen'))
    const box = await f.locator('canvas').boundingBox()
    // More than background: the picture has the color of the part
    const colors = await f.evaluate(() => {
      const url = window.AlrauneModelViewer.snapshot({ width: 400, height: 300 })
      return new Promise((ok) => {
        const i = new Image()
        i.onload = () => {
          const c = document.createElement('canvas')
          c.width = 400
          c.height = 300
          const g = c.getContext('2d')
          g.drawImage(i, 0, 0)
          const d = g.getImageData(0, 0, 400, 300).data
          let n = 0
          for (let k = 0; k < d.length; k += 4) if (d[k + 2] - d[k] > 15) n++
          ok(n)
        }
        i.src = url
      })
    })
    check('part is visible', colors > 5000, colors)
    await f.getByRole('button', { name: 'Schnitt', exact: true }).click()
    await sleep(500)
    await shot('3-section')
    await f.getByRole('button', { name: 'Schnitt', exact: true }).click()
    // Measuring: from above, the two holes are on the middle line; click next to their rims
    await f.locator('select').selectOption('Top')
    await f.getByRole('button', { name: 'Messen', exact: true }).click()
    await sleep(300)
    const spots = await f.evaluate(() => {
      const r = document.querySelector('canvas').getBoundingClientRect()
      return { w: r.width, h: r.height }
    })
    const click = async (x) => {
      await w.mouse.click(box.x + spots.w * x, box.y + spots.h * 0.5)
      return f.locator('.m-measure').innerText()
    }
    const rims = []
    for (let x = 0.3; x < 0.9; x += 0.02) if (/Kreis[^–]*8 mm$/.test((await click(x)).trim())) rims.push(x)
    // Switching off and on forgets the points; the outermost rims belong to different holes
    for (let k = 0; k < 2; k++) await f.getByRole('button', { name: 'Messen', exact: true }).click()
    await click(rims[0])
    const measured = await click(rims.at(-1))
    check('distance between the holes', /Zwischen den Achsen 20 mm/.test(measured), { rims, measured })
    await shot('4-measure')
    await f.getByRole('button', { name: 'Zeichnung', exact: true }).click()
    await sleep(600)
    await shot('5-drawing')
    // Scenes: the hand puts the part down, the button then offers the way back; the second scene has another button
    await f.getByRole('button', { name: 'Ausprobieren', exact: true }).click()
    await f.getByRole('button', { name: 'Hinstellen', exact: true }).click({ timeout: 40000 })
    await f.getByRole('button', { name: 'Wegnehmen', exact: true }).waitFor({ timeout: 60000 })
    await shot('7-try')
    check('scene has an action at each thing', (await f.locator('.m-act button:visible').allInnerTexts()).join() === 'Wegnehmen,Tasse anstoßen')
    await f.locator('.m-bar:visible').getByRole('button', { name: 'Fallen lassen', exact: true }).click()
    await f.locator('.m-act button').first().waitFor({ timeout: 20000 })
    await shot('8-try-drop')
    // Load test: more load with the slider, weak point, explanation
    await f.getByRole('button', { name: '3 kg vorn', exact: true }).click()
    const factor = () => f.locator('.m-result h2').innerText()
    const before = await factor()
    await f.getByRole('slider', { name: 'Aufgebrachte Last' }).focus()
    for (let k = 0; k < 5; k++) await w.keyboard.press('ArrowRight')
    check('load test: more load, smaller safety factor', /^Sicherheitsfaktor \d+,\d$/.test(before) && Number((await factor()).replace(/\D/g, '')) < Number(before.replace(/\D/g, '')), [before, await factor()])
    await f.getByRole('button', { name: 'Schwachstelle finden' }).click()
    await f.getByRole('button', { name: 'Ergebnis erklären' }).click()
    await sleep(1500)
    check('load test: weak point named', /Spitzenlast bei [\d,]+ % der Festigkeit/.test(await f.locator('.m-pill.tip').innerText()))
    await shot('9-load')
    // Size sliders: the shape follows, applying saves a version with new load tests
    await f.getByRole('button', { name: '3D', exact: true }).click()
    if (!(await f.locator('.m-sizes').isVisible())) await f.getByRole('button', { name: 'Größen', exact: true }).click()
    await shot('10-sizes')
    await f.locator('.m-sizes input[type=range]').fill('100')
    await f.locator('.m-size', { hasText: '100 × 30 × 45 mm' }).waitFor({ timeout: 20000 })
    await f.getByRole('button', { name: 'Übernehmen', exact: true }).isEnabled()
    check('size slider: nothing saved yet', (await inv('hub.artifacts.list', p.id))[0].version === 6)
    await sleep(800)
    await shot('11-sizes-changed')
    await f.getByRole('button', { name: 'Übernehmen', exact: true }).click()
    for (let k = 0; k < 240 && (await inv('hub.artifacts.list', p.id))[0].version < 7; k++) await sleep(250)
    await sleep(2500)
    f = await frame()
    check('size slider: new version is shown', /100 × 30 × 45 mm/.test(await f.locator('.m-size').innerText()))
    await f.getByRole('button', { name: '3 kg vorn', exact: true }).click()
    check('size slider: load test computed again', (await factor()) !== before, [before, await factor()])
    await shot('12-sizes-saved')
    // Building instructions, with the new width from the slider in the text
    await f.getByRole('button', { name: 'Anleitung', exact: true }).click()
    await shot('13-steps')
    await f.getByRole('button', { name: 'Los geht’s', exact: true }).click()
    check('steps: current size in the text', /Schritt 1 von 2[\s\S]*100 mm lang/.test(await f.locator('.m-steps').innerText()))
    await sleep(600)
    await shot('14-step')
    // Library and full page, older version with its scripts
    await w.getByText('Deine Bibliothek', { exact: true }).first().click()
    await sleep(2500)
    await shot('6-library')
    // An empty picture is about 2 KB; both versions must show the part
    const thumbs = readdirSync(join(data, 'thumbs')).map((n) => statSync(join(data, 'thumbs', n)).size)
    check('thumbnails show the part', thumbs.length > 0 && thumbs.every((n) => n > 8000), thumbs)
    // Library: type, page and older version
    await inv('ui.setLocale', 'de').catch(() => {})
    for (const format of ['step', 'stl', '3mf', 'pdf', 'png', 'html']) await inv('hub.artifacts.download', a.id, format, { toProjectFolder: true })
    const files = readdirSync(join(folder, 'Exporte'))
    const sizes = Object.fromEntries(files.map((x) => [x, statSync(join(folder, 'Exporte', x)).size]))
    console.log('    ', JSON.stringify(sizes))
    check('six files', files.length === 6 && Object.values(sizes).every((n) => n > 1000), sizes)
    check('STEP content', readFileSync(join(folder, 'Exporte', 'Haltewinkel.step'), 'utf8').includes("PRODUCT('Haltewinkel'"))
    check('PDF: drawing and instructions', (readFileSync(join(folder, 'Exporte', 'Haltewinkel.pdf'), 'latin1').match(/\/Type\s*\/Page\b/g) || []).length === 3)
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
