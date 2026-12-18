// Tipphilfe für die 24 Wiederherstellungs-Wörter (englische BIP39-Liste): Text säubern, unbekannte Wörter finden und
// ähnliche Wörter vorschlagen. Rein lokal; die eigentliche Prüfung (Prüfsumme) macht der Hauptprozess.
import { wordlist } from '@scure/bip39/wordlists/english.js'

const known = new Set(wordlist)

/** Eingabe in Wörter zerlegen; Nummerierungen wie „1.“ oder „12)“ beim Einfügen aus dem Kit fallen weg */
export function splitWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s,;]+/)
    .map((w) => w.replace(/^\d+[.):]?$/, ''))
    .filter(Boolean)
}

export function isKnownWord(w: string): boolean {
  return known.has(w)
}

/** Tippabstand (Einfügen, Löschen, Ersetzen, Buchstabendreher); bricht ab, sobald er über `max` liegt */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)])
  for (let j = 0; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    let best = Infinity
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      best = Math.min(best, d[i][j])
    }
    if (best > max) return max + 1
  }
  return d[a.length][b.length]
}

/** Bis zu `max` Vorschläge: erst Wörter mit diesem Anfang (in BIP39 sind die ersten vier Buchstaben eindeutig), dann ähnliche */
export function suggestWords(input: string, max = 4): string[] {
  const w = input.toLowerCase().trim()
  if (!w || known.has(w)) return []
  const out: string[] = []
  const add = (x: string) => {
    if (out.length < max && !out.includes(x)) out.push(x)
  }
  for (const x of wordlist) if (x.startsWith(w)) add(x)
  if (w.length >= 4) for (const x of wordlist) if (x.startsWith(w.slice(0, 4))) add(x)
  const limit = w.length <= 4 ? 1 : 2
  const near = wordlist
    .map((x) => ({ x, d: distance(w, x, limit) }))
    .filter((c) => c.d <= limit)
    .sort((a, b) => a.d - b.d)
  for (const c of near) add(c.x)
  return out
}

export interface WordIssue {
  /** Stelle 0–23 */
  index: number
  word: string
  suggestions: string[]
}

/** Stand der Eingabe: gesäuberte Wörter und alle, die nicht in der Liste stehen */
export function checkWordInput(text: string): { words: string[]; issues: WordIssue[] } {
  const words = splitWords(text)
  const issues = words.flatMap((word, index) => (known.has(word) ? [] : [{ index, word, suggestions: suggestWords(word) }]))
  return { words, issues }
}
