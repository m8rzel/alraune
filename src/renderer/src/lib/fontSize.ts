// Font sizes from Settings → General: text (messages, input, documents) and sidebar, each in px.
// Stored per device; applied as a scale on <html> that styles.css uses (.md, read-[…], side-[…]).
import { clampFontSize, FONT_SIZES, getPref, setPref, usePref, type FontSizeKind } from './prefs'

function apply(kind: FontSizeKind): void {
  const f = FONT_SIZES[kind]
  const px = clampFontSize(kind, getPref<unknown>(f.pref, f.default))
  document.documentElement.style.setProperty(f.cssVar, String(px / f.default))
}

/** Once at startup, before the first render. */
export function initFontSizes(): void {
  apply('read')
  apply('side')
}

export function setFontSize(kind: FontSizeKind, px: number): void {
  setPref(FONT_SIZES[kind].pref, clampFontSize(kind, px))
  apply(kind)
}

export function useFontSize(kind: FontSizeKind): [number, (px: number) => void] {
  const f = FONT_SIZES[kind]
  const [raw] = usePref<unknown>(f.pref, f.default)
  return [clampFontSize(kind, raw), (px) => setFontSize(kind, px)]
}
