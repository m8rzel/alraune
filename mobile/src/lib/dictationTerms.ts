// Technical terms for dictation. People speak German with English terms ("Backend-Versionierung", "auf main mergen");
// a speech model that expects one language turns those into similar-sounding German words. Two remedies:
// 1. the recognizer gets a list of terms it should expect (dictationTerms),
// 2. typical mishearings that are not words of their own, or make no sense in their context, are replaced (correctTerms).
// Copy for the iPhone app: mobile/src/lib/dictationTerms.ts (tests/dictation-terms.test.ts keeps both the same).

import { PRODUCT_NAME } from './brand'

const BASE_TERMS = [
  PRODUCT_NAME, 'Claude Code', 'Claude', 'Codex', 'Backend', 'Backend-Versionierung', 'Versionierung', 'Frontend', 'Pull Request', 'Branch', 'Commit',
  'committe', 'Merge', 'mergen', 'reviewen', 'Review', 'Build', 'Pipeline', 'Release', 'Deployment', 'deployen', 'Docker', 'GitHub',
  'GitHub Actions', 'Repository', 'Workflow', 'API', 'Endpoint', 'Token', 'Timeout', 'Cache', 'Update', 'Sidebar', 'Button', 'Hover',
  'Dark Mode', 'Settings', 'Layout', 'responsive', 'Screenshot', 'Thread', 'Prompt', 'Refactoring', 'Feature Flag', 'Onboarding',
  'TypeScript', 'JavaScript', 'React', 'Node', 'Electron', 'JSON', 'Plugin', 'Skill', 'MCP', 'Connector', 'Artifact'
]

const MAX_TERMS = 200
const MAX_LENGTH = 60

/** Own words from the settings: separated by commas or line breaks. */
export function parseOwnTerms(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** Terms for the recognizer: own words first, then names (projects), then the fixed list. Without duplicates. */
export function dictationTerms(own: string[] = [], names: string[] = []): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of [...own, ...names, ...BASE_TERMS]) {
    // Only letters, digits and simple joiners: "/" separates terms in the recognizer, emoji have no sound
    const term = raw.replace(/[^\p{L}\p{N}\s.+#&'-]/gu, ' ').replace(/\s+/g, ' ').trim()
    const key = term.toLowerCase()
    if (term.length < 3 || term.length > MAX_LENGTH || !/\p{L}/u.test(term) || seen.has(key)) continue
    seen.add(key)
    out.push(term)
    if (out.length >= MAX_TERMS) break
  }
  return out
}

// Word boundaries by hand: \b does not know umlauts
const rule = (pattern: string, to: string, flags = 'giu'): [RegExp, string] => [new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})(?![\\p{L}\\p{N}])`, flags), to]

const RULES: [RegExp, string][] = [
  rule('(?:back|bag|buck|bäck)[- ]?(?:end|en|and)[- ]?version(?:ierung| situierung)', 'Backend-Versionierung'),
  rule('(?:back|bäck|buck)[- ]end', 'Backend'),
  rule('buckend|bäckend', 'Backend'),
  rule('front[-. ]+end', 'Frontend'),
  rule('(?:sei[dt]e|siede)[- ]?bar|sidede?bar|side[- ]bar', 'Sidebar'),
  rule('pul+[- ]?quest|pool[- ]request', 'Pull Request'),
  rule('(?:claude|cloud|clod|klod) ?(?:code|kode)d?|claude co\\.?', 'Claude Code'),
  rule('al+rau?ne|al raune|alrone|allrone', PRODUCT_NAME),
  rule('git ?hub[- ]actions?|geht hoch actions?', 'GitHub Actions'),
  // Only in a context in which the German word makes no sense
  rule('frontent', 'Frontend'),
  rule('gemitte', 'committe'),
  rule('c-tings', 'Settings'),
  rule('auf mein (?:mergen|merken)', 'auf main mergen'),
  rule('(im|am|ins|das|dem) fronten', '$1 Frontend'),
  rule('(auf|in|nach) (?:den |die )?(main|master) (?:merken|märken)', '$1 $2 mergen'),
  rule('(der|den|dem|ein|einen|im) (?:kache|kacher|kasch|käsch|kesch)', '$1 Cache'),
  rule('(der|den|dem|ein|einen) bild(?= in der pipeline| ist (?:fehlgeschlagen|rot|grün|durch))', '$1 Build')
]

/** Replaces typical mishearings of technical terms. Leaves everything else exactly as it is. */
export function correctTerms(text: string): string {
  let out = text
  for (const [re, to] of RULES) out = out.replace(re, to)
  return out
}
