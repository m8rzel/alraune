import { describe, expect, it } from 'vitest'
import { joinAttachments, splitAttachments } from '@shared/attachments'
import { joinReplies, quoteSelection, splitQuotes } from '../src/renderer/src/lib/quote'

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
    expect(splitQuotes(joinReplies([{ selected: 'One\n\nTwo', reply: ' Why?\nReally? ' }]))).toEqual([
      { kind: 'quote', text: 'One\n\nTwo' },
      { kind: 'text', text: 'Why?\nReally?' }
    ])
  })

  it('collects several replies and keeps the rest of the message apart', () => {
    const msg = joinReplies([{ selected: 'One', reply: 'Yes' }, { selected: 'Two', reply: 'No' }], 'And one more thing')
    expect(msg).toBe('> One\n\nYes\n\n> Two\n\nNo\n\n---\n\nAnd one more thing')
    expect(splitQuotes(msg)?.map((p) => p.kind)).toEqual(['quote', 'text', 'quote', 'text', 'rule', 'text'])
  })

  it('survives attachments behind it', () => {
    const msg = joinReplies([{ selected: 'One', reply: 'Yes' }], 'Rest')
    const doc = { kind: 'doc' as const, label: 'Notes', content: 'Text' }
    expect(splitAttachments(joinAttachments(msg, [doc]))).toEqual({ text: msg, attachments: [doc] })
  })

  it('leaves messages without a quote or without a reply alone', () => {
    expect(joinReplies([], 'Hello')).toBe('Hello')
    expect(splitQuotes('Hello\n\n> later')).toBeNull()
    expect(splitQuotes('> only a quote')).toBeNull()
    expect(splitQuotes('>5 files\nare too many')).toBeNull()
  })
})
