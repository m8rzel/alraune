// Overlay zum Zuschauen (Cursor, Statusleiste): Schritt-Texte, Einstellung und Aufbau der Skripte.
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

describe('Schritt-Texte', () => {
  it('beschreibt jeden Schritt kurz', () => {
    expect(overlayStepText({ action: 'open' })).toBe('Öffnet die Seite')
    expect(overlayStepText({ action: 'snapshot' })).toBe('Liest die Seite')
    expect(overlayStepText({ action: 'click', label: '„Anmelden“' })).toBe('Klickt auf „Anmelden“')
    expect(overlayStepText({ action: 'type', label: '„Suche“' })).toBe('Tippt in „Suche“')
    expect(overlayStepText({ action: 'select', label: '„Land“' })).toBe('Wählt in „Land“ aus')
    expect(overlayStepText({ action: 'screenshot' })).toBe('Macht ein Bildschirmfoto')
    expect(overlayStepText({ action: 'back' })).toBe('Geht zurück')
  })
  it('kürzt lange Beschriftungen', () => {
    const t = overlayStepText({ action: 'click', label: 'x'.repeat(200) })
    expect(t.length).toBeLessThanOrEqual('Klickt auf '.length + 70)
    expect(t.endsWith('…')).toBe(true)
  })
  it('nennt den Thread in der Kopfzeile', () => {
    expect(overlayTitle('Recherche')).toBe('Alraune steuert diesen Tab – Recherche')
    expect(overlayTitle(null)).toBe('Alraune steuert diesen Tab')
  })
})

describe('Einstellung', () => {
  it('ist standardmäßig an, nur ausdrückliches false schaltet ab', () => {
    expect(normalizeOverlaySetting(undefined)).toBe(true)
    expect(normalizeOverlaySetting(null)).toBe(true)
    expect(normalizeOverlaySetting(true)).toBe(true)
    expect(normalizeOverlaySetting(false)).toBe(false)
  })
})

describe('Skripte', () => {
  it('sind erkennbar, geschlossen und klickdurchlässig', () => {
    const s = buildOverlayScript({ op: 'status', title: 'T', step: 'S' })
    expect(s).toContain(OVERLAY_MARKER)
    expect(s).toContain(OVERLAY_TAG)
    expect(s).toContain("mode: 'closed'")
    expect(s).toContain('pointer-events: none')
    expect(s).toContain('2147483647')
  })
  it('setzt Texte sicher (als Daten, nicht als HTML)', () => {
    const s = buildOverlayScript({ op: 'status', title: '<img src=x onerror=alert(1)>', step: '"); alert(1); ("' })
    expect(s).toContain('textContent = cmd.title')
    // der Befehl steht als JSON im Skript, das Skript bleibt gültiges JavaScript
    expect(() => new Function(s)).not.toThrow()
  })
  it('springt ohne Animation, bei reduzierter Bewegung und im Hintergrund-Tab sofort', () => {
    const s = buildOverlayScript({ op: 'point', title: 'T', step: 'S', ref: 'e1', animate: false })
    expect(s).toContain('if (!cmd.animate || reduced() || dist < 2 || document.hidden)')
    expect(s).toContain('prefers-reduced-motion: reduce')
  })
  it('ist für jeden Befehl gültiges JavaScript', () => {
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
  it('zeichnet einen eigenen Pfeil, das Namens-Schild mit K1 und den Tipp-Zustand', () => {
    const s = buildOverlayScript({ op: 'point', title: 'T', step: 'S', ref: 'e1', animate: true, mode: 'type' })
    expect(s).toContain('class=\\"arrow-svg\\"')
    expect(s).toContain('class=\\"pill\\"')
    expect(s).toContain('alr-k1-pill')
    expect(s).toContain('"tippt"')
    expect(s).toContain('"mode":"type"')
    expect(s).toContain('backdrop-filter')
  })
  it('zeichnet nur Cursor, Schild und Statusleiste – keinen Rahmen um das Element', () => {
    const s = buildOverlayScript({ op: 'point', title: 'T', step: 'S', ref: 'e1', animate: true, mode: 'type' })
    expect(s).not.toContain('class=\\"frame')
    expect(s).not.toContain('.frame {')
    expect(s).not.toContain('glow')
  })
})

describe('Cursor-Bewegung', () => {
  it('dauert je nach Strecke 250–600 ms', () => {
    expect(cursorMoveMs(0)).toBe(CURSOR_MOVE_MIN_MS)
    expect(cursorMoveMs(200)).toBeGreaterThan(CURSOR_MOVE_MIN_MS)
    expect(cursorMoveMs(200)).toBeLessThan(CURSOR_MOVE_MAX_MS)
    expect(cursorMoveMs(5_000)).toBe(CURSOR_MOVE_MAX_MS)
    expect(cursorMoveMs(400)).toBeGreaterThan(cursorMoveMs(100))
  })
  it('nutzt im Seiten-Skript dieselben Grenzen', () => {
    const s = buildOverlayScript({ op: 'point', title: 'T', step: 'S', ref: 'e1', animate: true })
    expect(s).toContain(`Math.min(${CURSOR_MOVE_MAX_MS}, Math.max(${CURSOR_MOVE_MIN_MS},`)
  })
})
