// Texts for the small display: short, only characters its fonts have, no file paths and nothing that looks like a key.
// `exact` says whether the text still is what the app shows. If not, nothing may be approved by it (cards.ts).

/** Characters in the fonts of the device (buddy/tools/make_fonts.py). */
const DRAWABLE = /[\u0020-\u007e\u00a1-\u00ff\u2013\u2014\u2018\u2019\u201a\u201c\u201d\u201e\u2022\u2026\u20ac\u2212]/

/** Absolute paths, home folder, Windows drives, file: URLs, also with spaces in folder names. Web addresses stay. */
const PATH = /(?:file:\/\/|(?<![\p{L}\d_/:.])~?\/(?=[\p{L}\d_.@-])|(?<![\p{L}\d_])[A-Za-z]:[\\/]|(?<![\p{L}\d_/])\.{1,2}\/)[^\s"'“”„,;)\]]*(?:(?: [^\s"'“”„,;)\]/\\:]+){1,3}[\\/][^\s"'“”„,;)\]]*)*/gu
/** Relative paths: with a file ending, or at least three parts (not a date). "Ja/Nein" stays. */
const RELATIVE_PATH = /(?<![\p{L}\d_/:.@-])(?!\d+(?:\/\d+)+(?![\p{L}\d_/]))[\p{L}\d_.@-]+(?:(?:\/[\p{L}\d_.@-]+)*\/[\p{L}\d_@-][\p{L}\d_.@-]*\.[A-Za-z0-9]{1,8}(?![\p{L}\d_/])|(?:\/[\p{L}\d_.@-]+){2,}\/?)/gu
/** "password=…", "Bearer …", "https://name:password@…": whatever follows, also if it does not look random. */
const LABELED_SECRET = /(?:pass(?:word|wort|phrase)?|pwd|kennwort|secret|token|schlüssel|key|credentials?|authorization)["']?\s*[:=]\s*\S+|\b(?:bearer|basic) [\w.+/=~-]{6,}|(?<=:\/\/)[^\s/@]+:[^\s/@]+@/giu
/** Known token forms, and long runs of letters and digits mixed. */
const SECRET = /\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abpr]|AKIA|AIza|ya29|whsec)[-_A-Za-z0-9.]{8,}|\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{28,}\b/g

/** Backslashes between names (Windows, network shares). */
const BACKSLASH_PATH = /[\p{L}\d_.@-]*(?:\\{1,2}[\p{L}\d_.@-]+)+/gu
/** Far more than any display text: agents can write endless questions, and the patterns above get slow on those. */
const MAX_SOURCE = 2000

export interface DeviceText {
  text: string
  exact: boolean
}

export function deviceText(raw: string, max: number): DeviceText {
  let exact = true
  let source = raw.slice(0, 2 * MAX_SOURCE).normalize('NFC').replace(/[\s\u00a0]+/g, ' ').trim()
  if (raw.length > 2 * MAX_SOURCE || source.length > MAX_SOURCE) {
    exact = false
    source = source.slice(0, MAX_SOURCE)
  }
  let s = source.replace(LABELED_SECRET, () => ((exact = false), '•••')).replace(SECRET, () => ((exact = false), '•••')).replace(PATH, () => ((exact = false), '[…]')).replace(RELATIVE_PATH, () => ((exact = false), '[…]')).replace(BACKSLASH_PATH, () => ((exact = false), '[…]'))
  let out = ''
  for (const ch of s) {
    if (DRAWABLE.test(ch)) out += ch
    // Pictographs only decorate; any other missing character could change the meaning (or hide something)
    else if (!/^[\p{Extended_Pictographic}\ufe0f]$/u.test(ch)) {
      exact = false
      out += '?'
    }
  }
  s = out.replace(/ {2,}/g, ' ').trim()
  if (s.length > max) {
    exact = false
    s = s.slice(0, max - 1).trimEnd() + '…'
  }
  return { text: s, exact }
}

export const shortText = (raw: string, max: number): string => deviceText(raw, max).text
