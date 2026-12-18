// Aufgabenart aus dem Auftrag per Stichwort-Heuristik (deutsch + englisch).
// Rein funktional, ohne Abhängigkeiten. Der Koordinator kann die Aufgabenart auch selbst angeben.

export interface Classification {
  taskKind: string
  /** 0..1 – wie sicher die Zuordnung ist. */
  confidence: number
  /** Gefundene Stichwörter (für Begründungen und Tests). */
  matched: string[]
}

/** Stichwörter je Aufgabenart. Wortanfänge genügen (z. B. „recherch“ trifft „Recherchiere“). Gewicht 2 = starkes Signal. */
const KEYWORDS: Record<string, Array<[string, number]>> = {
  research: [
    ['recherch', 2], ['research', 2], ['herausfinden', 1], ['finde heraus', 2], ['vergleich', 1], ['compare', 1],
    ['quellen', 2], ['sources', 1], ['marktanalyse', 2], ['überblick', 1], ['overview', 1], ['investigate', 1],
    ['untersuche', 1], ['welche anbieter', 2], ['look up', 1], ['nachschlagen', 1], ['what is the best', 1], ['studie', 1]
  ],
  code: [
    ['implement', 2], ['bug', 2], ['fix', 1], ['behebe', 2], ['refactor', 2], ['feature', 1], ['funktion', 1],
    ['function', 1], ['code', 1], ['pull request', 2], ['pr ', 1], ['test', 1], ['typescript', 1], ['endpoint', 1],
    ['komponente', 1], ['component', 1], ['compile', 1], ['build', 1], ['migration', 1], ['api', 1], ['programmier', 2],
    ['baue', 1], ['build a', 1], ['add a', 1], ['ergänze', 1]
  ],
  review: [
    ['review', 2], ['prüfe', 1], ['überprüf', 2], ['durchsehen', 2], ['gegenlesen', 2], ['code review', 3],
    ['audit', 2], ['check the', 1], ['schau drüber', 2], ['schau mal drüber', 2], ['kritisch', 1]
  ],
  writing: [
    ['schreib', 1], ['write', 1], ['text', 1], ['blog', 2], ['artikel', 2], ['article', 2], ['e-mail', 1], ['email', 1],
    ['formulier', 2], ['übersetz', 2], ['translate', 2], ['zusammenfass', 1], ['summar', 1], ['newsletter', 2],
    ['werbetext', 2], ['readme', 1], ['dokumentation', 1], ['documentation', 1], ['linkedin', 1]
  ],
  data: [
    ['daten', 1], ['data', 1], ['csv', 2], ['excel', 2], ['tabelle', 1], ['spreadsheet', 2], ['datei auf', 2],
    ['auf dem macbook', 3], ['auf meinem mac', 3], ['on my mac', 3], ['ordner', 1], ['folder', 1], ['downloads', 2],
    ['fotos', 1], ['auswert', 2], ['analyse der daten', 2], ['sql', 1], ['json', 1], ['import', 1]
  ],
  design: [
    ['design', 2], ['layout', 2], ['mockup', 2], ['figma', 2], ['ui-', 1], ['ux-', 1], ['oberfläche', 1], ['farb', 1], ['color', 1],
    ['logo', 2], ['icon', 1], ['screen', 1], ['gestalt', 2], ['typografie', 2], ['typography', 2], ['styling', 1]
  ],
  ops: [
    ['deploy', 2], ['server', 1], ['docker', 2], ['nginx', 2], ['ci/cd', 2], ['github actions', 2], ['pipeline', 1], ['vps', 2], ['ssh', 2],
    ['backup', 1], ['logs', 1], ['monitoring', 2], ['zertifikat', 1], ['certificate', 1], ['ausroll', 2], ['rollout', 2],
    ['kubernetes', 2], ['infrastruktur', 2], ['infrastructure', 2]
  ]
}

function normalize(s: string): string {
  return ` ${s.toLowerCase().replace(/\s+/g, ' ')} `
}

/** Kommt das Stichwort als Wortanfang vor? (Leerzeichen/Satzzeichen davor.) */
export function containsKeyword(haystack: string, keyword: string): boolean {
  const h = normalize(haystack)
  const k = keyword.toLowerCase().trim()
  if (!k) return false
  let idx = h.indexOf(k)
  while (idx !== -1) {
    const before = idx === 0 ? ' ' : h[idx - 1]
    if (!/[\p{L}\p{N}]/u.test(before) && !NEGATED_RE.test(h.slice(Math.max(0, idx - 40), idx))) return true
    idx = h.indexOf(k, idx + 1)
  }
  return false
}

/** „keine Tests“, „ohne die Tests“, „not tests“: verneinte Erwähnung (bis zu ein Wort dazwischen) zählt nicht als Stichwort. */
const NEGATED_RE = /(?:^|[^\p{L}\p{N}])(?:kein|keine|keinen|keiner|keines|nicht|ohne|no|not|without)\s+(?!(?:nur|bloß|allein|only|just)\s)(?:[\p{L}\p{N}-]+\s+)?$/u

export function classifyTask(prompt: string): Classification {
  const scores: Array<{ kind: string; score: number; matched: string[] }> = []
  for (const [kind, words] of Object.entries(KEYWORDS)) {
    let score = 0
    const matched: string[] = []
    for (const [w, weight] of words) {
      if (containsKeyword(prompt, w)) {
        score += weight
        matched.push(w.trim())
      }
    }
    if (score > 0) scores.push({ kind, score, matched })
  }
  if (!scores.length) return { taskKind: 'other', confidence: 0.2, matched: [] }
  scores.sort((a, b) => b.score - a.score)
  const best = scores[0]
  const total = scores.reduce((s, x) => s + x.score, 0)
  const dominance = best.score / total // 1 = eindeutig
  const strength = Math.min(1, 0.45 + 0.15 * best.score) // mehr Treffer → sicherer
  const confidence = Math.round(Math.min(0.95, strength * (0.4 + 0.6 * dominance)) * 100) / 100
  return { taskKind: best.kind, confidence, matched: best.matched }
}
