import { describe, expect, it } from 'vitest'
import { findLinks, linkLook, linkSegments } from '../src/renderer/src/lib/links'

const urls = (s: string) => findLinks(s).map((l) => l.url)

describe('Web addresses in messages', () => {
  it('finds addresses without the punctuation of the sentence', () => {
    expect(urls('siehe https://a.de/x, dann (https://b.de/y) und https://c.de.')).toEqual(['https://a.de/x', 'https://b.de/y', 'https://c.de'])
    expect(urls('https://de.wikipedia.org/wiki/Alraune_(Pflanze)')).toEqual(['https://de.wikipedia.org/wiki/Alraune_(Pflanze)'])
    expect(urls('[Titel](https://a.de/x) `https://b.de`')).toEqual(['https://a.de/x', 'https://b.de'])
    expect(urls('http://localhost:3000/a?b=1#c')).toEqual(['http://localhost:3000/a?b=1#c'])
  })
  it('ignores what is not a web address', () => {
    expect(urls('https:// javascript:alert(1) file:///etc a.de')).toEqual([])
  })
  it('short names', () => {
    expect(linkLook('https://claude.ai/code/artifact/085f57b4-5e64-4d26-8f3f-b1a05cc4ca69')).toEqual({ icon: 'claude', label: 'Claude-Artefakt' })
    expect(linkLook('https://github.com/m8rzel/alraune/pull/2/files')).toEqual({ icon: 'github', label: 'm8rzel/alraune#2' })
    expect(linkLook('https://github.com/m8rzel/alraune')).toEqual({ icon: 'github', label: 'm8rzel/alraune' })
    expect(linkLook('https://www.example.com/')).toEqual({ icon: 'web', label: 'example.com' })
    expect(linkLook('https://example.com/a/b/eine-ziemlich-lange-seite').label).toBe('example.com/…/eine-ziemlich-lange-seite')
    expect(linkLook('https://example.com/%E0%A4%A').label).toBe('example.com/%E0%A4%A')
  })
  it('always shows the real host', () => {
    expect(linkLook('https://github.com@evil.example/a/b').label).toBe('evil.example/a/b')
  })
  it('the parts together are the unchanged text', () => {
    const s = 'a https://a.de/x\n\nhttps://b.de, c '
    expect(linkSegments(s).map((x) => x.text).join('')).toBe(s)
    expect(linkSegments(s).filter((x) => x.kind === 'link')).toHaveLength(2)
    expect(linkSegments(s, (l) => l.start === 2).filter((x) => x.kind === 'link')).toHaveLength(1)
  })
})

describe('"@Runa" as a tag', () => {
  const tags = (s: string, mentions = true) => linkSegments(s, () => true, mentions).filter((x) => x.kind === 'link').map((x) => x.text)
  it('only where she can be called, as a whole word, next to addresses', () => {
    expect(tags('Hey @Runa, passt das? @runa')).toEqual(['@Runa', '@runa'])
    expect(tags('Hey @Runa', false)).toEqual([])
    expect(tags('@Runaway mail@runa.de https://x.de/@Runa')).toEqual([])
    const s = 'sieh https://x.de/a an, @Runa bitte'
    expect(linkSegments(s, undefined, true).map((x) => x.text)).toEqual(['sieh ', 'https://x.de/a', ' an, ', '@Runa', ' bitte'])
  })
})
