// Runa (src/main/runa): goal document, answers, times of day; flow with stub adapters: called into the chat, mandate with
// rounds, hand-over without the user's word, heartbeat without a model run, conversation across all projects.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addressesRuna, runaMeta, type RunaMandateInput } from '@shared/api/runa'
import { internal } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { buildCoordinatorHistory, initCoordinator, sendChat, waitForCoordinatorIdle } from '../src/main/coordinator/coordinator'
import { hasTurnOrigin } from '../src/main/coordinator/turn-origin'
import { refreshHarnesses, setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import type { HarnessEvent } from '../src/main/harness/types'
import { setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'
import { parseGoal, readGoal } from '../src/main/runa/goal'
import { fingerprint } from '../src/main/runa/material'
import { languageBlock, parseOverviewAnswer, parseRunaAnswer } from '../src/main/runa/prompt'
import { modelFor, reviewerHarnesses } from '../src/main/runa/run'
import { nextBeat, withinHours } from '../src/main/runa/schedule'
import { acceptGoal, askRuna, brief, handOver, heartbeat, overview, saveSettings, setMandate, setMandateActive, startRuna, stopRunaService, tellRuna } from '../src/main/runa/service'
import { getMandate, listLog } from '../src/main/runa/store'

const answer = (over: Record<string, unknown> = {}) => JSON.stringify({ verdict: 'fine', headline: 'Passt.', text: 'Führt zum Ziel.', objections: [], to_coordinator: '', goal_proposal: '', ...over })
const back = (headline = 'Der Beleg fehlt.') => answer({ verdict: 'back', headline, objections: [{ text: 'Kein Test.', evidence: 'src/a.ts:3' }], to_coordinator: 'Bitte einen Test ergänzen.' })

describe('Runa: pure parts', () => {
  it('recognises "@Runa" as an address, not as part of a word', () => {
    for (const s of ['@Runa passt das?', 'Hey @runa, schau mal', '(@Runa)']) expect(addressesRuna(s), s).toBe(true)
    for (const s of ['Runa passt das?', 'mail@runa.de', '@Runaway']) expect(addressesRuna(s), s).toBe(false)
  })
  it('reads goal and milestones; the empty template is no goal', () => {
    expect(parseGoal('# Zielbild\n\nEin Shop für Kerzen.\n\n## Meilensteine\n- [x] Entwurf\n- [ ] Kasse\n- [ ] …\n')).toEqual({ goal: 'Ein Shop für Kerzen.', milestones: { done: 1, total: 2 } })
    expect(parseGoal('# Zielbild\n\n## Meilensteine\n- [ ] …').goal).toBeNull()
  })
  it('drops objections without evidence, and with them the hand-back', () => {
    const a = parseRunaAnswer(`Hier:\n${answer({ verdict: 'back', objections: [{ text: 'Gefällt mir nicht', evidence: '' }] })}`)!
    expect(a.objections).toEqual([])
    expect(a.verdict).toBe('fine')
    expect(parseRunaAnswer('Einfach nur ein Satz.')).toMatchObject({ verdict: 'fine', text: 'Einfach nur ein Satz.' })
    expect(parseRunaAnswer('{"verdict": "ba')).toBeNull()
    expect(parseRunaAnswer('')).toBeNull()
  })
  it('a withdrawn objection sends nothing back; the done list is read point by point', () => {
    const a = parseRunaAnswer(answer({ verdict: 'back', objections: [{ text: 'Zu klein', evidence: 'So entschieden.', withdrawn: true }], done: [true, 'ja'] }))!
    expect(a).toMatchObject({ verdict: 'fine', objections: [{ withdrawn: true }], met: [true, false] })
  })
  it('only passes tasks on to projects that exist, once each', () => {
    const a = parseOverviewAnswer(JSON.stringify({ headline: 'Ok', text: '', actions: [{ project: 'a', message: 'x' }, { project: 'a', message: 'y' }, { project: 'z', message: 'x' }] }), ['a'])!
    expect(a.actions).toEqual([{ projectId: 'a', message: 'x' }])
  })
  it('keeps to her hours, also over midnight', () => {
    const at = (h: number) => new Date(2026, 5, 10, h, 50)
    expect(withinHours({ fromHour: 8, toHour: 22 }, at(7))).toBe(false)
    expect(withinHours({ fromHour: 8, toHour: 22 }, at(21))).toBe(true)
    expect(withinHours({ fromHour: 20, toHour: 6 }, at(2))).toBe(true)
    expect(nextBeat({ fromHour: 8, toHour: 22, intervalMinutes: 30 }, at(21))).toEqual(new Date(2026, 5, 11, 8, 0))
  })
})

class FakeAdapter implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  runa: string[] = []
  origins: boolean[] = []
  coordinator = 'Mache ich.'
  constructor(readonly id: HarnessAdapter['id']) {}
  async detect() {
    return { id: this.id, label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected' as const, detail: null, models: [] }
  }
  start(input: HarnessRunInput): HarnessRun {
    this.inputs.push(input)
    const isRuna = input.threadId.startsWith('runa:')
    if (!isRuna) this.origins.push(hasTurnOrigin(input.projectId))
    const text = isRuna ? (this.runa.shift() ?? answer()) : this.coordinator
    const q = new AsyncQueue<HarnessEvent>()
    setTimeout(() => {
      q.push({ type: 'result', text })
      q.push({ type: 'exit', code: 0 })
      q.close()
    }, 2)
    return { events: q, stop: async () => q.close() }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(fn: () => boolean, ms = 3000) {
  const t0 = Date.now()
  while (!fn() && Date.now() - t0 < ms) await sleep(5)
  expect(fn()).toBe(true)
}

let claude: FakeAdapter
const OTHERS = ['codex', 'gemini', 'opencode', 'grok'] as const
const runaRuns = () => claude.inputs.filter((i) => i.threadId.startsWith('runa:'))
const coordRuns = () => claude.inputs.filter((i) => !i.threadId.startsWith('runa:'))
const said = (projectId: string) => getRepo().listMessages(projectId, null).filter((m) => runaMeta(m.meta))
const kinds = () => listLog('2000').map((e) => e.kind)

describe('Runa: flow with stub adapters', () => {
  const project = () => {
    const p = getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-runa-p-')) })
    return p
  }
  const mandate = (projectId: string, over: Partial<RunaMandateInput> = {}) =>
    setMandate({ projectId, role: 'review', persona: '', tone: 'clear', goal: 'Ein Shop für Kerzen', done: ['Bestellung geht durch'], rights: 'nudge', maxRounds: 2, ...over })

  // The coordinator only works with its tools
  let srv: RunningMcpServer
  beforeAll(async () => {
    srv = await startMcpServer()
    setMcpEndpointResolver(srv.endpoint)
  })
  afterAll(async () => {
    setMcpEndpointResolver(null)
    await srv.close()
  })
  beforeEach(() => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-runa-')), deviceName: 'test' })
    claude = new FakeAdapter('claude-code')
    setAdapterForTests('claude-code', claude)
    for (const id of OTHERS)
      setAdapterForTests(id, Object.assign(new FakeAdapter(id), { start: () => { throw new Error(`Test: ${id} must not start`) } }))
    initCoordinator()
    startRuna({ afterThreadMs: 5, retryMs: 5, afterReplyMs: 5 })
    saveSettings({ fromHour: 0, toHour: 0 })
  })
  afterEach(() => {
    stopRunaService()
    setAdapterForTests('claude-code', null)
    for (const id of OTHERS) setAdapterForTests(id, null)
  })

  it('called in: knows goal and chat, answers in the chat, changes nothing by herself', async () => {
    const p = project()
    claude.runa.push(back())
    askRuna(p.id, '@Runa führt das zum Ziel?')
    await until(() => said(p.id).length === 1)
    const input = runaRuns()[0]
    expect(input).toMatchObject({ role: 'coordinator', mcp: { url: '', token: '' }, extraMcp: [], resumeSessionId: null })
    expect(input.prompt).toContain('@Runa führt das zum Ziel?')
    expect(input.prompt).toContain('has no goal yet')
    const m = said(p.id)[0]
    expect(m.content).toMatch(/^\*\*Runa:\*\* Der Beleg fehlt\./)
    expect(runaMeta(m.meta)).toMatchObject({ verdict: 'back', handedOver: false, called: true })
    await sleep(30)
    expect(coordRuns()).toHaveLength(0)
    expect(buildCoordinatorHistory(getRepo().listMessages(p.id, null))).toContain('Runa (second opinion, not the user): ')

    // Only the click gives it to the coordinator – as a turn without the user's word
    handOver(m.id)
    await until(() => coordRuns().length === 1)
    expect(coordRuns()[0].prompt).toContain('<runa>')
    expect(coordRuns()[0].prompt).toContain('Bitte einen Test ergänzen.')
    expect(claude.origins).toEqual([false])
    await waitForCoordinatorIdle(p.id)
    // … a message of the user keeps it
    sendChat(p.id, 'Hallo')
    await until(() => coordRuns().length === 2)
    expect(claude.origins).toEqual([false, true])
    await waitForCoordinatorIdle(p.id)
  })

  it('keeps per point of the done list whether it is proven; a new task starts without', async () => {
    const p = project()
    claude.runa.push(answer({ headline: 'Der Test fehlt.', done: [true, false] }))
    mandate(p.id, { done: ['Bestellung geht durch', 'Fehler hat einen Test'] })
    await until(() => getMandate(p.id)!.lastLookAt !== null)
    expect(getMandate(p.id)!.met).toEqual([true, false])
    expect(runaMeta({ runa: { verdict: 'fine', objections: [] } })).not.toHaveProperty('met')
    claude.runa.push(answer())
    expect(mandate(p.id).met).toEqual([])
  })

  it('what she may do on her own is one choice for all projects', () => {
    const p = project()
    mandate(p.id, { rights: undefined })
    expect(getMandate(p.id)!.rights).toBe('nudge')
    saveSettings({ rights: 'watch' })
    expect(getMandate(p.id)!.rights).toBe('watch')
    expect(mandate(p.id, { rights: undefined }).rights).toBe('watch')
  })

  it('model and effort belong to the fixed harness', () => {
    expect(saveSettings({ harness: 'codex', model: ' gpt-5.5 ', effort: 'high' })).toMatchObject({ harness: 'codex', model: 'gpt-5.5', effort: 'high' })
    expect(modelFor('codex', null)).toEqual({ model: 'gpt-5.5', effort: 'high' })
    expect(modelFor('gemini', null)).toEqual({ model: null, effort: null })
    // Other settings leave them alone, another harness does not take them over
    expect(saveSettings({ intervalMinutes: 60 })).toMatchObject({ model: 'gpt-5.5', effort: 'high' })
    expect(saveSettings({ harness: 'gemini' })).toMatchObject({ harness: 'gemini', model: null, effort: null })
    expect(saveSettings({ model: 'x', effort: 'high' })).toMatchObject({ model: 'x', effort: null })
    expect(saveSettings({ harness: null })).toMatchObject({ harness: null, model: null, effort: null })
  })
  it('asks another harness first, and always has the coordinator\'s as fallback', async () => {
    const p = project()
    await refreshHarnesses()
    expect(reviewerHarnesses(p, 'claude-code', null)).toEqual([expect.not.stringMatching('claude-code'), 'claude-code'])
    expect(reviewerHarnesses(p, 'claude-code', 'grok')).toEqual(['grok', 'claude-code'])
    expect(reviewerHarnesses(p, 'claude-code', 'claude-code')).toEqual(['claude-code'])
    // The other ones cannot start in this test: the coordinator's answers
    claude.runa.push(back())
    askRuna(p.id)
    await until(() => said(p.id).length === 1)
    expect(runaMeta(said(p.id)[0].meta)?.harness).toBe('claude-code')
  })

  it('writes in the language of the chat, not of the app', async () => {
    const p = project()
    expect(languageBlock([])).toContain('German')
    expect(languageBlock(['@Runa https://x.de/a', 'does this work?'])).not.toContain('x.de')
    sendChat(p.id, 'Please build me a landing page')
    await waitForCoordinatorIdle(p.id)
    askRuna(p.id)
    await until(() => said(p.id).length === 1)
    askRuna(p.id, '@Runa passt das so?')
    await until(() => said(p.id).length === 2)
    const lang = runaRuns().map((r) => /<language>[\s\S]*<\/language>/.exec(r.prompt)![0])
    expect(lang[0]).toContain('- "Please build me a landing page"')
    expect(lang[1].indexOf('passt das so?')).toBeLessThan(lang[1].indexOf('Please build me'))
    expect(runaRuns()[0].systemContext).not.toContain('German')
  })

  it('suggests a goal; it is only saved on click', async () => {
    const p = project()
    claude.runa.push(answer({ goal_proposal: 'Ein Shop für handgemachte Kerzen.' }))
    askRuna(p.id)
    await until(() => said(p.id).length === 1)
    expect(brief(p.id).goal).toBeNull()
    acceptGoal(said(p.id)[0].id)
    expect(readGoal(p.id).goal).toBe('Ein Shop für handgemachte Kerzen.')
    expect(runaMeta(said(p.id)[0].meta)?.goalSaved).toBe(true)
  })

  it('mandate: hands back until the rounds are used up, then waits; the user writing starts it again', async () => {
    const p = project()
    const seen: unknown[] = []
    internal.on('runa.attention', (a) => seen.push(a))
    claude.runa.push(back('Eins'), back('Zwei'), back('Drei'))
    mandate(p.id)
    await until(() => getMandate(p.id)?.status === 'waiting')
    expect(coordRuns()).toHaveLength(2)
    expect(said(p.id).map((m) => runaMeta(m.meta)?.handedOver)).toEqual([true, true, false])
    expect(claude.origins.every((x) => !x)).toBe(true)
    expect(seen).toHaveLength(1)
    askRuna(p.id, '@Runa weiter')
    expect(getMandate(p.id)).toMatchObject({ status: 'active', round: 0 })
    await until(() => !overview().busy.length)
    internal.removeAllListeners('runa.attention')
  })

  it('watch: reports, but gives the coordinator nothing', async () => {
    const p = project()
    claude.runa.push(back())
    mandate(p.id, { rights: 'watch' })
    await until(() => said(p.id).length === 1)
    await sleep(30)
    expect(coordRuns()).toHaveLength(0)
    expect(getMandate(p.id)?.status).toBe('active')
  })

  it('reached ends the mandate; nothing to object stays out of the chat', async () => {
    const p = project()
    mandate(p.id)
    await until(() => kinds().includes('fine'))
    expect(said(p.id)).toHaveLength(0)
    claude.runa.push(answer({ verdict: 'reached', headline: 'Geschafft.' }))
    setMandateActive(p.id, true)
    await until(() => getMandate(p.id)?.status === 'reached')
    expect(said(p.id)).toHaveLength(1)
  })

  it('finished thread: looks at it; paused or without mandate not', async () => {
    const p = project()
    internal.emit('thread.finished', { projectId: p.id, threadId: 'x', status: 'review' })
    await sleep(30)
    expect(runaRuns()).toHaveLength(0)
    mandate(p.id)
    await until(() => runaRuns().length === 1 && !overview().busy.length)
    internal.emit('thread.finished', { projectId: p.id, threadId: 'x', status: 'review' })
    await until(() => runaRuns().length === 2 && !overview().busy.length)
    setMandateActive(p.id, false)
    internal.emit('thread.finished', { projectId: p.id, threadId: 'x', status: 'review' })
    await sleep(30)
    expect(runaRuns()).toHaveLength(2)
  })

  it('heartbeat: nothing new costs no run; opening a thread is nothing new; the daily limit holds', async () => {
    const p = project()
    const th = getRepo().createThread({ projectId: p.id, title: 'A', harness: 'claude-code' } as never)
    getRepo().updateThread(th.id, { status: 'review', unread: true })
    mandate(p.id)
    await until(() => runaRuns().length === 1 && !overview().busy.length)
    const before = fingerprint(p.id)
    getRepo().updateThread(th.id, { unread: false })
    expect(fingerprint(p.id)).toBe(before)
    heartbeat()
    expect(kinds()[0]).toBe('idle')
    expect(runaRuns()).toHaveLength(1)

    getRepo().updateThread(th.id, { status: 'done' })
    saveSettings({ maxRunsPerDay: 1 })
    heartbeat()
    heartbeat()
    await sleep(20)
    expect(runaRuns()).toHaveLength(1)
    expect(kinds().filter((k) => k === 'limit')).toHaveLength(1)
    // Called by hand always works
    askRuna(p.id)
    await until(() => runaRuns().length === 2)
    await until(() => !overview().busy.length)
  })

  it('a failed run is in the diary, not repeated for the same state', async () => {
    const p = project()
    claude.runa.push('{"verdict": "ba')
    mandate(p.id)
    await until(() => kinds().includes('error'))
    await until(() => !overview().busy.length)
    heartbeat()
    await sleep(20)
    expect(runaRuns()).toHaveLength(1)
  })

  it('conversation across all projects: passes on what the user wants', async () => {
    const p = project()
    claude.runa.push(JSON.stringify({ headline: 'Mache ich.', text: '', actions: [{ project: p.id, message: 'Bitte die Kasse prüfen.' }] }))
    tellRuna('Demo soll die Kasse prüfen')
    expect(() => tellRuna('noch was')).toThrow()
    await until(() => coordRuns().length === 1)
    expect(coordRuns()[0].prompt).toContain('Bitte die Kasse prüfen.')
    expect(said(p.id)[0].content).toBe('**Runa:** Bitte die Kasse prüfen.')
    await until(() => !overview().busy.length)
    const log = overview().log.filter((e) => !e.projectId)
    expect(log.map((e) => e.kind)).toEqual(['answer', 'question'])
    expect(log[0].text).toContain('Demo')
    await waitForCoordinatorIdle(p.id)
  })
})
