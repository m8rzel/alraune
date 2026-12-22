// Typing help for the 24 recovery words (English BIP39 list): clean up text, find unknown words and
// suggest similar words. Purely local; the actual check (checksum) is done by the main process.
import { wordlist } from '@scure/bip39/wordlists/english.js'

const known = new Set(wordlist)

/** Split input into words; numbering like "1." or "12)" when pasting from the kit is dropped */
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

/** Typing distance (insert, delete, replace, transposition); aborts as soon as it exceeds `max` */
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

/** Up to `max` suggestions: first words with this beginning (in BIP39 the first four letters are unique), then similar ones */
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
  /** Position 0–23 */
  index: number
  word: string
  suggestions: string[]
}

/** State of the input: cleaned-up words and all those not in the list */
export function checkWordInput(text: string): { words: string[]; issues: WordIssue[] } {
  const words = splitWords(text)
  const issues = words.flatMap((word, index) => (known.has(word) ? [] : [{ index, word, suggestions: suggestWords(word) }]))
  return { words, issues }
}
