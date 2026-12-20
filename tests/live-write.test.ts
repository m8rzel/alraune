// Ändern ohne Nachfrage in Live-Seiten: Stufe 'auto' der Org-Richtlinie und eigene Einstellung (shared/live-write.ts,
// sync/artifact-policy.ts).
import { describe, expect, it } from 'vitest'
import { autoWritePermitted, normalizeLiveWriteSetting } from '../src/shared/live-write'
import { normalizeArtifactPolicy, parseLivePolicy } from '../src/main/sync/artifact-policy'

describe('Stufe „ohne Nachfrage“ der Org-Richtlinie', () => {
  it('versteht auto mit denselben Regeln für Hosts wie die anderen Stufen', () => {
    expect(parseLivePolicy({ mode: 'auto', hosts: null })).toEqual({ mode: 'auto', hosts: null })
    expect(parseLivePolicy({ mode: 'auto', hosts: ['MCP.Example.com', 'mcp.example.com'] })).toEqual({ mode: 'auto', hosts: ['mcp.example.com'] })
    expect(parseLivePolicy({ mode: 'auto', hosts: ['*.com'] })).toBeNull()
    expect(parseLivePolicy({ mode: 'auto', hosts: [] })).toBeNull()
    expect(parseLivePolicy({ mode: 'on', hosts: null })).toEqual({ mode: 'on', hosts: null })
    expect(parseLivePolicy({ mode: 'alles' })).toBeNull()
    expect(parseLivePolicy(null)).toBeNull()
  })
  it('kaputt oder fehlend (älterer Server): nur lesend', () => {
    expect(normalizeArtifactPolicy(undefined)).toEqual({ mode: 'read', hosts: null })
    expect(normalizeArtifactPolicy({ mode: 'auto', hosts: 5 })).toEqual({ mode: 'read', hosts: null })
  })
})

describe('Einstellung und Richtlinie zusammen', () => {
  it('Standard ist „bestätigen“; nur ausdrücklich auto', () => {
    expect(normalizeLiveWriteSetting(undefined)).toBe('confirm')
    expect(normalizeLiveWriteSetting('ja')).toBe('confirm')
    expect(normalizeLiveWriteSetting('auto')).toBe('auto')
  })
  it('die Org-Richtlinie kann es nur strenger machen', () => {
    expect(autoWritePermitted(null, 'auto')).toBe(true)
    expect(autoWritePermitted(null, 'confirm')).toBe(false)
    expect(autoWritePermitted({ mode: 'auto' }, 'auto')).toBe(true)
    expect(autoWritePermitted({ mode: 'auto' }, 'confirm')).toBe(false)
    for (const mode of ['off', 'read', 'on'] as const) expect(autoWritePermitted({ mode }, 'auto')).toBe(false)
  })
})
