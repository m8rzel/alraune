import { describe, expect, it } from 'vitest'
import { quoteSelection, replyToSelection, splitQuote } from '../src/renderer/src/lib/quote'

describe('replying to selected text', () => {
  it('quotes every line and keeps the paragraphs', () => {
    expect(quoteSelection('\nOne  \n\n\n\nTwo\n')).toBe('> One\n>\n> Two')
  })

  it('keeps the indentation of selected code', () => {
    expect(quoteSelection('  if (a)\n    b()')).toBe('>   if (a)\n>     b()')
  })

  it('shortens very long selections', () => {
    const q = quoteSelection('x'.repeat(5000))
    expect(q.length).toBeLessThanOrEqual(2002)
    expect(q.endsWith('…')).toBe(true)
  })

  it('is split back into quote and reply for display', () => {
    expect(splitQuote(replyToSelection('One\n\nTwo', ' Why?\nReally? '))).toEqual({ quote: 'One\n\nTwo', rest: 'Why?\nReally?' })
  })

  it('leaves messages without a quote or without a reply alone', () => {
    expect(splitQuote('Hello\n> later')).toBeNull()
    expect(splitQuote('> only a quote')).toBeNull()
    expect(splitQuote('>5 files\nare too many')).toBeNull()
  })
})
