// Policy "Allowed harnesses": cache, block reason, routing availability, selectability.
import { describe, expect, it } from 'vitest'
import * as policyModule from '../src/main/sync/harness-policy'
import { t } from '@shared/i18n'
import { HARNESS_POLICY_HINT } from '../src/renderer/src/components/share/shareModel'
import {
  allowedHarnessesFor,
  applyHarnessPolicy,
  blockedHarnesses,
  harnessPolicyBlock,
  normalizeAllowed,
  readHarnessPolicy,
  writeHarnessPolicy
} from '../src/main/sync/harness-policy'

function memRepo() {
  const store = new Map<string, unknown>()
  return {
    getSetting: <T>(k: string, fallback: T): T => (store.has(k) ? (structuredClone(store.get(k)) as T) : fallback),
    setSetting: (k: string, v: unknown) => void store.set(k, structuredClone(v))
  }
}

describe('Allowed harnesses (organization)', () => {
  it('without cache or outside an organization: no restriction', () => {
    const repo = memRepo()
    expect(readHarnessPolicy(repo)).toEqual({ orgs: {}, projects: {} })
    expect(allowedHarnessesFor(repo, 'prj_1')).toBeNull()
    expect(harnessPolicyBlock(repo, 'prj_1', 'codex')).toBeNull()
    writeHarnessPolicy(repo, { orgs: { org_a: ['codex'] }, projects: { prj_org: 'org_a' } })
    expect(harnessPolicyBlock(repo, 'prj_privat', 'claude-code')).toBeNull()
  })

  it('blocks everything except the list in an org project, with a notice', () => {
    const repo = memRepo()
    writeHarnessPolicy(repo, { orgs: { org_a: ['codex', 'gemini'], org_b: null }, projects: { prj_a: 'org_a', prj_b: 'org_b' } })
    expect(harnessPolicyBlock(repo, 'prj_a', 'codex')).toBeNull()
    expect(harnessPolicyBlock(repo, 'prj_a', 'claude-code')).toBe('Die Organisation erlaubt in diesem Projekt nur: Codex, Gemini CLI')
    expect(Object.keys(blockedHarnesses(repo, 'prj_a')).sort()).toEqual(['claude-code', 'grok', 'opencode'])
    expect(blockedHarnesses(repo, 'prj_b')).toEqual({})
    expect(harnessPolicyBlock(repo, 'prj_a', 'grok')).toMatch(/nur: Codex, Gemini CLI/)
    expect(harnessPolicyBlock(repo, 'prj_a', 'gemini')).toBeNull()
  })

  it('routing: blocked harnesses count as unavailable, the rest stays unchanged', () => {
    const repo = memRepo()
    writeHarnessPolicy(repo, { orgs: { org_a: ['codex'] }, projects: { prj_a: 'org_a' } })
    const av = { codex: { available: true }, 'claude-code': { available: true }, gemini: { available: false, reason: 'not_installed' as const } }
    const out = applyHarnessPolicy(av, repo, 'prj_a')
    expect(out.codex).toEqual({ available: true })
    expect(out['claude-code']).toMatchObject({ available: false, reason: 'error' })
    expect(out.gemini?.available).toBe(false)
    expect(applyHarnessPolicy(av, repo, 'prj_x')).toBe(av)
    expect(applyHarnessPolicy(av, repo, null)).toBe(av)
  })

  it('unknown identifiers from the server are dropped; if nothing remains, nothing is allowed', () => {
    expect(normalizeAllowed(null)).toBeNull()
    expect(normalizeAllowed(undefined)).toBeNull()
    expect(normalizeAllowed(['zukunft', 'codex'])).toEqual(['codex'])
    const repo = memRepo()
    writeHarnessPolicy(repo, { orgs: { org_a: normalizeAllowed(['zukunft']) }, projects: { prj_a: 'org_a' } })
    expect(harnessPolicyBlock(repo, 'prj_a', 'codex')).toMatch(/keine der hier verfügbaren/)
  })
})

describe('Allowed harnesses: honest wording', () => {
  it('no dead blocking code that pretends to enforce', () => {
    expect(Object.keys(policyModule)).not.toContain('assertHarnessAllowed')
    expect(Object.keys(policyModule)).not.toContain('HarnessPolicyError')
  })
  it('notice in the organization settings names the limit', () => {
    expect(t(HARNESS_POLICY_HINT)).toMatch(/Apps der Mitglieder/)
    expect(t(HARNESS_POLICY_HINT)).toMatch(/keine technische Sperre/)
    expect(t(HARNESS_POLICY_HINT)).toMatch(/veränderte App/)
  })
})
