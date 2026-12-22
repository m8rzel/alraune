// Popup of the Chrome extension: states, texts without "null", icons. Screenshots: scripts/shoot-extension-popup.cjs.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain JS of the extension
import { compact, initials, popupModel, rowSubtitle } from '../extensions/chrome/lib.js'
// @ts-expect-error plain JS of the extension
import { HARNESS_ICONS } from '../extensions/chrome/harness-icons.js'
import { HARNESS_LABELS } from '../src/shared/types'
import { BRAND_ICONS } from '../src/renderer/src/lib/brand-icons'
import { extensionMessages, stubChromeI18n } from './extension-i18n'

// texts as in a German Chrome (_locales/de)
stubChromeI18n('de')

const ROOT = join(__dirname, '..')
const ext = (p: string) => join(ROOT, 'extensions/chrome', p)

describe('Extension texts (chrome.i18n)', () => {
  it('English is the default, German has the same keys and placeholders', () => {
    const manifest = JSON.parse(readFileSync(ext('manifest.json'), 'utf8'))
    expect(manifest.default_locale).toBe('en')
    expect(manifest.description).toBe('__MSG_extDescription__')
    const en = extensionMessages('en')
    const de = extensionMessages('de')
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort())
    for (const k of Object.keys(en)) expect(Object.keys(de[k].placeholders ?? {}), k).toEqual(Object.keys(en[k].placeholders ?? {}))
  })

  it('all keys used in the code exist', () => {
    const en = extensionMessages('en')
    for (const f of ['lib.js', 'popup.js', 'sidepanel.js', 'background.js', 'client.js', 'popup.html', 'sidepanel.html']) {
      const src = readFileSync(ext(f), 'utf8')
      const keys = [...src.matchAll(/(?:msg|getMessage)\('([A-Za-z0-9_]+)'/g), ...src.matchAll(/data-i18n="([A-Za-z0-9_]+)"/g)].map((m) => m[1])
      for (const k of keys) expect(en[k], `${f}: ${k}`).toBeDefined()
    }
  })
})

describe('Popup', () => {
  it('states: connecting, set up, closed, idle, working', () => {
    expect(popupModel({ app: null, reason: 'connecting', sessions: [] })).toMatchObject({ kind: 'connecting', pill: { state: 'connecting' } })
    expect(popupModel({ app: false, reason: 'host-missing', sessions: [] })).toMatchObject({ kind: 'setup', pill: { state: 'setup', text: 'Nicht eingerichtet' } })
    expect(popupModel({ app: false, reason: 'not-running', sessions: [] })).toMatchObject({ kind: 'off', pill: { state: 'off', text: 'Alraune ist zu' } })
    expect(popupModel({ app: true, sessions: [{ key: 'a', running: false }] })).toMatchObject({ kind: 'idle', pill: { text: 'Verbunden' }, running: [], recent: [{ key: 'a' }] })
    const w = popupModel({ app: true, sessions: [{ key: 'a', running: true }, { key: 'b', running: true }, { key: 'c' }, { key: 'd' }, { key: 'e' }] })
    expect(w).toMatchObject({ kind: 'working', pill: { state: 'working', text: '2 arbeiten' } })
    expect(w.recent.map((s: { key: string }) => s.key)).toEqual(['c', 'd'])
    expect(popupModel({ app: true, sessions: [{ key: 'a', running: true }] }).pill.text).toBe('1 arbeitet')
    // broken data from the app: no crash
    expect(popupModel({ app: true, sessions: [null, 5, { key: 'x', running: true }, { key: 'x', running: true }, { running: true }] }).running).toHaveLength(1)
    expect(popupModel(undefined).kind).toBe('connecting')
  })

  it('error "null" as text: compact() drops null/undefined/false, replaceChildren gets only real nodes', () => {
    const a = { n: 1 }
    expect(compact(null, a, undefined, false, '', a)).toEqual([a, a])
    // the cause was replaceChildren(…, condition ? list : null, …) – the popup now only passes compact(…) on
    const src = readFileSync(ext('popup.js'), 'utf8')
    const calls = [...src.matchAll(/replaceChildren\(([^\n]*)/g)].map((m) => m[1])
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) expect(c.startsWith('...compact(')).toBe(true)
  })

  it('line text never "null" or "undefined"', () => {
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

  it('logo for every harness, keys as the app sends them', () => {
    for (const label of Object.values(HARNESS_LABELS)) {
      expect(HARNESS_ICONS[label], label).toBeTruthy()
      expect(HARNESS_ICONS[label].inner).toMatch(/^<path/)
      expect(HARNESS_ICONS[label].inner).not.toMatch(/<script|on\w+=/i)
      // same as in the app (otherwise: node scripts/make-extension-harness-icons.cjs)
      expect(HARNESS_ICONS[label].inner).toBe(BRAND_ICONS[HARNESS_ICONS[label].id].inner)
    }
  })

  it('icons: tile 16/32/48/128, toolbar light and dark in 16/32/48', () => {
    const m = JSON.parse(readFileSync(ext('manifest.json'), 'utf8'))
    for (const s of ['16', '32', '48', '128']) expect(existsSync(ext(m.icons[s]))).toBe(true)
    for (const s of ['16', '32', '48']) expect(m.action.default_icon[s]).toBe(`icons/toolbar-light-${s}.png`)
    for (const v of ['light', 'dark'])
      for (const s of [16, 32, 48, 128]) {
        const png = readFileSync(ext(`icons/toolbar-${v}-${s}.png`))
        // PNG header: width and height
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([s, s])
      }
  })
})
