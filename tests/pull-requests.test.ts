// Live state of pull requests: recognizing addresses, reading states via a gh dummy, asking again at the right time.
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parsePullRequestKey, parsePullRequestUrl, pullRequestKey, type PullRequestInfo } from '../src/shared/pull-requests'
import { pullRequestStates } from '../src/main/github/pull-requests'
import { createPullRequestStore } from '../src/renderer/src/lib/pullRequestStore'

describe('addresses', () => {
  it('recognizes pull requests and nothing else', () => {
    const pr = { owner: 'm8rzel', repo: 'alraune', number: 10 }
    for (const u of ['', '/', '/files', '#issuecomment-1', '?w=1']) expect(parsePullRequestUrl(`https://github.com/m8rzel/alraune/pull/10${u}`)).toEqual(pr)
    for (const u of [undefined, 'x', 'https://github.com/m8rzel/alraune/issues/10', 'https://github.com/m8rzel/alraune/pull/10x', 'https://github.com/m8rzel/alraune/pulls', 'https://github.com.evil.org/m8rzel/alraune/pull/10'])
      expect(parsePullRequestUrl(u)).toBeNull()
    expect(parsePullRequestKey(pullRequestKey(pr))).toEqual(pr)
    expect(parsePullRequestKey('a/b") { x }#1')).toBeNull()
  })
})

describe('states via gh', () => {
  const root = mkdtempSync(join(tmpdir(), 'leitstand-pr-'))
  const before = process.env.LEITSTAND_GH_BIN
  const gh = (answer: string, code = 0) => {
    writeFileSync(join(root, 'answer'), answer)
    writeFileSync(join(root, 'gh'), `#!/bin/sh\necho "$@" > "${root}/args"\ncat "${root}/answer"\nexit ${code}\n`)
    chmodSync(join(root, 'gh'), 0o755)
    process.env.LEITSTAND_GH_BIN = join(root, 'gh')
  }
  afterAll(() => {
    if (before === undefined) delete process.env.LEITSTAND_GH_BIN
    else process.env.LEITSTAND_GH_BIN = before
  })
  const raw = (state: string, isDraft: boolean, rollup: string | null) => ({ pullRequest: { state, isDraft, title: 'T', additions: 3, deletions: 1, commits: { nodes: [{ commit: { statusCheckRollup: rollup && { state: rollup } } }] } } })

  it('reads all in one request; an unreadable one does not hide the others', async () => {
    gh(JSON.stringify({ data: { p0: raw('OPEN', false, 'PENDING'), p1: raw('MERGED', false, 'SUCCESS'), p2: raw('OPEN', true, null), p3: null, p4: raw('CLOSED', true, 'ERROR') }, errors: [{ message: 'NOT_FOUND' }] }), 1)
    const s = await pullRequestStates(['a/b#1', 'a/b#2', 'a/b#3', 'a/secret#4', 'a/b#5', 'a/b#1', 'bad"#1'])
    expect(Object.entries(s).map(([k, v]) => [k, v.state, v.checks])).toEqual([
      ['a/b#1', 'open', 'running'],
      ['a/b#2', 'merged', 'passed'],
      ['a/b#3', 'draft', null],
      ['a/b#5', 'closed', 'failed']
    ])
    const args = readFileSync(join(root, 'args'), 'utf8')
    expect(args).toContain('repository(owner: "a", name: "secret") { pullRequest(number: 4)')
    expect(args).not.toContain('bad')
  })

  it('gh fails: nothing known, no error', async () => {
    gh('', 1)
    expect(await pullRequestStates(['a/b#1'])).toEqual({})
  })
})

describe('store', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const pr = (state: PullRequestInfo['state']): PullRequestInfo => ({ state, title: 'T', additions: 1, deletions: 0, checks: null })
  const setup = () => {
    const s = { states: { 'a/b#1': pr('open') } as Record<string, PullRequestInfo>, hidden: false }
    const fetch = vi.fn(async (_keys: string[]) => s.states)
    return { s, fetch, store: createPullRequestStore(fetch, () => s.hidden) }
  }

  it('shows a merge by itself, then asks rarely', async () => {
    const { s, fetch, store } = setup()
    const changed = vi.fn()
    store.subscribe('a/b#1', changed)
    await vi.advanceTimersByTimeAsync(300)
    expect(store.get('a/b#1')?.state).toBe('open')
    s.states = { 'a/b#1': pr('merged') }
    await vi.advanceTimersByTimeAsync(15_300)
    expect(store.get('a/b#1')?.state).toBe('merged')
    expect(changed).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('one request for several links, none once they are gone', async () => {
    const { fetch, store } = setup()
    const off = [store.subscribe('a/b#1', () => {}), store.subscribe('a/b#1', () => {}), store.subscribe('a/b#2', () => {})]
    await vi.advanceTimersByTimeAsync(300)
    expect(fetch.mock.calls).toEqual([[['a/b#1', 'a/b#2']]])
    off.forEach((f) => f())
    await vi.advanceTimersByTimeAsync(600_000)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('rests while hidden and asks right away on return; keeps the last state when unreadable', async () => {
    const { s, fetch, store } = setup()
    store.subscribe('a/b#1', () => {})
    await vi.advanceTimersByTimeAsync(300)
    s.hidden = true
    await vi.advanceTimersByTimeAsync(600_000)
    expect(fetch.mock.calls.length).toBeLessThanOrEqual(2)
    const n = fetch.mock.calls.length
    s.hidden = false
    s.states = {}
    store.returned()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(n + 1)
    expect(store.get('a/b#1')?.state).toBe('open')
  })
})
