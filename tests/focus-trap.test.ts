// Tab-Falle der Dialoge: Tab und Umschalt+Tab bleiben im Dialog, auch wenn der Fokus noch auf dem Dialog selbst liegt.
import { describe, expect, it } from 'vitest'
import { escapeCloses, trapTarget } from '../src/renderer/src/lib/focusTrap'

describe('trapTarget', () => {
  it('Fokus auf dem Dialog selbst (Inhalt kam später): Tab geht zum ersten, Umschalt+Tab zum letzten Element', () => {
    expect(trapTarget(4, -1, false)).toBe(0)
    expect(trapTarget(4, -1, true)).toBe(3)
  })
  it('am Ende wieder vorn, am Anfang wieder hinten', () => {
    expect(trapTarget(4, 3, false)).toBe(0)
    expect(trapTarget(4, 0, true)).toBe(3)
  })
  it('dazwischen macht es der Browser', () => {
    expect(trapTarget(4, 1, false)).toBeNull()
    expect(trapTarget(4, 2, true)).toBeNull()
  })
  it('nichts Erreichbares: Tab bleibt stehen statt hinter den Dialog zu springen', () => {
    expect(trapTarget(0, -1, false)).toBe('none')
  })
})

describe('escapeCloses', () => {
  const base = { isTopmost: true, confirmOpen: false, selfIsConfirm: false, foreignPopover: false }
  it('nur der oberste Dialog schließt (Geräte über den Einstellungen)', () => {
    expect(escapeCloses(base)).toBe(true)
    expect(escapeCloses({ ...base, isTopmost: false })).toBe(false)
  })
  it('offene Bestätigung über den Einstellungen: sie selbst schließt, die Einstellungen darunter nicht', () => {
    expect(escapeCloses({ ...base, confirmOpen: true, selfIsConfirm: true })).toBe(true)
    expect(escapeCloses({ ...base, isTopmost: false, confirmOpen: true })).toBe(false)
    expect(escapeCloses({ ...base, confirmOpen: true })).toBe(false)
  })
  it('eine fremde Auswahlliste schließt zuerst', () => {
    expect(escapeCloses({ ...base, foreignPopover: true })).toBe(false)
  })
})
