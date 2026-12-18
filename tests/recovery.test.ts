// Wiederherstellung: 24 Wörter → derselbe Personen-Schlüssel (auch mit unordentlicher Eingabe), Tipphilfe,
// Notfall-Wörter einer Organisation in 3 Teile (2 genügen) und Kit-Inhalt.
// Die Teile rechnet die Bibliothek shamir-secret-sharing; ohne `npm install shamir-secret-sharing@0.0.4` schlägt der
// Import von org-shares fehl.
import { describe, expect, it, vi } from 'vitest'
import { b64, createRecovery, deriveIdentity, entropyToWords, identityId, recoveryToEntropy } from '@protocol'
import { checkWordInput, splitWords, suggestWords } from '../src/shared/recovery-words'
import { combineRecovery, splitRecovery } from '../src/main/sync/org-shares'

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {} }))

async function pub(entropy: Uint8Array): Promise<string> {
  const id = await deriveIdentity(entropy)
  return `${await identityId(id.signPublic)}/${b64(id.boxPublic)}/${b64(id.signPublic)}`
}

describe('Wörter → Identität', () => {
  it('Rundlauf: aus den Wörtern entsteht genau dieselbe Identität', async () => {
    const r = await createRecovery()
    const before = await pub(r.entropy)
    expect(entropyToWords(r.entropy)).toBe(r.words)
    expect(await pub(recoveryToEntropy(r.words))).toBe(before)
    // so, wie man es aus dem Kit abtippt oder einfügt: nummeriert, Großbuchstaben, Zeilenumbrüche
    const messy = r.words
      .split(' ')
      .map((w, i) => `${i + 1}. ${i % 2 ? w.toUpperCase() : w}`)
      .join('\n')
    expect(await pub(recoveryToEntropy(splitWords(messy).join(' ')))).toBe(before)
  })

  it('Tippfehler fallen auf (Prüfsumme), vertauschte Wörter fast immer', async () => {
    // Die Prüfsumme hat 8 Bit: ein Vertauschen bleibt in etwa 1 von 256 Fällen unentdeckt (ebenso, wenn beide Wörter
    // gleich sind). Deshalb über viele Wörterlisten gezählt statt an einer einzelnen zufälligen geprüft.
    let caught = 0
    const N = 40
    for (let i = 0; i < N; i++) {
      const w = (await createRecovery()).words.split(' ')
      try {
        recoveryToEntropy([w[1], w[0], ...w.slice(2)].join(' '))
      } catch (e) {
        expect(String(e)).toMatch(/Tippfehler/)
        caught++
      }
      expect(() => recoveryToEntropy(w.slice(1).join(' '))).toThrow()
    }
    expect(caught).toBeGreaterThanOrEqual(N - 3)
  })
})

describe('Tipphilfe', () => {
  it('schlägt ähnliche Wörter vor', () => {
    expect(suggestWords('abandn')).toContain('abandon')
    expect(suggestWords('abnadon')).toContain('abandon')
    expect(suggestWords('zoo')).toEqual([])
    expect(suggestWords('aban')[0]).toBe('abandon')
    expect(suggestWords('qqqqqqqq')).toEqual([])
  })

  it('markiert unbekannte Wörter mit Stelle', () => {
    const { words, issues } = checkWordInput('1. abandon 2. abilty 3) zoo')
    expect(words).toEqual(['abandon', 'abilty', 'zoo'])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ index: 1, word: 'abilty' })
    expect(issues[0].suggestions).toContain('ability')
  })
})

describe('Notfall-Wörter in 3 Teilen (2 genügen)', () => {
  it('je zwei beliebige Teile ergeben dieselbe Identität', async () => {
    const r = await createRecovery()
    const want = await pub(r.entropy)
    const parts = await splitRecovery(r.entropy)
    expect(parts).toHaveLength(3)
    expect(new Set(parts.map((p) => p.tag)).size).toBe(3)
    for (const p of parts) {
      expect(p.words).toHaveLength(24)
      expect(p.tag).toBeGreaterThanOrEqual(1)
      expect(p.tag).toBeLessThanOrEqual(255)
      // Ein Teil ist nicht der Schlüssel selbst
      expect(p.words.join(' ')).not.toBe(r.words)
    }
    const input = parts.map((p) => ({ tag: p.tag, words: p.words.join(' ') }))
    for (const pair of [[0, 1], [0, 2], [2, 1]]) {
      const e = await combineRecovery(pair.map((i) => input[i]))
      expect(entropyToWords(e)).toBe(r.words)
      expect(await pub(e)).toBe(want)
    }
    expect(entropyToWords(await combineRecovery(input))).toBe(r.words)
  })

  it('ein Teil allein, doppelte Teile, Tippfehler und falsche Kennziffer', async () => {
    const r = await createRecovery()
    const parts = (await splitRecovery(r.entropy)).map((p) => ({ tag: p.tag, words: p.words.join(' ') }))
    await expect(combineRecovery([parts[0]])).rejects.toThrow(/mindestens 2/)
    await expect(combineRecovery([parts[0], parts[0]])).rejects.toThrow(/zweimal/)
    const w = parts[1].words.split(' ')
    await expect(combineRecovery([parts[0], { tag: parts[1].tag, words: [w[1], w[0], ...w.slice(2)].join(' ') }])).rejects.toThrow(/Teil 2/)
    await expect(combineRecovery([parts[0], { tag: 0, words: parts[1].words }])).rejects.toThrow(/Kennziffer/)
    // Falsche Kennziffer: die Bibliothek merkt es nicht – deshalb vergleicht die App die Identität (orgs.restoreRecovery)
    const wrongTag = parts[1].tag === 255 ? 254 : parts[1].tag + 1
    if (wrongTag !== parts[0].tag) {
      const e = await combineRecovery([parts[0], { tag: wrongTag, words: parts[1].words }])
      expect(await pub(e)).not.toBe(await pub(r.entropy))
    }
  })

  it('Teile aus zwei Einrichtungen passen nicht zusammen', async () => {
    const a = await createRecovery()
    const b = await createRecovery()
    const pa = await splitRecovery(a.entropy)
    const pb = await splitRecovery(b.entropy)
    const mixed = [pa[0], pb.find((p) => p.tag !== pa[0].tag)!].map((p) => ({ tag: p.tag, words: p.words.join(' ') }))
    const e = await combineRecovery(mixed)
    expect([await pub(a.entropy), await pub(b.entropy)]).not.toContain(await pub(e))
  })
})

describe('Kit', () => {
  it('Wörter nummeriert, Kennziffer bei Teilen, kein Skript, keine Fremd-Inhalte', async () => {
    const { orgKitHtml, recoveryKitHtml } = await import('../src/main/sync/recovery-kit')
    const words = Array.from({ length: 24 }, (_, i) => `w${i}`)
    const own = recoveryKitHtml(words, 'a@example.invalid', 'http://127.0.0.1:1', new Date('2026-12-18'))
    expect(own).toContain('<span>24</span>w23')
    expect(own).toContain('18.12.2026')
    const part = orgKitHtml('Firma <x>', words, { number: 2, of: 3, needed: 2, tag: 173 })
    expect(part).toContain('Kennziffer 173 · Teil 2 von 3')
    expect(part).toContain('Firma &lt;x&gt;')
    for (const h of [own, part, orgKitHtml('Firma', words, null)]) {
      expect(h).not.toMatch(/<script|<img|https?:\/\/(?!127)/i)
      expect(h).toContain("default-src 'none'")
    }
  })
})
