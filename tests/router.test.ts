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

describe('Router: Grok nur ausdrücklich', () => {
  it('Grok (ohne Leitstand-Werkzeuge) ist nie Standard oder automatischer Ausweich', () => {
    expect(resolve([], input()).fallback).not.toContain('grok')
  })
})

describe('Router: Vorrang', () => {
  it('ohne Regeln → Standard Claude Code', () => {
    const r = resolve([], input())
    expect(r).toMatchObject({ harness: 'claude-code', ruleId: null, fallbackUsed: false, taskKind: 'research' })
    expect(r.reason).toBe('Claude Code gewählt (Standard, keine Regel für Recherche)')
    expect(r.fallback).toEqual(['codex', 'gemini', 'opencode'])
  })

  it('ausdrückliche Vorgabe schlägt jede Regel', () => {
    const rules = [rule({ taskKind: 'research', harness: 'gemini' })]
    const r = resolve(rules, input({ explicitHarness: 'codex', explicitModel: 'gpt-5' }))
    expect(r).toMatchObject({ harness: 'codex', model: 'gpt-5', ruleId: null, fallbackUsed: false })
    expect(r.reason).toBe('Codex gewählt, weil ausdrücklich in diesem Auftrag vorgegeben')
  })

  it('Projektregel vor globaler Regel', () => {
    const g = rule({ taskKind: 'research', harness: 'opencode', projectId: null })
    const p = rule({ taskKind: 'research', harness: 'gemini' })
    expect(resolve([g, p], input()).ruleId).toBe(p.id)
  })

  it('globale Regel, wenn das Projekt keine passende hat', () => {
    const g = rule({ taskKind: 'research', harness: 'gemini', projectId: null })
    const other = rule({ taskKind: 'code', harness: 'codex' })
    const r = resolve([other, g], input())
    expect(r.harness).toBe('gemini')
    expect(r.reason).toBe('Gemini CLI gewählt, weil Regel ‚Recherche‘ (von dir, alle Projekte, neu)')
  })

  it('Regeln anderer Projekte zählen nicht', () => {
    const r = resolve([rule({ taskKind: 'research', harness: 'gemini', projectId: 'p2' })], input())
    expect(r.harness).toBe('claude-code')
  })

  it('genauere Regel (Stichwort) vor allgemeiner', () => {
    const general = rule({ taskKind: 'research', harness: 'gemini' })
    const kw = rule({ taskKind: 'research', harness: 'opencode', match: { keywords: ['anbieter'] } })
    expect(resolve([general, kw], input()).harness).toBe('opencode')
    expect(resolve([general, kw], input({ prompt: 'Recherchiere Preise' })).harness).toBe('gemini')
  })

  it('Regel mit taskKind * passt auf jede Aufgabenart, aber nach genaueren', () => {
    const any = rule({ taskKind: '*', harness: 'opencode' })
    expect(resolve([any], input({ taskKind: 'writing' })).harness).toBe('opencode')
    const exact = rule({ taskKind: 'writing', harness: 'gemini' })
    expect(resolve([any, exact], input({ taskKind: 'writing' })).harness).toBe('gemini')
  })

  it('bei gleicher Genauigkeit: von dir vor erkannt', () => {
    const det = rule({ taskKind: 'research', harness: 'codex', source: 'detected', confidence: 0.9 })
    const usr = rule({ taskKind: 'research', harness: 'gemini' })
    expect(resolve([det, usr], input()).harness).toBe('gemini')
  })
})

describe('Router: Merkmale', () => {
  it('repo, folder, device, language müssen passen, wenn gesetzt', () => {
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

  it('Stichwörter passen nur am Wortanfang', () => {
    const r = rule({ taskKind: 'research', harness: 'gemini', match: { keywords: ['preis'] } })
    expect(resolve([r], input({ prompt: 'Recherchiere Preise für Server' })).harness).toBe('gemini')
    expect(resolve([r], input({ prompt: 'Recherchiere Kaufpreise' })).harness).toBe('claude-code')
  })
})

describe('Router: Gültigkeit und Konfidenz', () => {
  it('deaktivierte Regeln werden ignoriert', () => {
    const r = rule({ taskKind: 'research', harness: 'gemini', enabled: false })
    expect(resolve([r], input()).harness).toBe('claude-code')
  })

  it('erkannte Regeln unter 0.4 werden ignoriert, ab 0.4 gelten sie', () => {
    const weak = rule({ taskKind: 'research', harness: 'gemini', source: 'detected', confidence: 0.39 })
    expect(resolve([weak], input()).harness).toBe('claude-code')
    const ok = rule({ taskKind: 'research', harness: 'gemini', source: 'detected', confidence: 0.4 })
    const r = resolve([ok], input())
    expect(r.harness).toBe('gemini')
    expect(r.reason).toBe('Gemini CLI gewählt, weil Regel ‚Recherche‘ (erkannt, Sicherheit 40 %, neu)')
  })

  it('Regeln von dir gelten unabhängig von confidence', () => {
    const r = rule({ taskKind: 'research', harness: 'gemini', source: 'user', confidence: 0.1 })
    expect(resolve([r], input()).harness).toBe('gemini')
  })

  it('schwache Projektregel fällt auf globale Regel durch', () => {
    const weak = rule({ taskKind: 'research', harness: 'codex', source: 'detected', confidence: 0.2 })
    const g = rule({ taskKind: 'research', harness: 'gemini', projectId: null })
    expect(resolve([weak, g], input()).harness).toBe('gemini')
  })
})

describe('Router: Begründungstexte', () => {
  it('genau im Stil des Plans', () => {
    const r = rule({ taskKind: 'data', harness: 'codex', label: 'Daten auf dem MacBook', appliedCount: 14 })
    const res = resolve([r], input({ taskKind: 'data', prompt: 'x' }))
    expect(res.reason).toBe('Codex gewählt, weil Regel ‚Daten auf dem MacBook‘ (von dir, 14× angewendet)')
    expect(res).toMatchObject({ harness: 'codex', ruleId: r.id, fallbackUsed: false })
  })

  it('Modell und Aufwand der Regel werden übernommen', () => {
    const r = rule({ taskKind: 'code', harness: 'codex', model: 'gpt-5-codex', effort: 'high', fallback: ['claude-code'] })
    expect(resolve([r], input({ taskKind: 'code' }))).toMatchObject({ model: 'gpt-5-codex', effort: 'high', fallback: ['claude-code'] })
  })
})

describe('Router: Ausweich', () => {
  const r = () => rule({ taskKind: 'data', harness: 'codex', fallback: ['gemini', 'claude-code'], label: 'Daten auf dem MacBook', appliedCount: 3, model: 'gpt-5' })

  it('erste Harness nicht angemeldet → nächste aus der Regel', () => {
    const av: HarnessAvailability = { codex: { available: false, reason: 'not_logged_in' } }
    const res = resolve([r()], input({ taskKind: 'data' }), av)
    expect(res).toMatchObject({ harness: 'gemini', fallbackUsed: true, model: null })
    expect(res.reason).toBe('Gemini CLI gewählt, weil Codex nicht angemeldet ist – Ausweich laut Regel ‚Daten auf dem MacBook‘ (von dir, 3× angewendet)')
    expect(res.fallback).toEqual(['claude-code', 'opencode'])
  })

  it('Limit und nicht installiert werden übersprungen', () => {
    const av: HarnessAvailability = { codex: { available: false, reason: 'limit' }, gemini: { available: false, reason: 'not_installed' } }
    const res = resolve([r()], input({ taskKind: 'data' }), av)
    expect(res.harness).toBe('claude-code')
    expect(res.reason).toContain('weil Codex im Limit ist')
  })

  it('Regel ohne eigene Ausweich-Reihenfolge nutzt den Standard', () => {
    const only = rule({ taskKind: 'research', harness: 'gemini' })
    const res = resolve([only], input(), { gemini: { available: false, reason: 'not_installed' } })
    expect(res.harness).toBe('claude-code')
    expect(res.fallbackUsed).toBe(true)
    expect(res.reason).toBe('Claude Code gewählt, weil Gemini CLI nicht installiert ist – Standard-Ausweich zu Regel ‚Recherche‘ (von dir, neu)')
  })

  it('ausdrückliche Vorgabe im Limit wird trotzdem versucht (Limit kann aufgehoben sein)', () => {
    const res = resolve([], input({ explicitHarness: 'claude-code' }), { 'claude-code': { available: false, reason: 'limit' } })
    expect(res).toMatchObject({ harness: 'claude-code', fallbackUsed: false })
    expect(res.reason).toContain('laut letzter Meldung im Limit')
  })

  it('ausdrückliche Vorgabe nicht verfügbar → Standard-Reihenfolge', () => {
    const res = resolve([], input({ explicitHarness: 'gemini' }), { gemini: { available: false, reason: 'not_logged_in' } })
    expect(res).toMatchObject({ harness: 'claude-code', fallbackUsed: true })
    expect(res.reason).toBe('Claude Code gewählt, weil das vorgegebene Gemini CLI nicht angemeldet ist')
  })

  it('Standard nicht verfügbar → nächste Harness', () => {
    const res = resolve([], input(), { 'claude-code': { available: false, reason: 'limit' } })
    expect(res).toMatchObject({ harness: 'codex', fallbackUsed: true })
    expect(res.reason).toBe('Codex gewählt, weil der Standard Claude Code im Limit ist (keine Regel für Recherche)')
  })

  it('nichts verfügbar → bleibt bei der ersten Wahl und sagt es', () => {
    const none: HarnessAvailability = Object.fromEntries(
      (['claude-code', 'codex', 'gemini', 'opencode', 'grok'] as const).map((h) => [h, { available: false, reason: 'not_installed' as const }])
    )
    const res = resolve([r()], input({ taskKind: 'data' }), none)
    expect(res).toMatchObject({ harness: 'codex', fallbackUsed: false, ruleId: expect.any(String) })
    expect(res.reason).toContain('keine andere Harness verfügbar')
    // die Gründe der übrigen stehen dabei, damit klar ist, warum nichts ausweicht
    const mixed = resolve([r()], input({ taskKind: 'data' }), { ...none, 'claude-code': { available: false, reason: 'limit' } })
    expect(mixed.reason).toContain('(Claude Code im Limit, Gemini CLI nicht installiert, OpenCode nicht installiert, Grok Build nicht installiert)')
  })

  it('Verfügbarkeit aus HarnessInfo', () => {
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

describe('Klassifizierung', () => {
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

  it('ohne Treffer → other mit geringer Sicherheit', () => {
    expect(classifyTask('Hallo, wie geht es dir?')).toEqual({ taskKind: 'other', confidence: 0.2, matched: [] })
  })

  it('gemischte Aufträge sind weniger sicher als eindeutige', () => {
    const clear = classifyTask('Recherchiere Quellen und vergleiche Anbieter')
    const mixed = classifyTask('Recherchiere und implementiere den Bugfix')
    expect(clear.confidence).toBeGreaterThan(mixed.confidence)
  })
})

describe('Router: Arbeitstag-Funde', () => {
  it('verneinte Erwähnung („keine Tests“) löst die Stichwort-Regel nicht aus', () => {
    const rules = [rule({ taskKind: 'code', harness: 'codex', match: { keywords: ['tests'] } })]
    expect(resolve(rules, input({ taskKind: 'code', prompt: 'Lege src/length.js an. Keine Tests, die schreibt ein anderer Thread.' })).harness).toBe('claude-code')
    expect(resolve(rules, input({ taskKind: 'code', prompt: 'Schreib ohne die Tests nur den Code' })).harness).toBe('claude-code')
    expect(resolve(rules, input({ taskKind: 'code', prompt: 'Ergänze Tests für Randfälle' })).harness).toBe('codex')
    expect(resolve(rules, input({ taskKind: 'code', prompt: 'Nicht nur Tests, sondern auch Doku' })).harness).toBe('codex')
  })

  it('ausdrückliche Harness ohne Modell nimmt Modell und Aufwand der Regel für genau diese Harness', () => {
    const rules = [
      rule({ taskKind: '*', harness: 'claude-code', model: 'haiku' }),
      rule({ taskKind: 'code', harness: 'codex', model: 'gpt-5.6-luna', effort: 'low', match: { keywords: ['tests'] } })
    ]
    const r = resolve(rules, input({ taskKind: 'code', prompt: 'Tests ergänzen', explicitHarness: 'claude-code', ruleModelForExplicit: true }))
    expect(r).toMatchObject({ harness: 'claude-code', model: 'haiku', effort: null })
    // Aus der Oberfläche („Standard“): bewusst das CLI-Standardmodell
    expect(resolve(rules, input({ explicitHarness: 'claude-code' })).model).toBeNull()
    expect(resolve(rules, input({ explicitHarness: 'claude-code', explicitModel: 'opus', ruleModelForExplicit: true })).model).toBe('opus')
    expect(resolve(rules, input({ explicitHarness: 'gemini', ruleModelForExplicit: true })).model).toBeNull()
  })

  it('bei ausdrücklicher Harness gewinnt die Projektregel vor der globalen', () => {
    const rules = [rule({ taskKind: '*', harness: 'codex', model: 'global-m', projectId: null }), rule({ taskKind: '*', harness: 'codex', model: 'projekt-m' })]
    expect(resolve(rules, input({ explicitHarness: 'codex', ruleModelForExplicit: true })).model).toBe('projekt-m')
    expect(resolve([rules[0]], input({ explicitHarness: 'codex', ruleModelForExplicit: true })).model).toBe('global-m')
  })
})
