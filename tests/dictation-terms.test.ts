// Technical terms for dictation: list for the recognizer and replacement of typical mishearings.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { correctTerms, dictationTerms, parseOwnTerms } from '@shared/dictation-terms'

describe('correctTerms', () => {
  it('repairs mishearings seen in real recognizer output', () => {
    expect(correctTerms('Wir müssen noch die Backen Version Situierung einbauen')).toBe('Wir müssen noch die Backend-Versionierung einbauen')
    expect(correctTerms('noch die Backenversionierung einbauen.')).toBe('noch die Backend-Versionierung einbauen.')
    expect(correctTerms('Der Button in der Seidebar')).toBe('Der Button in der Sidebar')
    expect(correctTerms('die Änderungen im Fronten.')).toBe('die Änderungen im Frontend.')
    expect(correctTerms('die Änderungen im front. End')).toBe('die Änderungen im Frontend')
    expect(correctTerms('in der Siedebar, dann auf mein Mergen')).toBe('in der Sidebar, dann auf main mergen')
    expect(correctTerms('lass Cloud Code das machen')).toBe('lass Claude Code das machen')
    expect(correctTerms('und dann auf Main merken?')).toBe('und dann auf Main mergen?')
    expect(correctTerms('Der Bild in der Pipeline ist fehlgeschlagen')).toBe('Der Build in der Pipeline ist fehlgeschlagen')
    expect(correctTerms('warum der Kache nicht geleert wird')).toBe('warum der Cache nicht geleert wird')
  })
  it('leaves ordinary German alone', () => {
    for (const s of [
      'Wir backen am Wochenende Plätzchen.',
      'An beiden Fronten gibt es Fortschritte.',
      'Das Bild ist fertig, kannst du dir das merken?',
      'Das kann ich mir auf Dauer nicht merken.',
      'Die Cloud läuft, der Code auch.',
      'Meine Backen sind rot, Version zwei kommt später.',
      'Das Backend und das Frontend laufen.'
    ])
      expect(correctTerms(s)).toBe(s)
  })
})

describe('dictationTerms', () => {
  it('puts own words and project names first, without duplicates and separators', () => {
    const terms = dictationTerms(parseOwnTerms('Kubernetes, backend\nA/B Test'), ['alraune', '🌱 Garten', 'x'])
    expect(terms.slice(0, 5)).toEqual(['Kubernetes', 'backend', 'A B Test', 'alraune', 'Garten'])
    expect(terms.filter((x) => x.toLowerCase() === 'backend')).toHaveLength(1)
    expect(terms.join('')).not.toContain('/')
    expect(terms.length).toBeLessThanOrEqual(200)
  })
  it('the copy for the iPhone app is the same', () => {
    expect(readFileSync('mobile/src/lib/dictationTerms.ts', 'utf8')).toBe(readFileSync('src/shared/dictation-terms.ts', 'utf8'))
  })
})
