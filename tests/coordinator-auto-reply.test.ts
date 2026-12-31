// Coordinator reports on its own (auto-reply.ts): bundling, throttling, kill switch, loop protection with
// fake clock; flow with a stub adapter (thread finished → own coordinator turn with short message); tools
// thread_stop, thread_resume, thread_rename.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { AutoReplyScheduler, autoReplyRunInput, buildDigest, initAutoReply, pickSmallModel, stopAutoReply, type AutoEvent, type AutoReplyDeps } from '../src/main/coordinator/auto-reply'
import { beginTurnOrigin, endTurnOrigin, queueTurnOrigin } from '../src/main/coordinator/turn-origin'
import { withoutCoveredNotices } from '@shared/thread-digest'
import { routedThreadsOf } from '@shared/thread-routing'
import { onCoordinatorNotesTaken, pushCoordinatorNote, takeCoordinatorNotes } from '../src/main/coordinator/chat'
import { initCoordinator } from '../src/main/coordinator/coordinator'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { buildClaudeCoordinatorArgs } from '../src/main/harness/claude-code'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { setNotifyPrefs } from '../src/main/projects/notify-prefs'
import { createDecision } from '../src/main/services/decisions'
import { isThreadActive, sendToThread, startThread, threadRunOrigin, waitForThreadIdle } from '../src/main/threads/manager'

// ---------------------------------------------------------------------------------------------
// Logic with fake clock

class FakeClock {
  t = 0
  timers: Array<{ at: number; fn: () => void; id: number }> = []
  private n = 0
  setTimer = (fn: () => void, ms: number) => {
    const id = ++this.n
    this.timers.push({ at: this.t + ms, fn, id })
    return id
  }
  clearTimer = (id: unknown) => {
    this.timers = this.timers.filter((x) => x.id !== id)
  }
  now = () => this.t
  /** Advance time and fire due timers; waits for the triggered turns. */
  async advance(ms: number) {
    this.t += ms
    for (;;) {
      const due = this.timers.filter((x) => x.at <= this.t).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      this.timers = this.timers.filter((x) => x !== due)
      due.fn()
      await new Promise((r) => setTimeout(r, 0))
    }
    await new Promise((r) => setTimeout(r, 0))
  }
}

const ev = (threadId: string, kind: AutoEvent['kind'] = 'finished', text = 'fertig'): AutoEvent => ({ kind, threadId, title: `T ${threadId}`, text })

function setup(over: Partial<AutoReplyDeps> = {}, opts = { windowMs: 25_000, maxPerHour: 3 }) {
  const clock = new FakeClock()
  const runs: AutoEvent[][] = []
  const state = { enabled: true, busy: false }
  const s = new AutoReplyScheduler(
    {
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      enabled: () => state.enabled,
      busy: () => state.busy,
      relevant: () => true,
      run: async (_p, events) => {
        runs.push(events)
        return true
      },
      ...over
    },
    opts
  )
  return { clock, runs, state, s }
}

describe('Own feedback: bundling and throttling', () => {
  it('bundles events within the window into one turn; per thread the last one counts', async () => {
    const { clock, runs, s } = setup()
    s.push('p', ev('a', 'question', 'Welche Farbe?'))
    await clock.advance(10_000)
    s.push('p', ev('b'))
    s.push('p', ev('a', 'finished', 'Logo fertig'))
    await clock.advance(14_999)
    expect(runs).toHaveLength(0) // window runs from the first event
    await clock.advance(1)
    expect(runs).toHaveLength(1)
    expect(runs[0].map((e) => [e.threadId, e.kind])).toEqual([
      ['b', 'finished'],
      ['a', 'finished']
    ])
    await clock.advance(60_000)
    expect(runs).toHaveLength(1)
  })

  it('kill switch: off = no turn, not even for events already collected', async () => {
    const { clock, runs, state, s } = setup()
    state.enabled = false
    s.push('p', ev('a'))
    expect(s.pendingCount('p')).toBe(0)
    state.enabled = true
    s.push('p', ev('b'))
    state.enabled = false // switched off between event and end of window
    await clock.advance(30_000)
    expect(runs).toHaveLength(0)
  })

  it('if a user turn is currently running, the feedback waits until afterwards', async () => {
    const { clock, runs, state, s } = setup()
    state.busy = true
    s.push('p', ev('a'))
    await clock.advance(25_000)
    expect(runs).toHaveLength(0)
    expect(s.isArmed('p')).toBe(true)
    state.busy = false
    await clock.advance(25_000)
    expect(runs).toHaveLength(1)
  })

  it('if a user turn takes the notes along, the feedback is dropped', async () => {
    const { clock, runs, s } = setup()
    s.push('p', ev('a'))
    s.cancel('p', ['a'])
    await clock.advance(60_000)
    expect(runs).toHaveLength(0)
  })

  it('only what the turn took along is discarded: other threads and open questions (decision_request) stay; an empty list discards nothing', async () => {
    const { clock, runs, s } = setup()
    s.push('p', ev('a'))
    s.push('p', ev('b'))
    s.push('p', { ...ev('c', 'question', 'Hell oder dunkel?'), decisionId: 'dec_1' })
    s.cancel('p', [])
    expect(s.pendingCount('p')).toBe(3)
    s.cancel('p', ['a', 'c'])
    await clock.advance(25_000)
    expect(runs).toHaveLength(1)
    expect(runs[0].map((e) => e.threadId)).toEqual(['b', 'c'])
  })

  it('runs started by the user themselves trigger no feedback', async () => {
    const { clock, runs, s } = setup()
    s.push('p', { ...ev('a'), origin: 'user' })
    expect(s.pendingCount('p')).toBe(0)
    s.push('p', { ...ev('b'), origin: 'coordinator' })
    await clock.advance(25_000)
    expect(runs.map((r) => r.map((e) => e.threadId))).toEqual([['b']])
  })

  it('upper limit per hour: silent above it, again after one hour', async () => {
    const { clock, runs, s } = setup()
    for (let i = 0; i < 5; i++) {
      s.push('p', ev(`t${i}`))
      await clock.advance(25_000)
    }
    expect(runs).toHaveLength(3)
    await clock.advance(3_600_000)
    s.push('p', ev('spaet'))
    await clock.advance(25_000)
    expect(runs).toHaveLength(4)
    // limit applies per project
    s.push('q', ev('x'))
    await clock.advance(25_000)
    expect(runs).toHaveLength(5)
  })

  it('settled events (question already answered) trigger nothing', async () => {
    const { clock, runs, s } = setup({ relevant: (_p, e) => e.kind !== 'question' })
    s.push('p', ev('a', 'question'))
    await clock.advance(25_000)
    expect(runs).toHaveLength(0)
  })

  it('events during the turn get their own window afterwards; an error in the turn stays silent', async () => {
    let release: () => void = () => undefined
    const runs: AutoEvent[][] = []
    const { clock, s } = setup({
      run: async (_p, events) => {
        runs.push(events)
        if (runs.length === 1) await new Promise<void>((r) => (release = r))
        if (runs.length === 2) throw new Error('offline')
        return true
      }
    })
    s.push('p', ev('a'))
    await clock.advance(25_000)
    expect(runs).toHaveLength(1)
    s.push('p', ev('b'))
    expect(s.isArmed('p')).toBe(false) // not next to the running turn
    release()
    await new Promise((r) => setTimeout(r, 0))
    expect(s.isArmed('p')).toBe(true)
    await clock.advance(25_000)
    expect(runs).toHaveLength(2)
    expect(runs[1][0].threadId).toBe('b')
  })
})

// ---------------------------------------------------------------------------------------------
// Flow with stub adapter

class FakeAdapter implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  scripts: HarnessEvent[][] = []
  constructor(readonly id: HarnessAdapter['id']) {}
  async detect() {
    return { id: this.id, label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected' as const, detail: null, models: [] }
  }
  start(input: HarnessRunInput): HarnessRun {
    this.inputs.push(input)
    const script = this.scripts.shift() ?? [{ type: 'result', text: 'ok' }, { type: 'exit', code: 0 }]
    const q = new AsyncQueue<HarnessEvent>()
    void (async () => {
      for (const e of script) {
        await new Promise((r) => setTimeout(r, 2))
        q.push(e)
      }
      if (script.some((e) => e.type === 'exit')) q.close()
    })()
    return {
      events: q,
      stop: async () => {
        q.push({ type: 'exit', code: null })
        q.close()
      }
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(fn: () => boolean, ms = 3000) {
  const t0 = Date.now()
  while (!fn() && Date.now() - t0 < ms) await sleep(10)
}

let claude: FakeAdapter
/** All other harnesses: dummies that reject every start – never a real CLI in the test */
const OTHERS = ['codex', 'gemini', 'opencode', 'grok'] as const
const autoRuns = () => claude.inputs.filter((i) => i.threadId.startsWith('coordinator-auto:'))
const autoMessages = (projectId: string) => getRepo().listMessages(projectId, null).filter((m) => m.role === 'coordinator' && m.meta.auto)

beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-auto-')), deviceName: 'test' })
  claude = new FakeAdapter('claude-code')
  setAdapterForTests('claude-code', claude)
  for (const id of OTHERS)
    setAdapterForTests(id, Object.assign(new FakeAdapter(id), { start: () => { throw new Error(`Test: ${id} darf nicht starten`) } }))
  initCoordinator()
  initAutoReply({ windowMs: 40, maxPerHour: 6 })
})
afterEach(() => {
  stopAutoReply()
  setAdapterForTests('claude-code', null)
  for (const id of OTHERS) setAdapterForTests(id, null)
})

const autoInputStub: HarnessRunInput = { threadId: 'coordinator-auto:p', projectId: 'p', role: 'coordinator', location: { kind: 'local', cwd: '/tmp' }, prompt: 'x', systemContext: 'R', mcp: { url: '', token: '' }, extraMcp: [] }
const project = () => getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-auto-p-')) })
const finishScript = (text: string): HarnessEvent[] => [
  { type: 'text', text },
  { type: 'result', text },
  { type: 'exit', code: 0 }
]

describe('Own feedback in the project chat (stub adapter)', () => {
  it('thread finished → one bundled coordinator turn without tools, with a small model, reference to the thread', async () => {
    const p = project()
    claude.scripts.push(finishScript('Logo in drei Varianten angelegt.'), finishScript('Seite steht.'))
    claude.scripts.push(finishScript('„Logo“ und „Startseite“ sind fertig – als Nächstes die Farben abstimmen.'))
    const a = await startThread({ projectId: p.id, title: '**Logo** entwerfen', prompt: 'Logo', harness: 'claude-code', startedBy: 'coordinator' })
    const b = await startThread({ projectId: p.id, title: 'Startseite', prompt: 'Seite', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(a.id)
    await waitForThreadIdle(b.id)
    await until(() => autoMessages(p.id).length > 0)

    expect(autoRuns()).toHaveLength(1)
    const input = autoRuns()[0]
    // loop protection: no Alraune tools, no connectors, no resumed session
    expect(input.mcp).toEqual({ url: '', token: '' })
    expect(input.extraMcp).toEqual([])
    expect(input.resumeSessionId).toBeNull()
    expect(input.role).toBe('coordinator')
    // cheap: smallest model of the harness; with Haiku no effort (whether Haiku accepts --effort is unverified)
    expect(input.model).toBe('haiku')
    expect(input.effort).toBeNull()
    // short context: only the events and a brief status
    expect(input.prompt).toContain('<events>')
    expect(input.prompt).toContain('Thread "Logo entwerfen" is done: Logo in drei Varianten angelegt.')
    expect(input.prompt).toContain('Thread "Startseite" is done')
    expect(input.prompt.length).toBeLessThan(2000)

    const msgs = autoMessages(p.id)
    expect(msgs).toHaveLength(1)
    expect(msgs[0].content).toContain('als Nächstes die Farben')
    expect((msgs[0].meta.threadIds as string[]).sort()).toEqual([a.id, b.id].sort())
    expect(getRepo().listEvents({ projectId: p.id, type: 'coordinator.auto' })).toHaveLength(1)

    // the own answer triggers nothing further
    await sleep(200)
    expect(autoRuns()).toHaveLength(1)
    expect(autoMessages(p.id)).toHaveLength(1)
  })

  it('a single update keeps the full text of the notice it covers', async () => {
    const p = project()
    const long = `Das Logo steht. ${'Es gibt mehrere Varianten zur Auswahl. '.repeat(10)}\n\nTechnik: 3 Dateien.`
    claude.scripts.push(finishScript(long), finishScript('Das Logo steht in drei Varianten.'))
    const a = await startThread({ projectId: p.id, title: 'Logo', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(a.id)
    await until(() => autoMessages(p.id).length > 0)
    expect(autoMessages(p.id)[0]).toMatchObject({ content: 'Das Logo steht in drei Varianten.', meta: { details: long } })
  })

  it('several threads → grouped update by real status; the notices it contains are covered, plain titles in the text', async () => {
    const p = project()
    claude.scripts.push(finishScript('Logo in drei Varianten angelegt. Mehr Details.\n\nTechnik: 3 Dateien.'), [{ type: 'error', message: 'Modul fehlt' }, { type: 'exit', code: 1 }])
    claude.scripts.push(finishScript('```json\n{"intro":"Das Logo steht, der Build hakt.","updates":[{"event":2,"text":"Es fehlt ein Modul."}],"recommendation":"Ich würde das Modul nachinstallieren."}\n```'))
    const a = await startThread({ projectId: p.id, title: 'Logo', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(a.id)
    const b = await startThread({ projectId: p.id, title: 'Build reparieren', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(b.id)
    const c = getRepo().createThread({ projectId: p.id, title: 'Doku', harness: 'claude-code', status: 'running' } as never)
    await until(() => autoMessages(p.id).length > 0)

    expect(autoRuns()).toHaveLength(1)
    expect(autoRuns()[0].systemContext).toContain('"updates"')
    const m = autoMessages(p.id)[0]
    expect(m.content).toBe(
      'Das Logo steht, der Build hakt.\n\n**Fertig**\n\n- Logo: Logo in drei Varianten angelegt.\n\n**Läuft noch**\n\n- Doku\n\n**Braucht dich**\n\n- Build reparieren: Es fehlt ein Modul.\n\nIch würde das Modul nachinstallieren.'
    )
    expect(m.meta).toMatchObject({ digest: true, threadIds: [a.id, b.id, c.id] })
    const all = getRepo().listMessages(p.id, null)
    expect(m.meta.covers).toHaveLength(2)
    expect(m.meta.details).toMatch(/^\*\*Logo\*\*[\s\S]*Technik: 3 Dateien\.$/)
    expect(withoutCoveredNotices(all).filter((x) => x.role === 'thread')).toHaveLength(0)
    expect(all.filter((x) => x.role === 'thread')).toHaveLength(2)
  })

  it('broken JSON for a grouped update: no message, the notices stay', async () => {
    const p = project()
    claude.scripts.push(finishScript('A.'), finishScript('B.'), finishScript('{"intro": "Halb'))
    for (const title of ['Eins', 'Zwei']) await waitForThreadIdle((await startThread({ projectId: p.id, title, prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })).id)
    await until(() => autoRuns().length > 0)
    await sleep(80)
    expect(autoMessages(p.id)).toHaveLength(0)
  })

  it('single result: if the user wrote while the message was being made, the notice is enough', async () => {
    const p = project()
    claude.scripts.push(finishScript('Erledigt.'), [{ type: 'text', text: 'Alles da.' }])
    const t = await startThread({ projectId: p.id, title: 'Aufgabe', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(t.id)
    const stub = claude.start.bind(claude)
    claude.start = (input) => {
      getRepo().addMessage({ projectId: p.id, threadId: null, role: 'user', content: 'ja' })
      claude.scripts = [finishScript('Alles da.')]
      return stub(input)
    }
    await until(() => autoRuns().length > 0)
    await sleep(80)
    expect(autoMessages(p.id)).toHaveLength(0)
  })

  it('open changes are asked about under "needs you"; if the user wrote in the meantime, nothing is covered', async () => {
    const p = project()
    const dir = getRepo().getProject(p.id)!.path
    const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd })
    git(dir, 'init', '-q', '-b', 'main')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'init')
    claude.scripts.push(finishScript('Seite steht.'))
    // long window: the test builds the update itself
    initAutoReply({ windowMs: 60_000, maxPerHour: 6 })
    const t = await startThread({ projectId: p.id, title: 'Startseite', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(t.id)
    writeFileSync(join(getRepo().getThread(t.id)!.worktreePath!, 'index.html'), 'x')
    getRepo().updateThread(t.id, { status: 'review' })
    const words = { intro: 'Neu.', updates: new Map([[1, 'Seite steht.']]), recommendation: '' }
    const events: AutoEvent[] = [{ kind: 'finished', threadId: t.id, title: 'Startseite', text: 'Seite steht.' }]
    await sleep(5)
    const start = new Date().toISOString()
    const asked = await buildDigest(p.id, events, words, start)
    expect(asked!.content).toBe('Neu.\n\n**Braucht dich**\n\n- Startseite: Seite steht. Soll ich die Änderungen ins Projekt übernehmen?')
    expect(asked!.meta.covers).toHaveLength(1)
    await sleep(5)
    getRepo().addMessage({ projectId: p.id, threadId: null, role: 'user', content: 'ja' })
    const talked = await buildDigest(p.id, events, words, start)
    expect(talked!.content).toContain('**Fertig**')
    expect(talked!.meta.covers).toEqual([])
  })

  it('Claude Code without Alraune endpoint: also no MCP servers from the user configuration, no Alraune tools allowed', () => {
    const a = buildClaudeCoordinatorArgs({ ...autoInputStub, mcp: { url: '', token: '' } })
    expect(a).toContain('--strict-mcp-config')
    expect(a).not.toContain('--mcp-config')
    expect(a[a.indexOf('--allowedTools') + 1]).not.toContain('mcp__')
  })

  it('switched off in the project settings: no own turn, the finished message stays', async () => {
    const p = project()
    setNotifyPrefs(p.id, { coordinatorAuto: false })
    claude.scripts.push(finishScript('Erledigt.'))
    const t = await startThread({ projectId: p.id, title: 'Aufgabe', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(t.id)
    await sleep(200)
    expect(autoRuns()).toHaveLength(0)
    expect(autoMessages(p.id)).toHaveLength(0)
    expect(getRepo().listMessages(p.id, null).some((m) => m.role === 'thread' && m.content.includes('ist fertig'))).toBe(true)
  })

  it('limit or outage in the own turn: no error message in the chat', async () => {
    const p = project()
    claude.scripts.push(finishScript('Erledigt.'), [
      { type: 'limit', message: 'Kontingent erschöpft' },
      { type: 'result', text: 'Kontingent erschöpft', isError: true },
      { type: 'exit', code: 1 }
    ])
    const t = await startThread({ projectId: p.id, title: 'Aufgabe', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(t.id)
    await until(() => autoRuns().length > 0)
    await sleep(100)
    const chat = getRepo().listMessages(p.id, null)
    expect(chat.filter((m) => m.kind === 'error')).toHaveLength(0)
    expect(autoMessages(p.id)).toHaveLength(0)
  })

  it('a thread question (decision_request) reports; already answered → silent', async () => {
    const p = project()
    const t = getRepo().createThread({ projectId: p.id, title: 'Farben', harness: 'claude-code', status: 'running' } as never)
    claude.scripts.push(finishScript('„Farben“ braucht deine Wahl: hell oder dunkel?'))
    createDecision({ projectId: p.id, threadId: t.id, kind: 'choice', question: 'Hell oder dunkel?', options: [{ id: 'o1', label: 'Hell' }] })
    // permission requests do not count
    createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Bash ausführen?', options: [{ id: 'o1', label: 'Erlauben' }] })
    await until(() => autoMessages(p.id).length > 0)
    expect(autoRuns()).toHaveLength(1)
    expect(autoRuns()[0].prompt).toContain('Thread "Farben" needs a decision: Hell oder dunkel?')
    expect(autoRuns()[0].prompt).not.toContain('Bash')
  })

  it('a user turn takes the notes along: no additional feedback', async () => {
    const p = project()
    claude.scripts.push(finishScript('Erledigt.'))
    const t = await startThread({ projectId: p.id, title: 'Aufgabe', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(t.id)
    pushCoordinatorNote(p.id, 'x')
    takeCoordinatorNotes(p.id) // just as buildTurnPrompt does on the user turn
    await sleep(150)
    expect(autoRuns()).toHaveLength(0)
  })

  it('a user turn only takes finished notes along: the open question (decision_request, without a note) still reports', async () => {
    const p = project()
    claude.scripts.push(finishScript('Erledigt.'))
    const a = await startThread({ projectId: p.id, title: 'Fertig', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(a.id)
    const q = getRepo().createThread({ projectId: p.id, title: 'Farben', harness: 'claude-code', status: 'running' } as never)
    createDecision({ projectId: p.id, threadId: q.id, kind: 'choice', question: 'Hell oder dunkel?', options: [{ id: 'o1', label: 'Hell' }] })
    claude.scripts.push(finishScript('„Farben“ braucht deine Wahl.'))
    takeCoordinatorNotes(p.id) // user turn: takes "Fertig … ist beendet" along, there is no note for the question
    await until(() => autoMessages(p.id).length > 0)
    expect(autoRuns()).toHaveLength(1)
    expect(autoRuns()[0].prompt).toContain('Thread "Farben" needs a decision')
    expect(autoRuns()[0].prompt).not.toContain('Thread "Fertig"')
  })

  it('failed thread → exactly one feedback with a reference after the window', async () => {
    const p = project()
    claude.scripts.push(
      [
        { type: 'error', message: 'Build bricht ab: Modul fehlt' },
        { type: 'exit', code: 1 }
      ],
      finishScript('„Build“ ist gescheitert: ein Modul fehlt. Soll ich es nachinstallieren lassen?')
    )
    const t = await startThread({ projectId: p.id, title: 'Build', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(t.id)
    expect(getRepo().getThread(t.id)!.status).toBe('failed')
    expect(autoRuns()).toHaveLength(0) // only after the window
    await until(() => autoMessages(p.id).length > 0)
    await sleep(150)
    expect(autoRuns()).toHaveLength(1)
    expect(autoRuns()[0].prompt).toContain('Thread "Build" has failed')
    const msgs = autoMessages(p.id)
    expect(msgs).toHaveLength(1)
    expect(msgs[0].meta.threadIds).toEqual([t.id])
    expect(msgs[0].meta.threadTitles).toEqual(['Build'])
    // one result, one message: the thread's own notice is covered
    expect(msgs[0].meta.covers).toHaveLength(1)
    expect(withoutCoveredNotices(getRepo().listMessages(p.id, null)).filter((m) => m.role === 'thread')).toHaveLength(0)
  })

  it('started directly by the user or last written to in the thread: silent; written to by the coordinator: reports', async () => {
    const p = project()
    claude.scripts.push(finishScript('Erledigt.'))
    const u = await startThread({ projectId: p.id, title: 'Selbst', prompt: 'x', harness: 'claude-code', startedBy: 'user' })
    await waitForThreadIdle(u.id)
    expect(threadRunOrigin(u.id)).toBe('user')
    // coordinator thread, but the user writes into it directly: this run belongs to them
    claude.scripts.push(finishScript('Erledigt.'), finishScript('Nachgebessert.'))
    const c = await startThread({ projectId: p.id, title: 'Vom Koordinator', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(c.id)
    await until(() => autoMessages(p.id).length > 0) // first run: coordinator → feedback
    const before = autoRuns().length
    await sendToThread(c.id, 'bitte noch kleiner', { from: 'user' })
    await waitForThreadIdle(c.id)
    await sleep(150)
    expect(autoRuns()).toHaveLength(before)
    // user thread, but the coordinator sends a follow-up task: feedback
    claude.scripts.push(finishScript('Folgeauftrag erledigt.'), finishScript('„Selbst“: Folgeauftrag erledigt.'))
    await sendToThread(u.id, 'Folgeauftrag', { from: 'coordinator' })
    await waitForThreadIdle(u.id)
    await until(() => autoRuns().length > before)
    expect(autoRuns().at(-1)!.prompt).toContain('Thread "Selbst" is done')
    expect(autoRuns().at(-1)!.prompt).not.toContain('Vom Koordinator')
  })
})

describe('Model of the own feedback', () => {
  it('small models only as a word part: "gemini" is not "mini"', () => {
    expect(pickSmallModel(['gemini-2.5-pro', 'gemini-2.5-flash'])).toBe('gemini-2.5-flash')
    expect(pickSmallModel(['google/gemini-2.5-pro'])).toBeUndefined()
    expect(pickSmallModel(['google/gemini-2.5-pro', 'google/gemini-2.5-flash'])).toBe('google/gemini-2.5-flash')
    expect(pickSmallModel(['gpt-5.5', 'gpt-5-mini'])).toBe('gpt-5-mini')
    expect(pickSmallModel(['opus', 'sonnet', 'haiku'])).toBe('haiku')
    expect(pickSmallModel(['openai/o4-mini', 'minimax/minimax-m2'])).toBe('openai/o4-mini')
    expect(pickSmallModel(['minimax/minimax-m2'])).toBeUndefined()
  })

  it('effort: Claude Code with Haiku without --effort, other harnesses lowest level', () => {
    const p = project()
    expect(autoReplyRunInput(p.id, '/tmp', 'claude-code', 'x')).toMatchObject({ model: 'haiku', effort: null })
    expect(autoReplyRunInput(p.id, '/tmp', 'codex', 'x').effort).toBe('low')
    expect(autoReplyRunInput(p.id, '/tmp', 'opencode', 'x').effort).toBe('low')
  })
})

// ---------------------------------------------------------------------------------------------
// Tools thread_stop, thread_resume, thread_rename

describe('Work folder and stale updates', () => {
  it('thread whose folder is gone continues in the restored one; a failed run names the reason as its step', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-auto-gone-'))
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir })
    git('init', '-q')
    git('commit', '-q', '--allow-empty', '-m', 'init')
    const p = getRepo().createProject({ name: 'Weg', path: dir })
    claude.scripts.push(finishScript('fertig'))
    const t = await startThread({ projectId: p.id, title: 'Etappe', prompt: 'x', harness: 'claude-code', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    const path = getRepo().getThread(t.id)!.worktreePath!
    git('worktree', 'remove', path)
    expect(existsSync(path)).toBe(false)
    claude.scripts.push([{ type: 'error', message: 'Modul fehlt' }, { type: 'exit', code: 1 }])
    await sendToThread(t.id, 'weiter', { from: 'user' })
    await waitForThreadIdle(t.id)
    expect(existsSync(path)).toBe(true)
    expect(claude.inputs.at(-1)!.location.cwd).toBe(path)
    expect(getRepo().getThread(t.id)).toMatchObject({ status: 'failed', stepText: 'Modul fehlt' })
  })

  it('the coordinator saw the failed thread itself: no own feedback afterwards; raw commands stay out of the update', async () => {
    const { clock, runs, state, s } = setup()
    state.busy = true
    s.push('p', ev('a', 'failed'))
    s.cancel('p', ['a'])
    state.busy = false
    await clock.advance(25_000)
    expect(runs).toHaveLength(0)

    const p = project()
    const seen: string[] = []
    const off = onCoordinatorNotesTaken((_p, taken) => seen.push(...taken.filter((n) => n.finished).map((n) => n.threadId!)))
    const failed = getRepo().createThread({ projectId: p.id, title: 'A', harness: 'claude-code', status: 'failed' } as never)
    const busy = getRepo().createThread({ projectId: p.id, title: 'B', harness: 'claude-code', status: 'running', stepText: 'Führt „cd x; grep y“ aus' } as never)
    getRepo().updateThread(busy.id, { stepText: 'Führt „cd x; grep y“ aus' })
    await coordinatorToolDefs(p.id).find((d) => d.name === 'thread_list')!.handler({} as never, {})
    off()
    expect(seen).toEqual([failed.id])
    const d = await buildDigest(p.id, [ev(failed.id, 'failed')], { intro: 'I', updates: new Map([[1, 'kaputt']]), recommendation: '' }, new Date().toISOString())
    expect(d!.content).toContain('- B')
    expect(d!.content).not.toContain('grep')
  })
})

describe('Coordinator tools for threads', () => {
  const call = async (projectId: string, name: string, args: Record<string, unknown>) => {
    const def = coordinatorToolDefs(projectId).find((d) => d.name === name)!
    return (await def.handler(args as never, {})) as { content: Array<{ text: string }>; isError?: boolean }
  }

  it('thread_stop stops and writes a quiet line into the project chat; thread_resume continues', async () => {
    const p = project()
    claude.scripts.push([{ type: 'text', text: 'arbeite …' }]) // stays open until stop()
    const t = await startThread({ projectId: p.id, title: '**Login** reparieren', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await until(() => isThreadActive(t.id))
    const r = await call(p.id, 'thread_stop', { thread_id: t.id, reason: 'läuft in die **falsche** Richtung' })
    expect(r.isError).toBeFalsy()
    expect(getRepo().getThread(t.id)!.status).toBe('stopped')
    const line = getRepo().listMessages(p.id, null).find((m) => m.kind === 'status' && m.meta.stoppedBy === 'coordinator')
    expect(line?.content).toBe('Thread „Login reparieren“ angehalten – läuft in die falsche Richtung')
    // stopped is not worth a message: no own turn
    await sleep(120)
    expect(autoRuns()).toHaveLength(0)
    // stop again: not running
    expect((await call(p.id, 'thread_stop', { thread_id: t.id })).isError).toBe(true)

    claude.scripts.push(finishScript('weiter gemacht'))
    const before = claude.inputs.length
    const res = await call(p.id, 'thread_resume', { thread_id: t.id, note: 'Nimm den anderen Ansatz' })
    expect(res.content[0].text).toMatch(/is running again/)
    expect(claude.inputs.length).toBe(before + 1)
    expect(claude.inputs.at(-1)!.prompt).toContain('Nimm den anderen Ansatz')
    await waitForThreadIdle(t.id)
  })

  it('thread_resume: only stopped/failed threads; quiet line in the project chat, note as coordinator message in the thread, handoff note', async () => {
    const p = project()
    claude.scripts.push(finishScript('fertig'))
    const done = await startThread({ projectId: p.id, title: 'Fertig', prompt: 'x', harness: 'claude-code', startedBy: 'user' })
    await waitForThreadIdle(done.id)
    expect(['done', 'review']).toContain(getRepo().getThread(done.id)!.status)
    const refused = await call(p.id, 'thread_resume', { thread_id: done.id, note: 'weiter' })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toMatch(/not stopped.*thread_message/)

    claude.scripts.push([{ type: 'error', message: 'kaputt' }, { type: 'exit', code: 1 }])
    const t = await startThread({ projectId: p.id, title: '**Import**', prompt: 'x', harness: 'claude-code', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    expect(getRepo().getThread(t.id)!.status).toBe('failed')
    // user turn in the project chat, from which the coordinator continues
    const userMsg = getRepo().addMessage({ projectId: p.id, threadId: null, role: 'user', content: 'Mach beim Import weiter, aber ohne die alte Tabelle' })
    queueTurnOrigin(p.id, userMsg.id)
    beginTurnOrigin(p.id)
    claude.scripts.push(finishScript('weiter gemacht'))
    const r = await call(p.id, 'thread_resume', { thread_id: t.id, note: 'Ohne die alte Tabelle' })
    endTurnOrigin(p.id)
    expect(r.isError).toBeFalsy()
    await waitForThreadIdle(t.id)
    const line = getRepo().listMessages(p.id, null).find((m) => m.kind === 'status' && m.meta.resumedBy === 'coordinator')
    expect(line?.content).toBe('Thread „Import“ fortgesetzt')
    expect(routedThreadsOf(getRepo().getMessage(userMsg.id)!.meta)).toEqual([expect.objectContaining({ threadId: t.id, action: 'messaged' })])
    const inThread = getRepo().listMessages(p.id, t.id)
    expect(inThread.some((m) => m.role === 'coordinator' && m.kind === 'text' && m.content === 'Ohne die alte Tabelle')).toBe(true)
    expect(inThread.some((m) => m.kind === 'status' && m.meta.resumedBy === 'coordinator')).toBe(true)
    // continued by the coordinator: this run belongs to it (own feedback possible)
    expect(threadRunOrigin(t.id)).toBe('coordinator')
  })

  it('thread_message reports the delivery status honestly', async () => {
    const p = project()
    claude.scripts.push([{ type: 'text', text: 'arbeite …' }]) // run stays open, stub adapter without input stream
    const t = await startThread({ projectId: p.id, title: 'Lang', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await until(() => isThreadActive(t.id))
    await sleep(20)
    const r = await call(p.id, 'thread_message', { thread_id: t.id, text: 'noch was' })
    expect(r.content[0].text).toMatch(/after the run ends/)
    await call(p.id, 'thread_stop', { thread_id: t.id })
    claude.scripts.push(finishScript('ok'))
    const r2 = await call(p.id, 'thread_message', { thread_id: t.id, text: 'neuer Auftrag' })
    expect(r2.content[0].text).toBe('Message delivered.')
    await waitForThreadIdle(t.id)
  })

  it('thread_resume rejects a running thread; thread_rename cleans up Markdown', async () => {
    const p = project()
    claude.scripts.push([{ type: 'text', text: 'arbeite …' }])
    const t = await startThread({ projectId: p.id, title: 'Alt', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await until(() => isThreadActive(t.id))
    expect((await call(p.id, 'thread_resume', { thread_id: t.id })).content[0].text).toMatch(/already running/)
    const r = await call(p.id, 'thread_rename', { thread_id: t.id, title: '  **Neuer** _Titel_ mit `Code` ' })
    expect(r.content[0].text).toBe('Thread renamed to "Neuer Titel mit Code".')
    expect(getRepo().getThread(t.id)!.title).toBe('Neuer Titel mit Code')
    expect((await call(p.id, 'thread_rename', { thread_id: t.id, title: '**  **' })).isError).toBe(true)
    await call(p.id, 'thread_stop', { thread_id: t.id })
  })

  it('foreign threads and blocked projects are rejected', async () => {
    const p = project()
    const other = project()
    const t = getRepo().createThread({ projectId: other.id, title: 'Fremd', harness: 'claude-code', status: 'stopped' } as never)
    for (const name of ['thread_stop', 'thread_resume', 'thread_rename']) {
      const r = await call(p.id, name, { thread_id: t.id, title: 'x' })
      expect(r.isError, name).toBe(true)
      expect(r.content[0].text).toMatch(/does not belong to this project/)
    }
    getRepo().updateProject(other.id, { lockedByDevice: 'Mac mini' })
    for (const name of ['thread_stop', 'thread_resume', 'thread_rename']) {
      const r = await call(other.id, name, { thread_id: t.id, title: 'Neu' })
      expect(r.isError, name).toBe(true)
      expect(r.content[0].text).toMatch(/Mac mini/)
    }
    expect(getRepo().getThread(t.id)!.title).toBe('Fremd')
  })
})
