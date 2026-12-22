// Tab trap of the dialogs: Tab and Shift+Tab stay in the dialog, even if the focus is still on the dialog itself.
import { describe, expect, it } from 'vitest'
import { escapeCloses, trapTarget } from '../src/renderer/src/lib/focusTrap'

describe('trapTarget', () => {
  it('focus on the dialog itself (content came later): Tab goes to the first, Shift+Tab to the last element', () => {
    expect(trapTarget(4, -1, false)).toBe(0)
    expect(trapTarget(4, -1, true)).toBe(3)
  })
  it('at the end back to the front, at the start back to the end', () => {
    expect(trapTarget(4, 3, false)).toBe(0)
    expect(trapTarget(4, 0, true)).toBe(3)
  })
  it('in between the browser does it', () => {
    expect(trapTarget(4, 1, false)).toBeNull()
    expect(trapTarget(4, 2, true)).toBeNull()
  })
  it('nothing reachable: Tab stays put instead of jumping behind the dialog', () => {
    expect(trapTarget(0, -1, false)).toBe('none')
  })
})

describe('escapeCloses', () => {
  const base = { isTopmost: true, confirmOpen: false, selfIsConfirm: false, foreignPopover: false }
  it('only the topmost dialog closes (devices over the settings)', () => {
    expect(escapeCloses(base)).toBe(true)
    expect(escapeCloses({ ...base, isTopmost: false })).toBe(false)
  })
  it('open confirmation over the settings: it closes itself, the settings below do not', () => {
    expect(escapeCloses({ ...base, confirmOpen: true, selfIsConfirm: true })).toBe(true)
    expect(escapeCloses({ ...base, isTopmost: false, confirmOpen: true })).toBe(false)
    expect(escapeCloses({ ...base, confirmOpen: true })).toBe(false)
  })
  it('a foreign select list closes first', () => {
    expect(escapeCloses({ ...base, foreignPopover: true })).toBe(false)
  })
})
