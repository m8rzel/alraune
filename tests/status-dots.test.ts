// Sidebar status dots: working before unread, blue only for what came in since the project was last open.
import { describe, expect, it } from 'vitest'
import { chatDot, isNewSince, latestUnread, projectDot, summarizeThreads } from '../src/renderer/src/lib/statusDots'

const th = (status: 'running' | 'queued' | 'needs_you' | 'review' | 'done', unread: boolean, updatedAt: string) => ({ status, unread, updatedAt, lockedByDevice: null })
const here = { lockedByDevice: null }

describe('status dots', () => {
  it('needs you before working before unread', () => {
    const work = summarizeThreads([th('running', false, '2'), th('review', true, '1')], false)
    expect(projectDot(here, work, true)).toBe('running')
    expect(projectDot(here, summarizeThreads([th('needs_you', true, '1'), th('queued', false, '2')], false), true)).toBe('needs_you')
    const idle = summarizeThreads([th('review', true, '1')], false)
    expect(projectDot(here, idle, true)).toBe('unread')
    expect(projectDot(here, idle, false)).toBeNull()
    expect(projectDot(here, { ...idle, coordinatorBusy: true }, true)).toBe('running')
    expect(projectDot({ lockedByDevice: 'Mac mini' }, idle, true)).toBe('elsewhere')
  })

  it('a project counts as unread only for threads newer than the last visit', () => {
    const unreadAt = latestUnread([th('review', true, '2026-12-22T10:00:00Z'), th('done', false, '2026-12-22T12:00:00Z'), th('done', true, '2026-12-22T11:00:00Z')])
    expect(unreadAt).toBe('2026-12-22T11:00:00Z')
    expect(isNewSince(unreadAt, undefined)).toBe(true)
    expect(isNewSince(unreadAt, unreadAt!)).toBe(false)
    expect(isNewSince('2026-12-22T11:30:00Z', unreadAt!)).toBe(true)
    expect(isNewSince(null, undefined)).toBe(false)
  })

  it('chats use the same meaning', () => {
    expect(chatDot(th('running', true, '1'))).toBe('running')
    expect(chatDot(th('review', true, '1'))).toBe('unread')
    expect(chatDot(th('needs_you', true, '1'))).toBe('needs_you')
    expect(chatDot(th('done', false, '1'))).toBeNull()
  })
})
