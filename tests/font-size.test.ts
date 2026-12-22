import { describe, expect, it } from 'vitest'
import { clampFontSize, FONT_SIZES } from '../src/renderer/src/lib/prefs'

describe('font sizes', () => {
  it('stays within the range and in whole px', () => {
    expect(clampFontSize('read', 17.4)).toBe(17)
    expect(clampFontSize('read', 100)).toBe(FONT_SIZES.read.max)
    expect(clampFontSize('side', 1)).toBe(FONT_SIZES.side.min)
  })

  it('falls back to the default for broken stored values', () => {
    expect(clampFontSize('read', 'big')).toBe(15)
    expect(clampFontSize('side', null)).toBe(14)
    expect(clampFontSize('side', NaN)).toBe(14)
  })
})
