// Markdown of the web view (server/web/markdown.js): tree instead of HTML, only safe addresses.
import { describe, expect, it } from 'vitest'
import { parseInline, parseMarkdown } from '../web/markdown.js'

describe('Markdown of the link view', () => {
  it('Blocks: heading, paragraph with line break, lists, quote, code, table, horizontal rule', () => {
    const md = [
      '# Titel',
      '',
      'Erste Zeile',
      'zweite Zeile',
      '',
      '- eins',
      '- **zwei**',
      '  - tiefer',
      '',
      '1. a',
      '2. b',
      '',
      '> Zitat',
      '',
      '```ts',
      'const x = 1 < 2',
      '```',
      '',
      '| A | B |',
      '|---|:-:|',
      '| 1 | 2 |',
      '',
      '---',
      '- [x] erledigt',
      '- [ ] offen',
    ].join('\n')
    const n = parseMarkdown(md)
    expect(n.map((b) => b.t)).toEqual(['h', 'p', 'ul', 'ol', 'quote', 'pre', 'table', 'hr', 'ul'])
    expect(n[0]).toMatchObject({ level: 1, children: [{ t: 'text', v: 'Titel' }] })
    expect(n[1]).toMatchObject({ children: [{ t: 'text', v: 'Erste Zeile' }, { t: 'br' }, { t: 'text', v: 'zweite Zeile' }] })
    const ul = n[2] as unknown as { items: { inline: unknown; blocks: { t: string }[] }[] }
    expect(ul.items).toHaveLength(2)
    expect(ul.items[1].blocks.map((b) => b.t)).toEqual(['p', 'ul'])
    expect(n[5]).toMatchObject({ t: 'pre', lang: 'ts', v: 'const x = 1 < 2' })
    expect(n[6]).toMatchObject({ align: ['', 'center'], rows: [[[{ v: '1' }], [{ v: '2' }]]] })
    expect((n[8] as unknown as { items: { check: boolean }[] }).items.map((i) => i.check)).toEqual([true, false])
  })

  it('Inline: code, bold, italic, strikethrough, links only http(s)/mailto, images only as reference', () => {
    expect(parseInline('a `b*c*` **d** *e* ~~f~~')).toEqual([
      { t: 'text', v: 'a ' },
      { t: 'code', v: 'b*c*' },
      { t: 'text', v: ' ' },
      { t: 'strong', children: [{ t: 'text', v: 'd' }] },
      { t: 'text', v: ' ' },
      { t: 'em', children: [{ t: 'text', v: 'e' }] },
      { t: 'text', v: ' ' },
      { t: 'del', children: [{ t: 'text', v: 'f' }] },
    ])
    expect(parseInline('[x](https://example.invalid/a)')).toEqual([{ t: 'link', href: 'https://example.invalid/a', children: [{ t: 'text', v: 'x' }] }])
    // dangerous schemes do not become a link
    expect(parseInline('[x](javascript:alert(1))')[0].t).not.toBe('link')
    expect(JSON.stringify(parseInline('[x](data:text/html,hi)'))).not.toContain('"link"')
    // image is never embedded
    expect(parseInline('![Plan](https://example.invalid/p.png)')).toEqual([
      { t: 'link', href: 'https://example.invalid/p.png', children: [{ t: 'text', v: 'Bild: Plan' }] },
    ])
    // autolink without trailing punctuation
    expect(parseInline('siehe https://example.invalid/x.')).toEqual([
      { t: 'text', v: 'siehe ' },
      { t: 'link', href: 'https://example.invalid/x', children: [{ t: 'text', v: 'https://example.invalid/x' }] },
      { t: 'text', v: '.' },
    ])
    // snake_case stays text
    expect(parseInline('foo_bar_baz')).toEqual([{ t: 'text', v: 'foo_bar_baz' }])
  })

  it('Raw HTML stays text', () => {
    const n = parseMarkdown('<img src=x onerror=alert(1)> <script>x</script>')
    expect(JSON.stringify(n)).not.toMatch(/"t":"(img|script|html)"/)
    expect(n[0]).toMatchObject({ t: 'p', children: [{ t: 'text', v: '<img src=x onerror=alert(1)> <script>x</script>' }] })
  })
})
