// Overlay for watching (cursor, status bar): step texts, setting and structure of the scripts.
import { describe, expect, it } from 'vitest'
import { normalizeOverlaySetting } from '@shared/browser-engine'
import {
  buildOverlayScript,
  CURSOR_MOVE_MAX_MS,
  CURSOR_MOVE_MIN_MS,
  cursorMoveMs,
  OVERLAY_MARKER,
  OVERLAY_TAG,
  overlayStepText,
  overlayTitle,
  type OverlayCommand
} from '../src/main/browser/overlay'

describe('Step texts', () => {
  it('describes every step briefly', () => {
    expect(overlayStepText({ action: 'open' })).toBe('Öffnet die Seite')
    expect(overlayStepText({ action: 'snapshot' })).toBe('Liest die Seite')
    expect(overlayStepText({ action: 'click', label: '„Anmelden“' })).toBe('Klickt auf „Anmelden“')
    expect(overlayStepText({ action: 'type', label: '„Suche“' })).toBe('Tippt in „Suche“')
    expect(overlayStepText({ action: 'select', label: '„Land“' })).toBe('Wählt in „Land“ aus')
    expect(overlayStepText({ action: 'screenshot' })).toBe('Macht ein Bildschirmfoto')
    expect(overlayStepText({ action: 'back' })).toBe('Geht zurück')
  })
  it('truncates long labels', () => {
    const t = overlayStepText({ action: 'click', label: 'x'.repeat(200) })
    expect(t.length).toBeLessThanOrEqual('Klickt auf '.length + 70)
    expect(t.endsWith('…')).toBe(true)
  })
  it('names the thread in the header', () => {
    expect(overlayTitle('Recherche')).toBe('Alraune steuert diesen Tab – Recherche')
    expect(overlayTitle(null)).toBe('Alraune steuert diesen Tab')
  })
})

describe('Setting', () => {
  it('is on by default, only an explicit false switches it off', () => {
    expect(normalizeOverlaySetting(undefined)).toBe(true)
    expect(normalizeOverlaySetting(null)).toBe(true)
    expect(normalizeOverlaySetting(true)).toBe(true)
    expect(normalizeOverlaySetting(false)).toBe(false)
  })
})

describe('Scripts', () => {
  it('are recognizable, closed and click-through', () => {
    const s = buildOverlayScript({ op: 'status', title: 'T', step: 'S' })
    expect(s).toContain(OVERLAY_MARKER)
    expect(s).toContain(OVERLAY_TAG)
    expect(s).toContain("mode: 'closed'")
    expect(s).toContain('pointer-events: none')
    expect(s).toContain('2147483647')
  })
  it('sets texts safely (as data, not as HTML)', () => {
    const s = buildOverlayScript({ op: 'status', title: '<img src=x onerror=alert(1)>', step: '"); alert(1); ("' })
    expect(s).toContain('textContent = cmd.title')
    // the command is in the script as JSON, the script stays valid JavaScript
    expect(() => new Function(s)).not.toThrow()
  })
  it('jumps without animation, with reduced motion and in a background tab immediately', () => {
    const s = buildOverlayScript({ op: 'point', title: 'T', step: 'S', ref: 'e1', animate: false })
    expect(s).toContain('if (!cmd.animate || reduced() || dist < 2 || document.hidden)')
    expect(s).toContain('prefers-reduced-motion: reduce')
  })
  it('is valid JavaScript for every command', () => {
    const cmds: OverlayCommand[] = [
      { op: 'status', title: 'T', step: 'S' },
      { op: 'point', title: 'T', step: 'S', ref: 'e1', animate: true, mode: 'type' },
      { op: 'point', title: 'T', step: 'S', ref: 'e1', animate: true },
      { op: 'pulse' },
      { op: 'hide' },
      { op: 'show' },
      { op: 'remove' }
    ]
    for (const c of cmds) expect(() => new Function(buildOverlayScript(c))).not.toThrow()
  })
  it('draws its own arrow, the name tag with K1 and the typing state', () => {
    const s = buildOverlayScript({ op: 'point', title: 'T', step: 'S', ref: 'e1', animate: true, mode: 'type' })
    expect(s).toContain('class=\\"arrow-svg\\"')
    expect(s).toContain('class=\\"pill\\"')
    expect(s).toContain('alr-k1-pill')
    expect(s).toContain('"tippt"')
    expect(s).toContain('"mode":"type"')
    expect(s).toContain('backdrop-filter')
  })
  it('draws only cursor, tag and status bar – no frame around the element', () => {
    const s = buildOverlayScript({ op: 'point', title: 'T', step: 'S', ref: 'e1', animate: true, mode: 'type' })
    expect(s).not.toContain('class=\\"frame')
    expect(s).not.toContain('.frame {')
    expect(s).not.toContain('glow')
  })
})

describe('Cursor movement', () => {
  it('takes 250–600 ms depending on the distance', () => {
    expect(cursorMoveMs(0)).toBe(CURSOR_MOVE_MIN_MS)
    expect(cursorMoveMs(200)).toBeGreaterThan(CURSOR_MOVE_MIN_MS)
    expect(cursorMoveMs(200)).toBeLessThan(CURSOR_MOVE_MAX_MS)
    expect(cursorMoveMs(5_000)).toBe(CURSOR_MOVE_MAX_MS)
    expect(cursorMoveMs(400)).toBeGreaterThan(cursorMoveMs(100))
  })
  it('uses the same bounds in the page script', () => {
    const s = buildOverlayScript({ op: 'point', title: 'T', step: 'S', ref: 'e1', animate: true })
    expect(s).toContain(`Math.min(${CURSOR_MOVE_MAX_MS}, Math.max(${CURSOR_MOVE_MIN_MS},`)
  })
})
