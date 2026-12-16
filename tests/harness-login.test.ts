// Login-Karten: Hinweis mit Befehl, und Erkennung des Übergangs „nicht angemeldet“ → „verbunden“.
import { afterAll, describe, expect, it } from 'vitest'
import type { HarnessId, HarnessInfo, UiEvent } from '@shared/types'
import { internal } from '../src/main/bus'
import { diffLogin, loginHintFor } from '../src/main/harness/login'
import { recheckHarnesses, refreshHarnesses, setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter } from '../src/main/harness/types'

function info(id: HarnessId, p: Partial<HarnessInfo>): HarnessInfo {
  return { id, label: id, installed: true, binaryPath: `/bin/${id}`, version: '1.0', loggedIn: true, plan: null, status: 'connected', detail: null, models: [], ...p }
}

/** Fake-Adapter, dessen Login-Zustand der Test umschaltet; zählt detect()-Aufrufe. */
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

describe('Login-Hinweise', () => {
  it('nennt den genauen Befehl je Harness', () => {
    expect(loginHintFor(info('gemini', { status: 'not_logged_in', loggedIn: false }))).toMatchObject({ command: 'gemini', optional: false })
    expect(loginHintFor(info('codex', { status: 'not_logged_in', loggedIn: false }))?.command).toBe('codex login')
    // OpenCode ohne Zugänge: weicher Hinweis (Ollama geht auch ohne)
    expect(loginHintFor(info('opencode', { status: 'connected', loggedIn: null }))).toMatchObject({ command: 'opencode auth login', optional: true })
    expect(loginHintFor(info('opencode', { status: 'connected', loggedIn: true }))).toBeNull()
    // nicht installiert / verbunden: keine Karte
    expect(loginHintFor(info('gemini', { installed: false, status: 'not_installed', loggedIn: null }))).toBeNull()
    expect(loginHintFor(info('claude-code', {}))).toBeNull()
  })

  it('diffLogin erkennt den Übergang', () => {
    const before = [info('gemini', { status: 'not_logged_in', loggedIn: false }), info('codex', {})]
    const after = [info('gemini', { status: 'connected', loggedIn: true }), info('codex', {})]
    expect(diffLogin(before, after)).toEqual({ changed: ['gemini'], loggedIn: ['gemini'] })
    expect(diffLogin(after, after)).toEqual({ changed: [], loggedIn: [] })
    // Abmelden ist eine Änderung, aber kein Login
    expect(diffLogin(after, before)).toEqual({ changed: ['gemini'], loggedIn: [] })
  })
})

describe('Neuprüfen (Registry)', () => {
  it('prüft nur die angefragten Harnesses und meldet harness.updated erst beim Statuswechsel', async () => {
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
      // noch nicht angemeldet: keine Änderung, kein Event
      let r = await recheckHarnesses(['gemini'])
      expect(r).toMatchObject({ changed: [], loggedIn: [] })
      expect(r.list.find((h) => h.id === 'gemini')?.status).toBe('not_logged_in')
      expect(events).toHaveLength(0)
      expect(others.calls).toBe(othersAfterRefresh) // andere Harnesses nicht erneut erkannt

      // Nutzer meldet sich im eigenen Terminal an → nächster Durchlauf erkennt es
      gem.loggedIn = true
      r = await recheckHarnesses(['gemini'])
      expect(r).toMatchObject({ changed: ['gemini'], loggedIn: ['gemini'] })
      expect(r.list.find((h) => h.id === 'gemini')).toMatchObject({ status: 'connected', loggedIn: true })
      expect(events).toHaveLength(1)

      // Cache ist aktualisiert, erneutes Prüfen ändert nichts mehr
      r = await recheckHarnesses(['gemini'])
      expect(r.changed).toEqual([])
      expect(events).toHaveLength(1)
    } finally {
      internal.off('ui', onUi)
    }
  })
})
