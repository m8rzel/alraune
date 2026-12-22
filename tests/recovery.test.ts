// Recovery: 24 words → the same person key (also with messy input), typing help,
// emergency words of an organization in 3 parts (2 suffice) and kit content.
// The parts are computed by the library shamir-secret-sharing; without `npm install shamir-secret-sharing@0.0.4` the
// import of org-shares fails.
import { describe, expect, it, vi } from 'vitest'
import { b64, createRecovery, deriveIdentity, entropyToWords, identityId, recoveryToEntropy } from '@protocol'
import { checkWordInput, splitWords, suggestWords } from '../src/shared/recovery-words'
import { combineRecovery, splitRecovery } from '../src/main/sync/org-shares'

vi.mock('electron', () => ({ BrowserWindow: class {}, dialog: {} }))

async function pub(entropy: Uint8Array): Promise<string> {
  const id = await deriveIdentity(entropy)
  return `${await identityId(id.signPublic)}/${b64(id.boxPublic)}/${b64(id.signPublic)}`
}

describe('words → identity', () => {
  it('round trip: exactly the same identity results from the words', async () => {
    const r = await createRecovery()
    const before = await pub(r.entropy)
    expect(entropyToWords(r.entropy)).toBe(r.words)
    expect(await pub(recoveryToEntropy(r.words))).toBe(before)
    // the way you type it from the kit or paste it: numbered, capital letters, line breaks
    const messy = r.words
      .split(' ')
      .map((w, i) => `${i + 1}. ${i % 2 ? w.toUpperCase() : w}`)
      .join('\n')
    expect(await pub(recoveryToEntropy(splitWords(messy).join(' ')))).toBe(before)
  })

  it('typos are noticed (checksum), swapped words almost always', async () => {
    // The checksum has 8 bits: a swap stays undetected in about 1 in 256 cases (likewise when both words
    // are the same). Therefore counted over many word lists instead of checked on a single random one.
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

describe('typing help', () => {
  it('suggests similar words', () => {
    expect(suggestWords('abandn')).toContain('abandon')
    expect(suggestWords('abnadon')).toContain('abandon')
    expect(suggestWords('zoo')).toEqual([])
    expect(suggestWords('aban')[0]).toBe('abandon')
    expect(suggestWords('qqqqqqqq')).toEqual([])
  })

  it('marks unknown words with position', () => {
    const { words, issues } = checkWordInput('1. abandon 2. abilty 3) zoo')
    expect(words).toEqual(['abandon', 'abilty', 'zoo'])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ index: 1, word: 'abilty' })
    expect(issues[0].suggestions).toContain('ability')
  })
})

describe('emergency words in 3 parts (2 suffice)', () => {
  it('any two parts yield the same identity', async () => {
    const r = await createRecovery()
    const want = await pub(r.entropy)
    const parts = await splitRecovery(r.entropy)
    expect(parts).toHaveLength(3)
    expect(new Set(parts.map((p) => p.tag)).size).toBe(3)
    for (const p of parts) {
      expect(p.words).toHaveLength(24)
      expect(p.tag).toBeGreaterThanOrEqual(1)
      expect(p.tag).toBeLessThanOrEqual(255)
      // A part is not the key itself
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

  it('a single part alone, duplicate parts, typos and wrong index number', async () => {
    const r = await createRecovery()
    const parts = (await splitRecovery(r.entropy)).map((p) => ({ tag: p.tag, words: p.words.join(' ') }))
    await expect(combineRecovery([parts[0]])).rejects.toThrow(/mindestens 2/)
    await expect(combineRecovery([parts[0], parts[0]])).rejects.toThrow(/zweimal/)
    const w = parts[1].words.split(' ')
    await expect(combineRecovery([parts[0], { tag: parts[1].tag, words: [w[1], w[0], ...w.slice(2)].join(' ') }])).rejects.toThrow(/Teil 2/)
    await expect(combineRecovery([parts[0], { tag: 0, words: parts[1].words }])).rejects.toThrow(/Kennziffer/)
    // Wrong index number: the library does not notice – that is why the app compares the identity (orgs.restoreRecovery)
    const wrongTag = parts[1].tag === 255 ? 254 : parts[1].tag + 1
    if (wrongTag !== parts[0].tag) {
      const e = await combineRecovery([parts[0], { tag: wrongTag, words: parts[1].words }])
      expect(await pub(e)).not.toBe(await pub(r.entropy))
    }
  })

  it('parts from two setups do not fit together', async () => {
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
  it('words numbered, index number on parts, no script, no foreign content', async () => {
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
