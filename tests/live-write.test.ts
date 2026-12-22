// Changing live pages without asking: level 'auto' of the org policy and own setting (shared/live-write.ts,
// sync/artifact-policy.ts).
import { describe, expect, it } from 'vitest'
import { autoWritePermitted, normalizeLiveWriteSetting } from '../src/shared/live-write'
import { normalizeArtifactPolicy, parseLivePolicy } from '../src/main/sync/artifact-policy'

describe('Level "without asking" of the org policy', () => {
  it('understands auto with the same host rules as the other levels', () => {
    expect(parseLivePolicy({ mode: 'auto', hosts: null })).toEqual({ mode: 'auto', hosts: null })
    expect(parseLivePolicy({ mode: 'auto', hosts: ['MCP.Example.com', 'mcp.example.com'] })).toEqual({ mode: 'auto', hosts: ['mcp.example.com'] })
    expect(parseLivePolicy({ mode: 'auto', hosts: ['*.com'] })).toBeNull()
    expect(parseLivePolicy({ mode: 'auto', hosts: [] })).toBeNull()
    expect(parseLivePolicy({ mode: 'on', hosts: null })).toEqual({ mode: 'on', hosts: null })
    expect(parseLivePolicy({ mode: 'alles' })).toBeNull()
    expect(parseLivePolicy(null)).toBeNull()
  })
  it('broken or missing (older server): read-only', () => {
    expect(normalizeArtifactPolicy(undefined)).toEqual({ mode: 'read', hosts: null })
    expect(normalizeArtifactPolicy({ mode: 'auto', hosts: 5 })).toEqual({ mode: 'read', hosts: null })
  })
})

describe('Setting and policy together', () => {
  it('default is "confirm"; auto only explicitly', () => {
    expect(normalizeLiveWriteSetting(undefined)).toBe('confirm')
    expect(normalizeLiveWriteSetting('ja')).toBe('confirm')
    expect(normalizeLiveWriteSetting('auto')).toBe('auto')
  })
  it('the org policy can only make it stricter', () => {
    expect(autoWritePermitted(null, 'auto')).toBe(true)
    expect(autoWritePermitted(null, 'confirm')).toBe(false)
    expect(autoWritePermitted({ mode: 'auto' }, 'auto')).toBe(true)
    expect(autoWritePermitted({ mode: 'auto' }, 'confirm')).toBe(false)
    for (const mode of ['off', 'read', 'on'] as const) expect(autoWritePermitted({ mode }, 'auto')).toBe(false)
  })
})
