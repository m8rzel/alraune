import { describe, expect, it } from 'vitest'
import type { HarnessInfo, RoutingRule } from '@shared/types'
import { classifyTask } from '../src/main/routing/classify'
import { availabilityFromInfos, resolve, type HarnessAvailability, type RouterInput } from '../src/main/routing/router'

let n = 0
function rule(p: Partial<RoutingRule> & Pick<RoutingRule, 'taskKind' | 'harness'>): RoutingRule {
  n++
  return {
    id: `rul_${n}`,
    projectId: 'p1',
    match: {},
    model: null,
    effort: null,
    fallback: [],
    source: 'user',
    confidence: 1,
    enabled: true,
    appliedCount: 0,
    overriddenCount: 0,
    lastUsedAt: null,
    label: null,
    createdBy: 'user',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: `2026-12-01T00:00:${String(n % 60).padStart(2, '0')}.000Z`,
    ...p
  }
}
const input = (p: Partial<RouterInput> = {}): RouterInput => ({ projectId: 'p1', prompt: 'Recherchiere Anbieter', taskKind: 'research', ...p })

describe('router: Grok only explicitly', () => {
  it('Grok (without Leitstand tools) is never default or automatic fallback', () => {
    expect(resolve([], input()).fallback).not.toContain('grok')
  })
})

describe('router: precedence', () => {
  it('without rules → default Claude Code', () => {
    const r = resolve([], input())
    expect(r).toMatchObject({ harness: 'claude-code', ruleId: null, fallbackUsed: false, taskKind: 'research' })
    expect(r.reason).toBe('Claude Code gewählt (Standard, keine Regel für Recherche)')
    expect(r.fallback).toEqual(['codex', 'gemini', 'opencode'])
  })

  it('explicit choice beats every rule', () => {
    const rules = [rule({ taskKind: 'research', harness: 'gemini' })]
    const r = resolve(rules, input({ explicitHarness: 'codex', explicitModel: 'gpt-5' }))
    expect(r).toMatchObject({ harness: 'codex', model: 'gpt-5', ruleId: null, fallbackUsed: false })
    expect(r.reason).toBe('Codex gewählt, weil ausdrücklich in diesem Auftrag vorgegeben')
  })

  it('project rule before global rule', () => {
    const g = rule({ taskKind: 'research', harness: 'opencode', projectId: null })
    const p = rule({ taskKind: 'research', harness: 'gemini' })
    expect(resolve([g, p], input()).ruleId).toBe(p.id)
  })

  it('global rule when the project has no matching one', () => {
    const g = rule({ taskKind: 'research', harness: 'gemini', projectId: null })
    const other = rule({ taskKind: 'code', harness: 'codex' })
    const r = resolve([other, g], input())
    expect(r.harness).toBe('gemini')
    expect(r.reason).toBe('Gemini CLI gewählt, weil Regel ‚Recherche‘ (von dir, alle Projekte, neu)')
  })

  it('rules of other projects do not count', () => {
    const r = resolve([rule({ taskKind: 'research', harness: 'gemini', projectId: 'p2' })], input())
    expect(r.harness).toBe('claude-code')
  })

  it('more specific rule (keyword) before general one', () => {
    const general = rule({ taskKind: 'research', harness: 'gemini' })
    const kw = rule({ taskKind: 'research', harness: 'opencode', match: { keywords: ['anbieter'] } })
    expect(resolve([general, kw], input()).harness).toBe('opencode')
    expect(resolve([general, kw], input({ prompt: 'Recherchiere Preise' })).harness).toBe('gemini')
  })

  it('rule with taskKind * matches every task kind, but after more specific ones', () => {
    const any = rule({ taskKind: '*', harness: 'opencode' })
    expect(resolve([any], input({ taskKind: 'writing' })).harness).toBe('opencode')
    const exact = rule({ taskKind: 'writing', harness: 'gemini' })
    expect(resolve([any, exact], input({ taskKind: 'writing' })).harness).toBe('gemini')
  })

  it('with equal specificity: by you before learned', () => {
    const det = rule({ taskKind: 'research', harness: 'codex', source: 'detected', confidence: 0.9 })
    const usr = rule({ taskKind: 'research', harness: 'gemini' })
    expect(resolve([det, usr], input()).harness).toBe('gemini')
  })
})

describe('router: features', () => {
  it('repo, folder, device, language must match when set', () => {
    const r = rule({ taskKind: 'data', harness: 'codex', match: { device: 'MacBook', folder: '/Users/m/daten' }, label: 'Daten auf dem MacBook' })
    const base = input({ taskKind: 'data', prompt: 'Werte die CSV aus' })
    expect(resolve([r], { ...base, device: 'macbook', folder: '/Users/m/daten/2026' }).harness).toBe('codex')
    expect(resolve([r], { ...base, device: 'iMac', folder: '/Users/m/daten' }).harness).toBe('claude-code')
    expect(resolve([r], { ...base, device: 'MacBook', folder: '/Users/m/datenbank' }).harness).toBe('claude-code')
    const repoRule = rule({ taskKind: 'code', harness: 'codex', match: { repo: 'leitstand' } })
    expect(resolve([repoRule], input({ taskKind: 'code', repo: 'Leitstand' })).harness).toBe('codex')
    expect(resolve([repoRule], input({ taskKind: 'code', repo: 'anderes' })).harness).toBe('claude-code')
    const lang = rule({ taskKind: 'writing', harness: 'gemini', match: { language: 'en' } })
    expect(resolve([lang], input({ taskKind: 'writing', language: 'EN' })).harness).toBe('gemini')
    expect(resolve([lang], input({ taskKind: 'writing' })).harness).toBe('claude-code')
  })

  it('keywords only match at word start', () => {
    const r = rule({ taskKind: 'research', harness: 'gemini', match: { keywords: ['preis'] } })
    expect(resolve([r], input({ prompt: 'Recherchiere Preise für Server' })).harness).toBe('gemini')
    expect(resolve([r], input({ prompt: 'Recherchiere Kaufpreise' })).harness).toBe('claude-code')
  })
})

describe('router: validity and confidence', () => {
  it('disabled rules are ignored', () => {
    const r = rule({ taskKind: 'research', harness: 'gemini', enabled: false })
    expect(resolve([r], input()).harness).toBe('claude-code')
  })

  it('learned rules below 0.4 are ignored, from 0.4 on they apply', () => {
    const weak = rule({ taskKind: 'research', harness: 'gemini', source: 'detected', confidence: 0.39 })
    expect(resolve([weak], input()).harness).toBe('claude-code')
    const ok = rule({ taskKind: 'research', harness: 'gemini', source: 'detected', confidence: 0.4 })
    const r = resolve([ok], input())
    expect(r.harness).toBe('gemini')
    expect(r.reason).toBe('Gemini CLI gewählt, weil Regel ‚Recherche‘ (erkannt, Sicherheit 40 %, neu)')
  })

  it('rules by you apply regardless of confidence', () => {
    const r = rule({ taskKind: 'research', harness: 'gemini', source: 'user', confidence: 0.1 })
    expect(resolve([r], input()).harness).toBe('gemini')
  })

  it('weak project rule falls through to the global rule', () => {
    const weak = rule({ taskKind: 'research', harness: 'codex', source: 'detected', confidence: 0.2 })
    const g = rule({ taskKind: 'research', harness: 'gemini', projectId: null })
    expect(resolve([weak, g], input()).harness).toBe('gemini')
  })
})

describe('router: reason texts', () => {
  it('exactly in the style of the plan', () => {
    const r = rule({ taskKind: 'data', harness: 'codex', label: 'Daten auf dem MacBook', appliedCount: 14 })
    const res = resolve([r], input({ taskKind: 'data', prompt: 'x' }))
    expect(res.reason).toBe('Codex gewählt, weil Regel ‚Daten auf dem MacBook‘ (von dir, 14× angewendet)')
    expect(res).toMatchObject({ harness: 'codex', ruleId: r.id, fallbackUsed: false })
  })

  it('model and effort of the rule are taken over', () => {
    const r = rule({ taskKind: 'code', harness: 'codex', model: 'gpt-5-codex', effort: 'high', fallback: ['claude-code'] })
    expect(resolve([r], input({ taskKind: 'code' }))).toMatchObject({ model: 'gpt-5-codex', effort: 'high', fallback: ['claude-code'] })
  })
})

describe('router: fallback', () => {
  const r = () => rule({ taskKind: 'data', harness: 'codex', fallback: ['gemini', 'claude-code'], label: 'Daten auf dem MacBook', appliedCount: 3, model: 'gpt-5' })

  it('first harness not logged in → next one from the rule', () => {
    const av: HarnessAvailability = { codex: { available: false, reason: 'not_logged_in' } }
    const res = resolve([r()], input({ taskKind: 'data' }), av)
    expect(res).toMatchObject({ harness: 'gemini', fallbackUsed: true, model: null })
    expect(res.reason).toBe('Gemini CLI gewählt, weil Codex nicht angemeldet ist – Ausweich laut Regel ‚Daten auf dem MacBook‘ (von dir, 3× angewendet)')
    expect(res.fallback).toEqual(['claude-code', 'opencode'])
  })

  it('limit and not installed are skipped', () => {
    const av: HarnessAvailability = { codex: { available: false, reason: 'limit' }, gemini: { available: false, reason: 'not_installed' } }
    const res = resolve([r()], input({ taskKind: 'data' }), av)
    expect(res.harness).toBe('claude-code')
    expect(res.reason).toContain('weil Codex im Limit ist')
  })

  it('rule without its own fallback order uses the default', () => {
    const only = rule({ taskKind: 'research', harness: 'gemini' })
    const res = resolve([only], input(), { gemini: { available: false, reason: 'not_installed' } })
    expect(res.harness).toBe('claude-code')
    expect(res.fallbackUsed).toBe(true)
    expect(res.reason).toBe('Claude Code gewählt, weil Gemini CLI nicht installiert ist – Standard-Ausweich zu Regel ‚Recherche‘ (von dir, neu)')
  })

  it('explicit choice at its limit is still tried (limit may have been lifted)', () => {
    const res = resolve([], input({ explicitHarness: 'claude-code' }), { 'claude-code': { available: false, reason: 'limit' } })
    expect(res).toMatchObject({ harness: 'claude-code', fallbackUsed: false })
    expect(res.reason).toContain('laut letzter Meldung im Limit')
  })

  it('explicit choice unavailable → default order', () => {
    const res = resolve([], input({ explicitHarness: 'gemini' }), { gemini: { available: false, reason: 'not_logged_in' } })
    expect(res).toMatchObject({ harness: 'claude-code', fallbackUsed: true })
    expect(res.reason).toBe('Claude Code gewählt, weil das vorgegebene Gemini CLI nicht angemeldet ist')
  })

  it('default unavailable → next harness', () => {
    const res = resolve([], input(), { 'claude-code': { available: false, reason: 'limit' } })
    expect(res).toMatchObject({ harness: 'codex', fallbackUsed: true })
    expect(res.reason).toBe('Codex gewählt, weil der Standard Claude Code im Limit ist (keine Regel für Recherche)')
  })

  it('nothing available → stays with the first choice and says so', () => {
    const none: HarnessAvailability = Object.fromEntries(
      (['claude-code', 'codex', 'gemini', 'opencode', 'grok'] as const).map((h) => [h, { available: false, reason: 'not_installed' as const }])
    )
    const res = resolve([r()], input({ taskKind: 'data' }), none)
    expect(res).toMatchObject({ harness: 'codex', fallbackUsed: false, ruleId: expect.any(String) })
    expect(res.reason).toContain('keine andere Harness verfügbar')
    // the reasons of the others are listed, so it is clear why nothing falls back
    const mixed = resolve([r()], input({ taskKind: 'data' }), { ...none, 'claude-code': { available: false, reason: 'limit' } })
    expect(mixed.reason).toContain('(Claude Code im Limit, Gemini CLI nicht installiert, OpenCode nicht installiert, Grok Build nicht installiert)')
  })

  it('availability from HarnessInfo', () => {
    const info = (id: HarnessInfo['id'], status: HarnessInfo['status'], extra: Partial<HarnessInfo> = {}): HarnessInfo => ({
      id,
      label: id,
      installed: status !== 'not_installed',
      binaryPath: null,
      version: null,
      loggedIn: status === 'connected' ? true : null,
      plan: null,
      status,
      detail: null,
      models: [],
      ...extra
    })
    const av = availabilityFromInfos([info('claude-code', 'connected'), info('codex', 'not_logged_in'), info('gemini', 'not_installed'), info('opencode', 'connected')], ['opencode'])
    expect(av['claude-code']?.available).toBe(true)
    expect(av.codex).toMatchObject({ available: false, reason: 'not_logged_in' })
    expect(av.gemini).toMatchObject({ available: false, reason: 'not_installed' })
    expect(av.opencode).toMatchObject({ available: false, reason: 'limit' })
  })
})

describe('classification', () => {
  it.each([
    ['Recherchiere die besten Anbieter für Transaktions-Mails', 'research'],
    ['Research the pricing of competing tools', 'research'],
    ['Behebe den Bug im Login und mach einen Pull Request', 'code'],
    ['Implement the new endpoint for invoices', 'code'],
    ['Mach ein Code Review von PR 42', 'review'],
    ['Schreib einen Blog-Artikel über unseren Launch', 'writing'],
    ['Translate the README into German', 'writing'],
    ['Werte die CSV in meinen Downloads auf dem MacBook aus', 'data'],
    ['Entwirf ein neues Logo und ein Layout für die Startseite', 'design'],
    ['Deploy the app to the VPS with docker', 'ops'],
    ['Rolle das Backend per Docker auf den Server aus', 'ops']
  ])('%s → %s', (prompt, kind) => {
    const c = classifyTask(prompt)
    expect(c.taskKind).toBe(kind)
    expect(c.confidence).toBeGreaterThan(0.4)
  })

  it('no match → other with low confidence', () => {
    expect(classifyTask('Hallo, wie geht es dir?')).toEqual({ taskKind: 'other', confidence: 0.2, matched: [] })
  })

  it('mixed tasks are less certain than unambiguous ones', () => {
    const clear = classifyTask('Recherchiere Quellen und vergleiche Anbieter')
    const mixed = classifyTask('Recherchiere und implementiere den Bugfix')
    expect(clear.confidence).toBeGreaterThan(mixed.confidence)
  })
})

describe('router: workday findings', () => {
  it('negated mention ("keine Tests") does not trigger the keyword rule', () => {
    const rules = [rule({ taskKind: 'code', harness: 'codex', match: { keywords: ['tests'] } })]
    expect(resolve(rules, input({ taskKind: 'code', prompt: 'Lege src/length.js an. Keine Tests, die schreibt ein anderer Thread.' })).harness).toBe('claude-code')
    expect(resolve(rules, input({ taskKind: 'code', prompt: 'Schreib ohne die Tests nur den Code' })).harness).toBe('claude-code')
    expect(resolve(rules, input({ taskKind: 'code', prompt: 'Ergänze Tests für Randfälle' })).harness).toBe('codex')
    expect(resolve(rules, input({ taskKind: 'code', prompt: 'Nicht nur Tests, sondern auch Doku' })).harness).toBe('codex')
  })

  it('explicit harness without model takes model and effort of the rule for exactly this harness', () => {
    const rules = [
      rule({ taskKind: '*', harness: 'claude-code', model: 'haiku' }),
      rule({ taskKind: 'code', harness: 'codex', model: 'gpt-5.6-luna', effort: 'low', match: { keywords: ['tests'] } })
    ]
    const r = resolve(rules, input({ taskKind: 'code', prompt: 'Tests ergänzen', explicitHarness: 'claude-code', ruleModelForExplicit: true }))
    expect(r).toMatchObject({ harness: 'claude-code', model: 'haiku', effort: null })
    // From the UI ("Default"): deliberately the CLI default model
    expect(resolve(rules, input({ explicitHarness: 'claude-code' })).model).toBeNull()
    expect(resolve(rules, input({ explicitHarness: 'claude-code', explicitModel: 'opus', ruleModelForExplicit: true })).model).toBe('opus')
    expect(resolve(rules, input({ explicitHarness: 'gemini', ruleModelForExplicit: true })).model).toBeNull()
  })

  it('with an explicit harness the project rule wins over the global one', () => {
    const rules = [rule({ taskKind: '*', harness: 'codex', model: 'global-m', projectId: null }), rule({ taskKind: '*', harness: 'codex', model: 'projekt-m' })]
    expect(resolve(rules, input({ explicitHarness: 'codex', ruleModelForExplicit: true })).model).toBe('projekt-m')
    expect(resolve([rules[0]], input({ explicitHarness: 'codex', ruleModelForExplicit: true })).model).toBe('global-m')
  })
})
