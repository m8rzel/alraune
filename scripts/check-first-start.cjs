#!/usr/bin/env node
// Fester Prüflauf „frischer erster Start mit echten Anmeldungen“ – genau der Zustand eines neuen Nutzers:
// gepackte App, echter Benutzerordner (echte CLI-Logins), frischer Datenordner (temporär, nie der echte), kein Projekt,
// PATH wie beim Start aus dem Finder. Schickt keine Nachricht (kostet nichts), schreibt nichts in den echten Datenordner.
//
//   npm run dist:dir && node scripts/check-first-start.cjs
//   LEITSTAND_CHECK_SEND=1 …  zusätzlich ein Chat ohne Projekt mit Claude haiku (ein kurzer Lauf aufs Abo):
//                             eigener Ordner, Antwort, Eintrag unter „Chats“, keine Projekt-Karte
//
// Playwright: PLAYWRIGHT_MODULE=/pfad/zu/node_modules/playwright (Alraune bringt es nicht selbst mit).
//
// Dazu die Stufe „wie mit echter Maus“ (scripts/lib/ui-audit.cjs): in allen Zuständen der Seitenleiste (offen, zu,
// aufgleitend), im Vollbild (nur als Ereignis nachgestellt, das Fenster bleibt, wo es ist) und schmal darf kein klickbares
// Element unter einem Ziehbereich der Titelleiste liegen oder von einem anderen Element überdeckt sein. Die Maus des
// Nutzers bleibt frei: alles läuft über Playwright im Fenster der Testinstanz, keine macOS-Freigabe nötig.
const { mkdtempSync, rmSync, existsSync } = require('node:fs')
const { auditUi } = require('./lib/ui-audit.cjs')
const { tmpdir, homedir } = require('node:os')
const { join, resolve } = require('node:path')

const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
// LEITSTAND_APP=/pfad/Alraune.app prüft einen Bau in einem anderen dist-Ordner
const APP = process.env.LEITSTAND_APP ? join(resolve(process.env.LEITSTAND_APP), 'Contents/MacOS/Alraune') : resolve(__dirname, '../dist/mac-arm64/Alraune.app/Contents/MacOS/Alraune')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const problems = []
const check = (ok, text) => {
  console.log(`${ok ? '✓' : '✗'} ${text}`)
  if (!ok) problems.push(text)
}

/** Stufe „wie mit echter Maus“: Ziehbereiche und Überdeckung in allen Zuständen. */
async function uiAudit(app, w, data) {
  const size = (wd, h) => app.evaluate(({ BrowserWindow }, [wd, h]) => BrowserWindow.getAllWindows()[0].setContentSize(wd, h), [wd, h])
  const fullscreen = (on) =>
    app.evaluate(({ BrowserWindow }, on) => BrowserWindow.getAllWindows()[0].webContents.send('leitstand:event', { type: 'window.fullscreen', on }), on)
  const collapsed = () => w.evaluate(() => !document.querySelector('[role=toolbar][aria-label="Titelleiste"] [aria-label^="Seitenleiste ausblenden"]'))
  const setCollapsed = async (want) => {
    if ((await collapsed()) !== want) {
      await w.keyboard.press('Meta+Backslash')
      await sleep(500)
    }
  }
  const go = async (name) => {
    const was = await collapsed()
    await setCollapsed(false)
    // Nur in der Seitenleiste klicken (Überschriften und Karten tragen dieselben Namen), dann den Wechsel prüfen
    const before = await w.evaluate(() => document.body.innerText.length)
    await w.locator('nav').getByText(name, { exact: true }).first().click()
    await sleep(800)
    if ((await w.evaluate(() => document.body.innerText.length)) === before) console.log(`  Hinweis: Ansicht „${name}“ unverändert`)
    await setCollapsed(was)
  }
  const found = []
  const run = async (state) => {
    const r = await auditUi(w, state)
    for (const p of r.problems) found.push(`${state}: ${p.kind === 'drag' ? 'unter Ziehbereich' : `überdeckt von ${p.by}`} – „${p.label}“ bei ${p.at}`)
  }
  // Ein Projekt, damit Projektansicht und Kopfzeilen mitgeprüft werden (temporärer Ordner, gehört zum Testdatenordner)
  const folder = mkdtempSync(join(data, 'projekt-'))
  await w.evaluate((f) => window.leitstand.invoke('projects.create', { name: 'Prüfprojekt', path: f }), folder)
  await sleep(800)
  const VIEWS = ['Projekte', 'Deine Bibliothek', 'Prüfprojekt']
  // Harnesses, Connectors, Skills, Plugins und Geräte liegen seit 961409e in den Einstellungen statt in der Seitenleiste
  const SETTINGS = ['Harnesses', 'Routing', 'Connectors', 'Skills', 'Plugins', 'Geräte']
  const inSettings = async (name, state) => {
    const nav = w.locator('nav[aria-label="Einstellungsbereiche"]')
    if (!(await nav.count())) {
      await w.keyboard.press('Meta+Comma')
      await sleep(600)
      check((await nav.count()) > 0, `Einstellungen öffnen sich mit ⌘, (${state})`)
    }
    await nav.getByText(name, { exact: true }).first().click()
    await sleep(700)
    await run(`${state}, Einstellungen → ${name}`)
  }
  for (const [wd, h, tag] of [[1440, 900, 'breit'], [760, 700, 'schmal']]) {
    await size(wd, h)
    await sleep(600)
    for (const c of [false, true]) {
      await setCollapsed(c)
      for (const v of VIEWS) {
        await go(v)
        await run(`${tag}, Seitenleiste ${c ? 'zu' : 'offen'}, ${v}`)
      }
    }
    for (const n of SETTINGS) await inSettings(n, tag)
    await w.keyboard.press('Escape')
    await sleep(400)
    await w.mouse.move(3, Math.round(h / 2))
    await sleep(900)
    await run(`${tag}, Seitenleiste aufgleitend`)
    await w.mouse.move(Math.round(wd / 2), Math.round(h / 2))
    await sleep(700)
    await fullscreen(true)
    await sleep(400)
    await run(`${tag}, Vollbild, Seitenleiste zu`)
    await setCollapsed(false)
    await run(`${tag}, Vollbild, Seitenleiste offen`)
    await fullscreen(false)
    await sleep(300)
  }
  await size(1440, 900)
  for (const f of found) console.log('  ' + f)
  check(found.length === 0, `wie mit echter Maus: nichts Klickbares unter Ziehbereichen oder überdeckt${found.length ? ` – ${found.length} Fund(e)` : ''}`)
}

;(async () => {
  if (!existsSync(APP)) throw new Error(`Gepackte App fehlt: ${APP} – erst npm run dist:dir`)
  const data = mkdtempSync(join(tmpdir(), 'leitstand-first-start-'))
  // echter Datenordner (seit dem Umzug „Alraune“, davor „leitstand“): darf durch den Prüflauf nicht entstehen oder sich ändern
  const real = join(homedir(), 'Library', 'Application Support', existsSync(join(homedir(), 'Library', 'Application Support', 'Alraune')) ? 'Alraune' : 'leitstand')
  const realBefore = existsSync(real)
  const app = await _electron.launch({
    executablePath: APP,
    env: { HOME: homedir(), USER: process.env.USER, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LEITSTAND_TEST: '1', LEITSTAND_FAKE_HARNESS_DIR: join(__dirname, 'fake-harness'), LEITSTAND_DATA_DIR: data, LEITSTAND_PEER_PORT: '47911' }
  })
  try {
    const w = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
    const errors = []
    w.on('pageerror', (e) => errors.push(e.message))
    await sleep(4000)
    check((await w.getByTestId('onboarding').count()) > 0, 'Einrichtung erscheint beim ersten Start')
    const skip = w.getByRole('button', { name: /Überspringen|Später/ }).first()
    if (await skip.count()) await skip.click()
    await sleep(1200)

    const harnesses = await w.evaluate(() => window.leitstand.invoke('harness.list'))
    console.log('  Harnesses:', harnesses.map((h) => `${h.id}=${h.status}`).join(', '))
    check(harnesses.some((h) => h.status === 'connected'), 'mindestens eine Harness angemeldet (echte Logins werden gefunden)')
    check(harnesses.filter((h) => h.status === 'not_installed').length < harnesses.length, 'CLIs werden mit Finder-PATH gefunden')

    const picker = w.getByRole('button', { name: /Ziel der Nachricht/ })
    check((await picker.count()) === 1 && !(await picker.isDisabled()), 'Harness-Auswahl auf der Startseite bedienbar (ohne Projekt)')
    const placeholder = (await w.locator('textarea').first().getAttribute('placeholder')) ?? ''
    check(!/zuerst ein Projekt/i.test(placeholder), `Eingabe ohne Projekt möglich („${placeholder}“)`)
    await picker.click()
    await sleep(400)
    const dialog = w.getByRole('dialog', { name: 'Ziel der Nachricht' })
    const enabled = await dialog.locator('button:not([disabled])').count()
    check(enabled >= 2, `Auswahl zeigt wählbare Einträge (${enabled})`)
    const logos = await dialog.locator('[data-harness-logo]').evaluateAll((els) => els.map((e) => e.getAttribute('data-harness-logo')))
    const missing = harnesses.map((h) => h.id).filter((id) => !logos.includes(id))
    check(missing.length === 0, `Logo für jede Harness in der Auswahl${missing.length ? ' – fehlt: ' + missing.join(', ') : ''}`)
    await w.keyboard.press('Escape')
    const ring = await w.locator('svg circle[stroke-dasharray="2 3"]').count()
    check(ring === 0, 'kein gestrichelter Ring, der wie ein Ladekreis aussieht')
    if (process.env.LEITSTAND_CHECK_SEND === '1') {
      await picker.click()
      await sleep(300)
      await dialog.getByRole('button', { name: /^Claude Code/ }).click()
      const haiku = dialog.getByRole('button', { name: /haiku/i }).first()
      if (await haiku.count()) await haiku.click()
      await w.keyboard.press('Escape')
      await w.locator('textarea').first().fill('Antworte nur mit dem Wort OK. Keine Werkzeuge, keine Dateien.')
      await w.keyboard.press('Enter')
      const inv = (c, ...a) => w.evaluate(([c, a]) => window.leitstand.invoke(c, ...a), [c, a])
      let d
      for (let i = 0; i < 24; i++) {
        await sleep(5000)
        const ts = await inv('threads.list', 'prj_inbox')
        d = ts[0] && (await inv('threads.get', ts[0].id))
        if (d && !['running', 'queued'].includes(d.thread.status)) break
      }
      check(!!d && d.thread.status !== 'error', `Chat ohne Projekt gelaufen (${d?.thread.status ?? 'kein Thread'})`)
      check(!!d?.thread.worktreePath && d.thread.worktreePath.startsWith(join(data, 'scratch')) && existsSync(d.thread.worktreePath), 'eigener Scratch-Ordner')
      check(!!d?.messages.some((m) => m.role !== 'user' && /OK/.test(String(m.content))), 'Antwort angekommen')
      check((await w.getByRole('navigation').getByText('Chats').count()) > 0, 'Chat in der Seitenleiste unter „Chats“')
      check((await inv('projects.list')).length === 0, 'kein Projekt angelegt')
    }
    await uiAudit(app, w, data)
    check(errors.length === 0, `keine Fehler in der Oberfläche${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`)
    check(existsSync(real) === realBefore, 'echter Datenordner unberührt')
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
  }
  if (problems.length) {
    console.error(`\n${problems.length} Problem(e).`)
    process.exit(1)
  }
  console.log('\nErster Start in Ordnung.')
})().catch((e) => {
  console.error('Prüflauf abgebrochen:', e.message)
  process.exit(1)
})
