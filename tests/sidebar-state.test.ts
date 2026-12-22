// Sidebar: collapsed state persists across restarts, overlay stays open during menu, focus and dragging.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { peekBusy, readSidebarCollapsed, SIDEBAR_COLLAPSED_KEY, writeSidebarCollapsed } from '../src/renderer/src/lib/sidebarState'

function memoryStore() {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }
}

describe('sidebar', () => {
  it('remembers collapsed and open', () => {
    const s = memoryStore()
    expect(readSidebarCollapsed(s)).toBe(false)
    writeSidebarCollapsed(s, true)
    expect(s.m.get(SIDEBAR_COLLAPSED_KEY)).toBe('1')
    expect(readSidebarCollapsed(s)).toBe(true)
    writeSidebarCollapsed(s, false)
    expect(readSidebarCollapsed(s)).toBe(false)
  })

  it('keeps the overlay open as long as menu, focus or dragging hold it', () => {
    const none = { popoverOpen: false, focusInside: false, pointerHeld: false }
    expect(peekBusy(none)).toBe(false)
    expect(peekBusy({ ...none, popoverOpen: true })).toBe(true)
    expect(peekBusy({ ...none, focusInside: true })).toBe(true)
    expect(peekBusy({ ...none, pointerHeld: true })).toBe(true)
  })

  it('title bar and sliding sidebar come after the views in the DOM (drag regions: later ones win)', () => {
    // Otherwise the drag region (app-region: drag) of a header swallows hover and click on the toggle – only visible with a real mouse
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    const shell = app.slice(app.indexOf('function Shell'))
    const lastView = shell.lastIndexOf("s.view === 'schedule'")
    expect(lastView).toBeGreaterThan(0)
    for (const el of ['<TitleBar', '<PeekEdge', '<Sidebar overlay']) expect(shell.indexOf(el)).toBeGreaterThan(lastView)
    // Location title under the overlay, toggle and arrows above it
    expect(shell.indexOf('<PlaceBar')).toBeGreaterThan(lastView)
    expect(shell.indexOf('<PlaceBar')).toBeLessThan(shell.indexOf('<Sidebar overlay'))
    expect(shell.indexOf('<Sidebar overlay')).toBeLessThan(shell.indexOf('<TitleBar'))
  })
})
