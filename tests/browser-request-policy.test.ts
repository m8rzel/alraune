import { describe, expect, it } from 'vitest'
import { decideRequest } from '../src/main/browser/request-policy'

const local = (u: string) => u.startsWith('http://localhost')
const deny = { webContentsId: 1, isRequestAllowed: local }
const free = { webContentsId: 2, isRequestAllowed: () => true }
const ext = 'https://example.org/x'

describe('Browser: request → window → rule', () => {
  it('with a mapping only the rule of its own window applies', () => {
    expect(decideRequest([deny, free], 1, ext, () => true)).toBe(false)
    expect(decideRequest([deny, free], 1, 'http://localhost:5173/a.js', () => false)).toBe(true)
    expect(decideRequest([deny, free], 2, ext, () => false)).toBe(true)
    // window without a rule: free
    expect(decideRequest([{ webContentsId: 3 }], 3, ext, () => false)).toBe(true)
  })

  it('without a mapping: strictest rule of all open windows and across all projects', () => {
    expect(decideRequest([deny, free], undefined, ext, () => true)).toBe(false)
    expect(decideRequest([free], undefined, ext, () => true)).toBe(true)
    expect(decideRequest([free], 99, ext, () => false)).toBe(false) // unknown window
    // no window open: no longer "everything free", but the project rule
    expect(decideRequest([], undefined, ext, () => false)).toBe(false)
    expect(decideRequest([], undefined, ext, () => true)).toBe(true)
  })

  it('fallback per session: a "deny" project in the offline session does not slow service workers of the normal session', () => {
    // window.ts passes only the windows of the SAME session; normal session: fallback free
    const normalSession = [free]
    expect(decideRequest(normalSession, undefined, 'https://example.org/sw.js', () => true)).toBe(true)
    // transition: window of a "deny" project still in the normal session → only local there
    expect(decideRequest([free, deny], undefined, 'https://example.org/sw.js', () => true)).toBe(false)
    expect(decideRequest([free, deny], undefined, 'http://localhost:5173/sw.js', () => true)).toBe(true)
    // no windows in the normal session: free
    expect(decideRequest([], undefined, 'https://example.org/sw.js', () => true)).toBe(true)
  })

  it('error in a rule → block', () => {
    const boom = { webContentsId: 1, isRequestAllowed: () => { throw new Error('x') } }
    expect(decideRequest([boom], 1, ext, () => true)).toBe(false)
    expect(decideRequest([], undefined, ext, () => { throw new Error('x') })).toBe(false)
  })
})
