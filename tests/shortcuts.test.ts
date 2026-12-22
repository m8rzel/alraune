// Zentrale Kürzel-Tabelle: Zuordnung der Tasten, Terminal-Regel, Anzeige.
import { describe, expect, it } from 'vitest'
import { keyLabel, keysOf, matchShortcut, pinnedKey, SHORTCUTS, withKeys } from '../src/renderer/src/lib/shortcuts'

const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; code: string }> = {}) => ({
  key: k,
  code: mods.code ?? '',
  metaKey: !!mods.metaKey,
  ctrlKey: !!mods.ctrlKey,
  altKey: !!mods.altKey,
  shiftKey: !!mods.shiftKey
})

describe('Kürzel', () => {
  it('ordnet ⌘-Kombinationen zu', () => {
    expect(matchShortcut(key('k', { metaKey: true }))).toEqual({ id: 'search' })
    expect(matchShortcut(key('n', { metaKey: true }))).toEqual({ id: 'new' })
    expect(matchShortcut(key('N', { metaKey: true, shiftKey: true }))).toEqual({ id: 'newProject' })
    expect(matchShortcut(key(',', { metaKey: true }))).toEqual({ id: 'settings' })
    expect(matchShortcut(key('.', { metaKey: true }))).toEqual({ id: 'toggleRight' })
    // Deutsche Tastatur: „/“ = ⇧7, „\“ = ⌥⇧7
    expect(matchShortcut(key('/', { metaKey: true, shiftKey: true }))).toEqual({ id: 'help' })
    expect(matchShortcut(key('\\', { metaKey: true, altKey: true, shiftKey: true }))).toEqual({ id: 'toggleSidebar' })
    expect(matchShortcut(key('3', { metaKey: true, code: 'Digit3' }))).toEqual({ id: 'pinnedProject', index: 2 })
    expect(matchShortcut(key('Escape'))).toEqual({ id: 'escape' })
    // Zurück/Vor: deutsche Tastatur „[“ = ⌥5, „]“ = ⌥6; US ohne ⌥
    expect(matchShortcut(key('[', { metaKey: true, altKey: true, code: 'Digit5' }))).toEqual({ id: 'navBack' })
    expect(matchShortcut(key(']', { metaKey: true, altKey: true, code: 'Digit6' }))).toEqual({ id: 'navForward' })
    expect(matchShortcut(key('[', { metaKey: true, code: 'BracketLeft' }))).toEqual({ id: 'navBack' })
  })

  it('lässt Strg, ⌥ und Tasten ohne ⌘ in Ruhe', () => {
    expect(matchShortcut(key('k', { ctrlKey: true }))).toBeNull()
    expect(matchShortcut(key('n', { ctrlKey: true }))).toBeNull()
    expect(matchShortcut(key('k', { metaKey: true, altKey: true }))).toBeNull()
    expect(matchShortcut(key('k'))).toBeNull()
    expect(matchShortcut(key('-', { metaKey: true, code: 'Slash' }))).toBeNull()
    expect(matchShortcut(key('0', { metaKey: true, code: 'Digit0' }))).toBeNull()
  })

  it('Terminal behält Esc, ⌘K und ⌘N; Anzeige kommt aus derselben Tabelle', () => {
    const term = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s.inTerminal]))
    expect(term.escape).toBe(false)
    expect(term.search).toBe(false)
    expect(term.new).toBe(false)
    expect(term.toggleSidebar).toBe(true)
    expect(keysOf('search')).toBe('⌘K')
    expect(withKeys('Suchen', 'search')).toBe('Suchen (⌘K)')
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length)
  })
})

describe('Windows und Linux', () => {
  it('Strg übernimmt die Rolle von ⌘, die Windows-Taste löst nichts aus', () => {
    expect(matchShortcut(key('k', { ctrlKey: true }), false)).toEqual({ id: 'search' })
    expect(matchShortcut(key('N', { ctrlKey: true, shiftKey: true }), false)).toEqual({ id: 'newProject' })
    expect(matchShortcut(key('2', { ctrlKey: true, code: 'Digit2' }), false)).toEqual({ id: 'pinnedProject', index: 1 })
    expect(matchShortcut(key('k', { metaKey: true }), false)).toBeNull()
    expect(matchShortcut(key('Escape'), false)).toEqual({ id: 'escape' })
  })

  it('zeigt Strg statt ⌘', () => {
    expect(keyLabel('⌘K', false)).toBe('Strg+K')
    expect(keyLabel('⇧⌘N', false)).toBe('Strg+Umschalt+N')
    expect(keyLabel('⌘↩', false)).toBe('Strg+Enter')
    expect(keysOf('search', false)).toBe('Strg+K')
    expect(pinnedKey(0, false)).toBe('Strg+1')
    expect(keyLabel('⌘K', true)).toBe('⌘K')
  })
})

describe('real keyboard events on Windows/Linux', () => {
  it('reads fields that live on the prototype', () => {
    class Ev {
      get key() { return 'k' }
      get code() { return 'KeyK' }
      get ctrlKey() { return true }
      get metaKey() { return false }
      get altKey() { return false }
      get shiftKey() { return false }
    }
    expect(matchShortcut(new Ev(), false)).toEqual({ id: 'search' })
  })
})
