// Seitenleiste: eingeklappter Zustand bleibt über Neustarts, Überlagerung bleibt bei Menü, Fokus und Ziehen.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { peekBusy, readSidebarCollapsed, SIDEBAR_COLLAPSED_KEY, writeSidebarCollapsed } from '../src/renderer/src/lib/sidebarState'

function memoryStore() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
}

describe('Seitenleiste', () => {
  it('merkt sich eingeklappt und offen', () => {
    const s = memoryStore()
    expect(readSidebarCollapsed(s)).toBe(false)
    writeSidebarCollapsed(s, true)
    expect(s.m.get(SIDEBAR_COLLAPSED_KEY)).toBe('1')
    expect(readSidebarCollapsed(s)).toBe(true)
    writeSidebarCollapsed(s, false)
    expect(readSidebarCollapsed(s)).toBe(false)
  })

  it('lässt die Überlagerung offen, solange Menü, Fokus oder Ziehen sie halten', () => {
    const none = { popoverOpen: false, focusInside: false, pointerHeld: false }
    expect(peekBusy(none)).toBe(false)
    expect(peekBusy({ ...none, popoverOpen: true })).toBe(true)
    expect(peekBusy({ ...none, focusInside: true })).toBe(true)
    expect(peekBusy({ ...none, pointerHeld: true })).toBe(true)
  })

  it('Titelleiste und aufgleitende Seitenleiste stehen im DOM nach den Ansichten (Ziehbereiche: spätere gewinnen)', () => {
    // Sonst verschluckt der Ziehbereich (app-region: drag) einer Kopfzeile Hover und Klick am Umschalter – nur mit echter Maus sichtbar
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    const shell = app.slice(app.indexOf('function Shell'))
    const lastView = shell.lastIndexOf("s.view === 'settings'")
    expect(lastView).toBeGreaterThan(0)
    for (const el of ['<TitleBar', '<PeekEdge', '<Sidebar overlay']) expect(shell.indexOf(el)).toBeGreaterThan(lastView)
    // Ortstitel unter der Überlagerung, Umschalter und Pfeile darüber
    expect(shell.indexOf('<PlaceBar')).toBeGreaterThan(lastView)
    expect(shell.indexOf('<PlaceBar')).toBeLessThan(shell.indexOf('<Sidebar overlay'))
    expect(shell.indexOf('<Sidebar overlay')).toBeLessThan(shell.indexOf('<TitleBar'))
  })
})
