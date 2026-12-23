// iPhone app: only an open question counts as "waiting for you", a finished thread does not.
import { describe, expect, it } from 'vitest'
import { needsYou, threadDot } from '../mobile/src/lib/threadStatus'

describe('iPhone thread status', () => {
  it('waits only with a question', () => {
    expect((['queued', 'running', 'needs_you', 'review', 'reminder', 'done', 'failed', 'stopped'] as const).filter(needsYou)).toEqual(['needs_you'])
  })

  it('finished threads are blue while unread, then without a dot', () => {
    expect(threadDot({ status: 'review', unread: true })).toBe('new')
    expect(threadDot({ status: 'review', unread: false })).toBe('none')
    expect(threadDot({ status: 'needs_you', unread: false })).toBe('wait')
  })
})
