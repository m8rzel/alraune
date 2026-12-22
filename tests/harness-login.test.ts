// Login cards: notice with command, and detection of the transition "not logged in" → "connected".
import { afterAll, describe, expect, it } from 'vitest'
import type { HarnessId, HarnessInfo, UiEvent } from '@shared/types'
import { internal } from '../src/main/bus'
import { diffLogin, loginHintFor } from '../src/main/harness/login'
import { recheckHarnesses, refreshHarnesses, setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter } from '../src/main/harness/types'

function info(id: HarnessId, p: Partial<HarnessInfo>): HarnessInfo {
  return { id, label: id, installed: true, binaryPath: `/bin/${id}`, version: '1.0', loggedIn: true, plan: null, status: 'connected', detail: null, models: [], ...p }
}

/** Fake adapter whose login state the test toggles; counts detect() calls. */
function fake(id: HarnessId, state: { loggedIn: boolean; calls: number }): HarnessAdapter {
  return {
    id,
    async detect() {
      state.calls++
      return info(id, state.loggedIn ? { loggedIn: true, status: 'connected', plan: 'Google-Konto' } : { loggedIn: false, status: 'not_logged_in' })
    },
    start() {
      throw new Error('nicht im Test')
    }
  }
}

const ALL: HarnessId[] = ['claude-code', 'codex', 'gemini', 'opencode']
afterAll(() => ALL.forEach((id) => setAdapterForTests(id, null)))

describe('Login notices', () => {
  it('names the exact command per harness', () => {
    expect(loginHintFor(info('gemini', { status: 'not_logged_in', loggedIn: false }))).toMatchObject({ command: 'gemini', optional: false })
    expect(loginHintFor(info('codex', { status: 'not_logged_in', loggedIn: false }))?.command).toBe('codex login')
    // OpenCode without access: soft notice (Ollama works without it too)
    expect(loginHintFor(info('opencode', { status: 'connected', loggedIn: null }))).toMatchObject({ command: 'opencode auth login', optional: true })
    expect(loginHintFor(info('opencode', { status: 'connected', loggedIn: true }))).toBeNull()
    // not installed / connected: no card
    expect(loginHintFor(info('gemini', { installed: false, status: 'not_installed', loggedIn: null }))).toBeNull()
    expect(loginHintFor(info('claude-code', {}))).toBeNull()
  })

  it('diffLogin detects the transition', () => {
    const before = [info('gemini', { status: 'not_logged_in', loggedIn: false }), info('codex', {})]
    const after = [info('gemini', { status: 'connected', loggedIn: true }), info('codex', {})]
    expect(diffLogin(before, after)).toEqual({ changed: ['gemini'], loggedIn: ['gemini'] })
    expect(diffLogin(after, after)).toEqual({ changed: [], loggedIn: [] })
    // Logging out is a change, but not a login
    expect(diffLogin(after, before)).toEqual({ changed: ['gemini'], loggedIn: [] })
  })
})

describe('Recheck (registry)', () => {
  it('checks only the requested harnesses and reports harness.updated only on a status change', async () => {
    const gem = { loggedIn: false, calls: 0 }
    const others = { loggedIn: true, calls: 0 }
    setAdapterForTests('gemini', fake('gemini', gem))
    for (const id of ['claude-code', 'codex', 'opencode'] as HarnessId[]) setAdapterForTests(id, fake(id, others))
    await refreshHarnesses()
    const othersAfterRefresh = others.calls

    const events: UiEvent[] = []
    const onUi = (e: UiEvent) => e.type === 'harness.updated' && events.push(e)
    internal.on('ui', onUi)
    try {
      // not logged in yet: no change, no event
      let r = await recheckHarnesses(['gemini'])
      expect(r).toMatchObject({ changed: [], loggedIn: [] })
      expect(r.list.find((h) => h.id === 'gemini')?.status).toBe('not_logged_in')
      expect(events).toHaveLength(0)
      expect(others.calls).toBe(othersAfterRefresh) // other harnesses not detected again

      // User logs in in their own terminal → next pass detects it
      gem.loggedIn = true
      r = await recheckHarnesses(['gemini'])
      expect(r).toMatchObject({ changed: ['gemini'], loggedIn: ['gemini'] })
      expect(r.list.find((h) => h.id === 'gemini')).toMatchObject({ status: 'connected', loggedIn: true })
      expect(events).toHaveLength(1)

      // Cache is updated, checking again changes nothing anymore
      r = await recheckHarnesses(['gemini'])
      expect(r.changed).toEqual([])
      expect(events).toHaveLength(1)
    } finally {
      internal.off('ui', onUi)
    }
  })
})
