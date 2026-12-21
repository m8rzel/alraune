// Popup der Chrome-Erweiterung: Zustände, Texte ohne „null“, Symbole. Bildschirmfotos: scripts/shoot-extension-popup.cjs.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error reines JS der Erweiterung
import { compact, initials, popupModel, rowSubtitle } from '../extensions/chrome/lib.js'
// @ts-expect-error reines JS der Erweiterung
import { HARNESS_ICONS } from '../extensions/chrome/harness-icons.js'
import { HARNESS_LABELS } from '../src/shared/types'
import { BRAND_ICONS } from '../src/renderer/src/lib/brand-icons'
import { extensionMessages, stubChromeI18n } from './extension-i18n'

// Texte wie in einem deutschen Chrome (_locales/de)
stubChromeI18n('de')

const ROOT = join(__dirname, '..')
const ext = (p: string) => join(ROOT, 'extensions/chrome', p)

describe('Texte der Erweiterung (chrome.i18n)', () => {
  it('Englisch ist Standard, Deutsch hat dieselben Schlüssel und Platzhalter', () => {
    const manifest = JSON.parse(readFileSync(ext('manifest.json'), 'utf8'))
    expect(manifest.default_locale).toBe('en')
    expect(manifest.description).toBe('__MSG_extDescription__')
    const en = extensionMessages('en')
    const de = extensionMessages('de')
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort())
    for (const k of Object.keys(en)) expect(Object.keys(de[k].placeholders ?? {}), k).toEqual(Object.keys(en[k].placeholders ?? {}))
  })

  it('alle im Code genutzten Schlüssel gibt es', () => {
    const en = extensionMessages('en')
    for (const f of ['lib.js', 'popup.js', 'sidepanel.js', 'background.js', 'client.js', 'popup.html', 'sidepanel.html']) {
      const src = readFileSync(ext(f), 'utf8')
      const keys = [...src.matchAll(/(?:msg|getMessage)\('([A-Za-z0-9_]+)'/g), ...src.matchAll(/data-i18n="([A-Za-z0-9_]+)"/g)].map((m) => m[1])
      for (const k of keys) expect(en[k], `${f}: ${k}`).toBeDefined()
    }
  })
})

describe('Popup', () => {
  it('Zustände: verbinde, einrichten, zu, ruhig, arbeitet', () => {
    expect(popupModel({ app: null, reason: 'connecting', sessions: [] })).toMatchObject({ kind: 'connecting', pill: { state: 'connecting' } })
    expect(popupModel({ app: false, reason: 'host-missing', sessions: [] })).toMatchObject({ kind: 'setup', pill: { state: 'setup', text: 'Nicht eingerichtet' } })
    expect(popupModel({ app: false, reason: 'not-running', sessions: [] })).toMatchObject({ kind: 'off', pill: { state: 'off', text: 'Alraune ist zu' } })
    expect(popupModel({ app: true, sessions: [{ key: 'a', running: false }] })).toMatchObject({ kind: 'idle', pill: { text: 'Verbunden' }, running: [], recent: [{ key: 'a' }] })
    const w = popupModel({ app: true, sessions: [{ key: 'a', running: true }, { key: 'b', running: true }, { key: 'c' }, { key: 'd' }, { key: 'e' }] })
    expect(w).toMatchObject({ kind: 'working', pill: { state: 'working', text: '2 arbeiten' } })
    expect(w.recent.map((s: { key: string }) => s.key)).toEqual(['c', 'd'])
    expect(popupModel({ app: true, sessions: [{ key: 'a', running: true }] }).pill.text).toBe('1 arbeitet')
    // kaputte Daten aus der App: kein Absturz
    expect(popupModel({ app: true, sessions: [null, 5, { key: 'x', running: true }, { key: 'x', running: true }, { running: true }] }).running).toHaveLength(1)
    expect(popupModel(undefined).kind).toBe('connecting')
  })

  it('Fehler „null“ als Text: compact() lässt null/undefined/false weg, replaceChildren bekommt nur echte Knoten', () => {
    const a = { n: 1 }
    expect(compact(null, a, undefined, false, '', a)).toEqual([a, a])
    // Ursache war replaceChildren(…, bedingung ? liste : null, …) – das Popup reicht nur noch compact(…) weiter
    const src = readFileSync(ext('popup.js'), 'utf8')
    const calls = [...src.matchAll(/replaceChildren\(([^\n]*)/g)].map((m) => m[1])
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) expect(c.startsWith('...compact(')).toBe(true)
  })

  it('Zeilentext nie „null“ oder „undefined“', () => {
    const texts = [
      rowSubtitle({ running: true, step: null, title: null, url: null }),
      rowSubtitle({ running: true, step: '', title: 'Kasse', url: null }),
      rowSubtitle({ running: true, step: undefined, title: undefined, url: 'http://localhost:5173/x/' }),
      rowSubtitle({ running: false, projectName: null }),
      rowSubtitle({ running: false, projectName: 'shop' })
    ]
    expect(texts).toEqual(['Arbeitet …', 'Auf „Kasse“', 'localhost:5173/x', 'Pausiert', 'Pausiert · shop'])
    for (const t of texts) expect(t).not.toMatch(/null|undefined/)
    expect(initials('Claude Code')).toBe('CC')
    expect(initials(null)).toBe('·')
  })

  it('Logo für jede Harness, Schlüssel wie die App sie schickt', () => {
    for (const label of Object.values(HARNESS_LABELS)) {
      expect(HARNESS_ICONS[label], label).toBeTruthy()
      expect(HARNESS_ICONS[label].inner).toMatch(/^<path/)
      expect(HARNESS_ICONS[label].inner).not.toMatch(/<script|on\w+=/i)
      // gleich wie in der App (sonst: node scripts/make-extension-harness-icons.cjs)
      expect(HARNESS_ICONS[label].inner).toBe(BRAND_ICONS[HARNESS_ICONS[label].id].inner)
    }
  })

  it('Symbole: Kachel 16/32/48/128, Symbolleiste hell und dunkel in 16/32/48', () => {
    const m = JSON.parse(readFileSync(ext('manifest.json'), 'utf8'))
    for (const s of ['16', '32', '48', '128']) expect(existsSync(ext(m.icons[s]))).toBe(true)
    for (const s of ['16', '32', '48']) expect(m.action.default_icon[s]).toBe(`icons/toolbar-light-${s}.png`)
    for (const v of ['light', 'dark'])
      for (const s of [16, 32, 48, 128]) {
        const png = readFileSync(ext(`icons/toolbar-${v}-${s}.png`))
        // PNG-Kopf: Breite und Höhe
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([s, s])
      }
  })
})
