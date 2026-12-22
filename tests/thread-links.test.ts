import { describe, expect, it } from 'vitest'
import { parseThreadLink, remarkThreadTitles, threadLink, threadRefsOf } from '../src/shared/thread-links'

const links = (value: string, threads: { id: string; title: string }[]) => {
  const tree = { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', value }] }] }
  remarkThreadTitles({ threads })(tree)
  const kids = tree.children[0].children as Array<{ type: string; value?: string; url?: string; children?: Array<{ value: string }> }>
  expect(kids.map((k) => k.value ?? k.children![0].value).join('')).toBe(value) // text stays complete
  return kids.filter((k) => k.type === 'link').map((k) => [parseThreadLink(k.url), k.children![0].value])
}

describe('Thread links', () => {
  it('reads only its own addresses', () => {
    expect(parseThreadLink(threadLink('thr_1'))).toBe('thr_1')
    expect(parseThreadLink('leitstand://thread/../x')).toBeNull()
    expect(parseThreadLink('https://example.com')).toBeNull()
  })
  it('links every mention, longer titles first, whole words only', () => {
    const t = [{ id: 'a', title: 'Login neu' }, { id: 'b', title: 'Login neu bauen (v2)' }]
    expect(links('Login neu bauen (v2): fertig, „Login neu“ läuft, Login neuer nicht.', t)).toEqual([['b', 'Login neu bauen (v2)'], ['a', 'Login neu']])
  })
  it('short titles only in quotation marks or at the start of a line', () => {
    const t = [{ id: 'a', title: 'Logo' }]
    expect(links('Logo: steht.', t)).toEqual([['a', 'Logo']])
    expect(links('Logo', t)).toEqual([['a', 'Logo']])
    expect(links('Das „Logo“ steht.', t)).toEqual([['a', 'Logo']])
    expect(links('Das Logo steht: Logo ist blau.', t)).toEqual([])
  })
  it('titles from the message', () => {
    expect(threadRefsOf({ threadIds: ['a', 'b'], threadTitles: ['A'] })).toEqual([{ id: 'a', title: 'A' }])
    expect(threadRefsOf(undefined)).toEqual([])
  })
})
