import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { UiEvent } from '@shared/types'
import { addUiSink } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { clearHarnessLimit, setHarnessInfoProvider } from '../src/main/routing/availability'
import {
  acceptSuggestion,
  deleteRule,
  recordHarnessSwitch,
  recordRoutingDecision,
  recordRoutingFeedback,
  rejectSuggestion,
  resolveRouting,
  saveRule,
  suggestRule
} from '../src/main/routing/service'

let projectId: string
const events: UiEvent[] = []
addUiSink((e) => events.push(e))

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-routing-'))
  initContext({ dataDir: dir, deviceName: 'MacBook' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp/demo' }).id
  setHarnessInfoProvider(() => []) // all available, no real detection in the test
  clearHarnessLimit()
  events.length = 0
})

const thread = (taskKind = 'research', harness: 'claude-code' | 'gemini' | 'codex' = 'claude-code') =>
  getRepo().createThread({ projectId, title: 'T', harness, taskKind })
const types = () => getRepo().listEvents({ projectId, limit: 1000 }).map((e) => e.type)
const chat = () => getRepo().listMessages(projectId, null)

describe('routing service', () => {
  it('resolves with rules from the repo and classifies itself', async () => {
    saveRule({ projectId, taskKind: 'research', harness: 'gemini', label: 'Recherche' })
    const r = await resolveRouting({ projectId, prompt: 'Recherchiere drei Anbieter für Mailversand' })
    expect(r).toMatchObject({ harness: 'gemini', taskKind: 'research', fallbackUsed: false })
    expect(r.reason).toBe('Gemini CLI gewählt, weil Regel ‚Recherche‘ (von dir, neu)')
  })

  it('device from the context counts as a feature', async () => {
    saveRule({ projectId, taskKind: 'data', harness: 'codex', match: { device: 'MacBook' }, label: 'Daten auf dem MacBook' })
    const r = await resolveRouting({ projectId, prompt: 'egal', taskKind: 'data' })
    expect(r.harness).toBe('codex')
  })

  it('uses the provider\'s availability', async () => {
    saveRule({ projectId, taskKind: 'research', harness: 'gemini', fallback: ['codex'] })
    setHarnessInfoProvider(() => [
      { id: 'gemini', label: 'Gemini CLI', installed: true, binaryPath: null, version: null, loggedIn: false, plan: null, status: 'not_logged_in', detail: null, models: [] }
    ])
    const r = await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' })
    expect(r).toMatchObject({ harness: 'codex', fallbackUsed: true })
  })

  it('recordRoutingDecision saves, counts the rule and writes events', async () => {
    const rule = saveRule({ projectId, taskKind: 'research', harness: 'gemini' })
    const t = thread()
    const res = await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' })
    const d = recordRoutingDecision(t.id, projectId, res)!
    expect(d).toMatchObject({ threadId: t.id, harness: 'gemini', ruleId: rule.id, overridden: false })
    expect(getRepo().getRule(rule.id)!.appliedCount).toBe(1)
    expect(types()).toContain('rule.applied')
    expect(types()).not.toContain('fallback.used')
    recordRoutingDecision(t.id, projectId, { ...res, fallbackUsed: true })
    expect(types()).toContain('fallback.used')
    expect(events.some((e) => e.type === 'routing.updated')).toBe(true)
  })

  it('override weakens learned rules by 0.15 and asks below 0.4', async () => {
    const rule = saveRule({ projectId, taskKind: 'research', harness: 'gemini', source: 'detected', confidence: 0.6 })
    const t = thread('research', 'gemini')
    recordRoutingDecision(t.id, projectId, await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' }))
    recordHarnessSwitch(t.id, 'claude-code', 'once')
    let r = getRepo().getRule(rule.id)!
    expect(r.overriddenCount).toBe(1)
    expect(r.confidence).toBeCloseTo(0.45)
    expect(types()).toContain('rule.overridden')
    expect(getRepo().latestRoutingDecision(t.id)).toMatchObject({ harness: 'claude-code', overridden: true })

    const t2 = thread('research', 'gemini')
    recordRoutingDecision(t2.id, projectId, await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' }))
    recordHarnessSwitch(t2.id, 'claude-code', 'once')
    r = getRepo().getRule(rule.id)!
    expect(r.confidence).toBeCloseTo(0.3)
    expect(chat().some((m) => m.kind === 'routing_card' && m.meta.variant === 'weakened')).toBe(true)
    // now the router ignores them
    expect((await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' })).harness).toBe('claude-code')
  })

  it('rules by you lose no confidence on override', async () => {
    const rule = saveRule({ projectId, taskKind: 'research', harness: 'gemini' })
    const t = thread('research', 'gemini')
    recordRoutingDecision(t.id, projectId, await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' }))
    recordHarnessSwitch(t.id, 'codex', 'once')
    expect(getRepo().getRule(rule.id)).toMatchObject({ confidence: 1, overriddenCount: 1 })
  })

  it("switch with mode 'rule' creates a rule by you and shows the card", async () => {
    const t = thread('research')
    recordRoutingDecision(t.id, projectId, await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' }))
    recordHarnessSwitch(t.id, 'gemini', 'rule')
    const rules = getRepo().listRules(projectId)
    expect(rules).toHaveLength(1)
    expect(rules[0]).toMatchObject({ taskKind: 'research', harness: 'gemini', source: 'user', projectId, fallback: ['claude-code'] })
    const card = chat().find((m) => m.kind === 'routing_card')!
    expect(card.content).toBe('Routing gemerkt: Recherche → Gemini CLI')
    expect(card.meta.ruleId).toBe(rules[0].id)
    expect(types()).toEqual(expect.arrayContaining(['rule.created', 'harness.switched']))
    // Routing document in memory
    expect(getRepo().getDocBySlug(projectId, 'routing')!.content).toContain('Recherche → Gemini CLI')
    // second switch of the same kind changes the rule instead of creating a second one
    const t2 = thread('research', 'gemini')
    recordRoutingDecision(t2.id, projectId, await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' }))
    recordHarnessSwitch(t2.id, 'codex', 'rule')
    expect(getRepo().listRules(projectId)).toHaveLength(1)
    expect(getRepo().listRules(projectId)[0].harness).toBe('codex')
    expect(types()).toContain('rule.changed')
  })

  it('3× the same switch → suggestion (not before, not twice)', async () => {
    const sw = async () => {
      const t = thread('research')
      recordRoutingDecision(t.id, projectId, await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' }))
      recordHarnessSwitch(t.id, 'gemini', 'once')
    }
    await sw()
    await sw()
    expect(getRepo().listSuggestions(projectId)).toHaveLength(0)
    await sw()
    const sugg = getRepo().listSuggestions(projectId)
    expect(sugg).toHaveLength(1)
    expect(sugg[0].rule).toMatchObject({ taskKind: 'research', harness: 'gemini', fallback: ['claude-code'] })
    expect(sugg[0].evidence).toContain('3×')
    expect(types()).toContain('suggestion.created')
    const card = chat().find((m) => m.meta.suggestionId === sugg[0].id)!
    expect(card.kind).toBe('routing_card')
    expect(card.content).toMatch(/^Mir ist aufgefallen/)
    await sw()
    expect(getRepo().listSuggestions(projectId, 'all')).toHaveLength(1)
    // other task kind counts separately
    expect(getRepo().listRules(projectId)).toHaveLength(0)
  })

  it('suggestion only becomes a rule after acceptance', async () => {
    const s = suggestRule(projectId, { taskKind: 'review', harness: 'codex', fallback: [], match: {}, model: null, projectId, label: 'Review' }, 'Codex-Reviews wurden 5× übernommen.')
    expect(getRepo().listRules(projectId)).toHaveLength(0)
    expect((await resolveRouting({ projectId, prompt: 'x', taskKind: 'review' })).harness).toBe('claude-code')
    const rule = acceptSuggestion(s.id)
    expect(rule).toMatchObject({ source: 'detected', confidence: 0.7, harness: 'codex', taskKind: 'review', projectId })
    expect(getRepo().getSuggestion(s.id)!.status).toBe('accepted')
    expect(types()).toEqual(expect.arrayContaining(['suggestion.accepted', 'rule.created']))
    const r = await resolveRouting({ projectId, prompt: 'x', taskKind: 'review' })
    expect(r.harness).toBe('codex')
    expect(r.reason).toBe('Codex gewählt, weil Regel ‚Review‘ (erkannt, Sicherheit 70 %, neu)')
    expect(() => acceptSuggestion(s.id)).toThrow()
  })

  it('suggestion with model and effort: both end up in the rule and in the card text', () => {
    const s = suggestRule(projectId, { taskKind: 'writing', harness: 'claude-code', fallback: [], match: {}, model: 'haiku', effort: 'low', projectId, label: 'Texte' }, 'Wunsch des Nutzers.')
    expect(getRepo().listMessages(projectId, null).at(-1)!.content).toContain('Claude Code · haiku · Aufwand low')
    expect(acceptSuggestion(s.id)).toMatchObject({ model: 'haiku', effort: 'low', source: 'detected' })
  })

  it('rejected suggestion does not become a rule and does not come back', async () => {
    const s = suggestRule(projectId, { taskKind: 'research', harness: 'gemini', fallback: [], match: {}, model: null, projectId, label: null }, 'x')
    rejectSuggestion(s.id)
    expect(getRepo().getSuggestion(s.id)!.status).toBe('rejected')
    for (let i = 0; i < 3; i++) {
      const t = thread('research')
      recordRoutingDecision(t.id, projectId, await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' }))
      recordHarnessSwitch(t.id, 'gemini', 'once')
    }
    expect(getRepo().listSuggestions(projectId, 'all')).toHaveLength(1)
    expect(getRepo().listRules(projectId)).toHaveLength(0)
  })

  it('saveRule/deleteRule write events and keep the routing document up to date', () => {
    const r = saveRule({ projectId: null, taskKind: 'code', harness: 'codex', match: { keywords: [' PR ', 'pr'] } })
    expect(r.match.keywords).toEqual(['pr'])
    expect(getRepo().getDocBySlug(projectId, 'routing')!.content).toContain('alle Projekte')
    saveRule({ ...r, enabled: false })
    expect(getRepo().getDocBySlug(projectId, 'routing')!.content).not.toContain('Codex')
    deleteRule(r.id)
    const all = getRepo().listEvents({ limit: 100 }).map((e) => e.type)
    expect(all).toEqual(expect.arrayContaining(['rule.created', 'rule.changed', 'rule.deleted']))
    expect(getRepo().getRule(r.id)).toBeNull()
  })

  it('feedback: success strengthens, rework weakens learned rules; limit blocks the harness', async () => {
    const rule = saveRule({ projectId, taskKind: 'research', harness: 'gemini', source: 'detected', confidence: 0.5 })
    const t = thread('research', 'gemini')
    recordRoutingDecision(t.id, projectId, await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' }))
    recordRoutingFeedback(t.id, 'success')
    expect(getRepo().getRule(rule.id)!.confidence).toBeCloseTo(0.53)
    recordRoutingFeedback(t.id, 'rework')
    expect(getRepo().getRule(rule.id)!.confidence).toBeCloseTo(0.43)
    recordRoutingFeedback(t.id, 'limit', { harness: 'gemini' })
    const r = await resolveRouting({ projectId, prompt: 'x', taskKind: 'research' })
    expect(r).toMatchObject({ harness: 'claude-code', fallbackUsed: true })
    expect(r.reason).toContain('im Limit')
  })
})
