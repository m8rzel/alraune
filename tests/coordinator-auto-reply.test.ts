// Koordinator meldet sich von selbst (auto-reply.ts): Bündelung, Drosselung, Abschalter, Schleifenschutz mit
// Fake-Uhr; Ablauf mit Ersatz-Adapter (Thread fertig → eigener Koordinator-Zug mit Kurzmeldung); Werkzeuge
// thread_stop, thread_resume, thread_rename.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { AutoReplyScheduler, autoReplyRunInput, initAutoReply, pickSmallModel, stopAutoReply, type AutoEvent, type AutoReplyDeps } from '../src/main/coordinator/auto-reply'
import { beginTurnOrigin, endTurnOrigin, queueTurnOrigin } from '../src/main/coordinator/turn-origin'
import { routedThreadsOf } from '@shared/thread-routing'
import { pushCoordinatorNote, takeCoordinatorNotes } from '../src/main/coordinator/chat'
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
// Logik mit Fake-Uhr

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
  /** Zeit vorstellen und fällige Timer auslösen; wartet die ausgelösten Züge ab. */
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

describe('Eigene Rückmeldung: Bündelung und Drosselung', () => {
  it('bündelt Ereignisse im Fenster zu einem Zug; je Thread zählt das letzte', async () => {
    const { clock, runs, s } = setup()
    s.push('p', ev('a', 'question', 'Welche Farbe?'))
    await clock.advance(10_000)
    s.push('p', ev('b'))
    s.push('p', ev('a', 'finished', 'Logo fertig'))
    await clock.advance(14_999)
    expect(runs).toHaveLength(0) // Fenster läuft ab dem ersten Ereignis
    await clock.advance(1)
    expect(runs).toHaveLength(1)
    expect(runs[0].map((e) => [e.threadId, e.kind])).toEqual([
      ['b', 'finished'],
      ['a', 'finished']
    ])
    await clock.advance(60_000)
    expect(runs).toHaveLength(1)
  })

  it('Abschalter: aus = kein Zug, auch nicht für schon gesammelte Ereignisse', async () => {
    const { clock, runs, state, s } = setup()
    state.enabled = false
    s.push('p', ev('a'))
    expect(s.pendingCount('p')).toBe(0)
    state.enabled = true
    s.push('p', ev('b'))
    state.enabled = false // zwischen Ereignis und Fenster-Ende abgeschaltet
    await clock.advance(30_000)
    expect(runs).toHaveLength(0)
  })

  it('läuft gerade ein Zug des Nutzers, wartet die Rückmeldung bis danach', async () => {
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

  it('nimmt ein Zug des Nutzers die Hinweise mit, entfällt die Rückmeldung', async () => {
    const { clock, runs, s } = setup()
    s.push('p', ev('a'))
    s.cancel('p', ['a'])
    await clock.advance(60_000)
    expect(runs).toHaveLength(0)
  })

  it('verworfen wird nur, was der Zug mitgenommen hat: andere Threads und offene Fragen (decision_request) bleiben; leere Liste verwirft nichts', async () => {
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

  it('Läufe, die der Nutzer selbst angestoßen hat, lösen keine Rückmeldung aus', async () => {
    const { clock, runs, s } = setup()
    s.push('p', { ...ev('a'), origin: 'user' })
    expect(s.pendingCount('p')).toBe(0)
    s.push('p', { ...ev('b'), origin: 'coordinator' })
    await clock.advance(25_000)
    expect(runs.map((r) => r.map((e) => e.threadId))).toEqual([['b']])
  })

  it('Obergrenze je Stunde: darüber still, nach einer Stunde wieder', async () => {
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
    // Grenze gilt je Projekt
    s.push('q', ev('x'))
    await clock.advance(25_000)
    expect(runs).toHaveLength(5)
  })

  it('erledigte Ereignisse (Frage schon beantwortet) lösen nichts aus', async () => {
    const { clock, runs, s } = setup({ relevant: (_p, e) => e.kind !== 'question' })
    s.push('p', ev('a', 'question'))
    await clock.advance(25_000)
    expect(runs).toHaveLength(0)
  })

  it('Ereignisse während des Zugs bekommen ein eigenes Fenster danach; ein Fehler im Zug bleibt still', async () => {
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
    expect(s.isArmed('p')).toBe(false) // nicht neben dem laufenden Zug
    release()
    await new Promise((r) => setTimeout(r, 0))
    expect(s.isArmed('p')).toBe(true)
    await clock.advance(25_000)
    expect(runs).toHaveLength(2)
    expect(runs[1][0].threadId).toBe('b')
  })
})

// ---------------------------------------------------------------------------------------------
// Ablauf mit Ersatz-Adapter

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
/** Alle anderen Harnesses: Attrappen, die jeden Start ablehnen – nie eine echte CLI im Test */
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

describe('Eigene Rückmeldung im Projekt-Chat (Ersatz-Adapter)', () => {
  it('Thread fertig → ein gebündelter Koordinator-Zug ohne Werkzeuge, mit kleinem Modell, Verweis auf den Thread', async () => {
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
    // Schleifenschutz: keine Leitstand-Werkzeuge, keine Connectors, keine fortgesetzte Sitzung
    expect(input.mcp).toEqual({ url: '', token: '' })
    expect(input.extraMcp).toEqual([])
    expect(input.resumeSessionId).toBeNull()
    expect(input.role).toBe('coordinator')
    // Günstig: kleinstes Modell der Harness; bei Haiku kein Aufwand (ob Haiku --effort annimmt, ist ungeprüft)
    expect(input.model).toBe('haiku')
    expect(input.effort).toBeNull()
    // Kurzer Kontext: nur die Ereignisse und ein knapper Stand
    expect(input.prompt).toContain('<ereignisse>')
    expect(input.prompt).toContain('Thread „Logo entwerfen“ ist fertig: Logo in drei Varianten angelegt.')
    expect(input.prompt).toContain('Thread „Startseite“ ist fertig')
    expect(input.prompt.length).toBeLessThan(2000)

    const msgs = autoMessages(p.id)
    expect(msgs).toHaveLength(1)
    expect(msgs[0].content).toContain('als Nächstes die Farben')
    expect((msgs[0].meta.threadIds as string[]).sort()).toEqual([a.id, b.id].sort())
    expect(getRepo().listEvents({ projectId: p.id, type: 'coordinator.auto' })).toHaveLength(1)

    // Die eigene Antwort löst nichts weiter aus
    await sleep(200)
    expect(autoRuns()).toHaveLength(1)
    expect(autoMessages(p.id)).toHaveLength(1)
  })

  it('Claude Code ohne Leitstand-Endpunkt: auch keine MCP-Server aus der Nutzer-Konfiguration, keine Leitstand-Werkzeuge erlaubt', () => {
    const a = buildClaudeCoordinatorArgs({ ...autoInputStub, mcp: { url: '', token: '' } })
    expect(a).toContain('--strict-mcp-config')
    expect(a).not.toContain('--mcp-config')
    expect(a[a.indexOf('--allowedTools') + 1]).not.toContain('mcp__')
  })

  it('in den Projekteinstellungen abgeschaltet: kein eigener Zug, die Fertig-Meldung bleibt', async () => {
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

  it('Limit oder Ausfall im eigenen Zug: keine Fehlermeldung im Chat', async () => {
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

  it('Frage eines Threads (decision_request) meldet sich; schon beantwortet → still', async () => {
    const p = project()
    const t = getRepo().createThread({ projectId: p.id, title: 'Farben', harness: 'claude-code', status: 'running' } as never)
    claude.scripts.push(finishScript('„Farben“ braucht deine Wahl: hell oder dunkel?'))
    createDecision({ projectId: p.id, threadId: t.id, kind: 'choice', question: 'Hell oder dunkel?', options: [{ id: 'o1', label: 'Hell' }] })
    // Rechte-Anfragen zählen nicht
    createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Bash ausführen?', options: [{ id: 'o1', label: 'Erlauben' }] })
    await until(() => autoMessages(p.id).length > 0)
    expect(autoRuns()).toHaveLength(1)
    expect(autoRuns()[0].prompt).toContain('Thread „Farben“ braucht eine Entscheidung: Hell oder dunkel?')
    expect(autoRuns()[0].prompt).not.toContain('Bash')
  })

  it('ein Zug des Nutzers nimmt die Hinweise mit: keine zusätzliche Rückmeldung', async () => {
    const p = project()
    claude.scripts.push(finishScript('Erledigt.'))
    const t = await startThread({ projectId: p.id, title: 'Aufgabe', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(t.id)
    pushCoordinatorNote(p.id, 'x')
    takeCoordinatorNotes(p.id) // so wie buildTurnPrompt beim Zug des Nutzers
    await sleep(150)
    expect(autoRuns()).toHaveLength(0)
  })

  it('Zug des Nutzers nimmt nur Fertig-Hinweise mit: die offene Frage (decision_request, ohne Hinweis) meldet sich trotzdem', async () => {
    const p = project()
    claude.scripts.push(finishScript('Erledigt.'))
    const a = await startThread({ projectId: p.id, title: 'Fertig', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(a.id)
    const q = getRepo().createThread({ projectId: p.id, title: 'Farben', harness: 'claude-code', status: 'running' } as never)
    createDecision({ projectId: p.id, threadId: q.id, kind: 'choice', question: 'Hell oder dunkel?', options: [{ id: 'o1', label: 'Hell' }] })
    claude.scripts.push(finishScript('„Farben“ braucht deine Wahl.'))
    takeCoordinatorNotes(p.id) // Zug des Nutzers: nimmt „Fertig … ist beendet“ mit, zur Frage gibt es keinen Hinweis
    await until(() => autoMessages(p.id).length > 0)
    expect(autoRuns()).toHaveLength(1)
    expect(autoRuns()[0].prompt).toContain('Thread „Farben“ braucht eine Entscheidung')
    expect(autoRuns()[0].prompt).not.toContain('Thread „Fertig“')
  })

  it('gescheiterter Thread → nach dem Fenster genau eine Rückmeldung mit Verweis', async () => {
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
    expect(autoRuns()).toHaveLength(0) // erst nach dem Fenster
    await until(() => autoMessages(p.id).length > 0)
    await sleep(150)
    expect(autoRuns()).toHaveLength(1)
    expect(autoRuns()[0].prompt).toContain('Thread „Build“ ist fehlgeschlagen')
    const msgs = autoMessages(p.id)
    expect(msgs).toHaveLength(1)
    expect(msgs[0].meta.threadIds).toEqual([t.id])
    expect(msgs[0].meta.threadTitles).toEqual(['Build'])
  })

  it('vom Nutzer direkt gestartet oder zuletzt im Thread angeschrieben: still; vom Koordinator angeschrieben: meldet sich', async () => {
    const p = project()
    claude.scripts.push(finishScript('Erledigt.'))
    const u = await startThread({ projectId: p.id, title: 'Selbst', prompt: 'x', harness: 'claude-code', startedBy: 'user' })
    await waitForThreadIdle(u.id)
    expect(threadRunOrigin(u.id)).toBe('user')
    // Koordinator-Thread, aber der Nutzer schreibt direkt hinein: dieser Lauf gehört ihm
    claude.scripts.push(finishScript('Erledigt.'), finishScript('Nachgebessert.'))
    const c = await startThread({ projectId: p.id, title: 'Vom Koordinator', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await waitForThreadIdle(c.id)
    await until(() => autoMessages(p.id).length > 0) // erster Lauf: Koordinator → Rückmeldung
    const before = autoRuns().length
    await sendToThread(c.id, 'bitte noch kleiner', { from: 'user' })
    await waitForThreadIdle(c.id)
    await sleep(150)
    expect(autoRuns()).toHaveLength(before)
    // Nutzer-Thread, aber der Koordinator schickt einen Folgeauftrag: Rückmeldung
    claude.scripts.push(finishScript('Folgeauftrag erledigt.'), finishScript('„Selbst“: Folgeauftrag erledigt.'))
    await sendToThread(u.id, 'Folgeauftrag', { from: 'coordinator' })
    await waitForThreadIdle(u.id)
    await until(() => autoRuns().length > before)
    expect(autoRuns().at(-1)!.prompt).toContain('Thread „Selbst“ ist fertig')
    expect(autoRuns().at(-1)!.prompt).not.toContain('Vom Koordinator')
  })
})

describe('Modell der eigenen Rückmeldung', () => {
  it('kleine Modelle nur als Wortteil: „gemini“ ist kein „mini“', () => {
    expect(pickSmallModel(['gemini-2.5-pro', 'gemini-2.5-flash'])).toBe('gemini-2.5-flash')
    expect(pickSmallModel(['google/gemini-2.5-pro'])).toBeUndefined()
    expect(pickSmallModel(['google/gemini-2.5-pro', 'google/gemini-2.5-flash'])).toBe('google/gemini-2.5-flash')
    expect(pickSmallModel(['gpt-5.5', 'gpt-5-mini'])).toBe('gpt-5-mini')
    expect(pickSmallModel(['opus', 'sonnet', 'haiku'])).toBe('haiku')
    expect(pickSmallModel(['openai/o4-mini', 'minimax/minimax-m2'])).toBe('openai/o4-mini')
    expect(pickSmallModel(['minimax/minimax-m2'])).toBeUndefined()
  })

  it('Aufwand: Claude Code mit Haiku ohne --effort, andere Harnesses niedrigste Stufe', () => {
    const p = project()
    expect(autoReplyRunInput(p.id, '/tmp', 'claude-code', 'x')).toMatchObject({ model: 'haiku', effort: null })
    expect(autoReplyRunInput(p.id, '/tmp', 'codex', 'x').effort).toBe('low')
    expect(autoReplyRunInput(p.id, '/tmp', 'opencode', 'x').effort).toBe('low')
  })
})

// ---------------------------------------------------------------------------------------------
// Werkzeuge thread_stop, thread_resume, thread_rename

describe('Koordinator-Werkzeuge für Threads', () => {
  const call = async (projectId: string, name: string, args: Record<string, unknown>) => {
    const def = coordinatorToolDefs(projectId).find((d) => d.name === name)!
    return (await def.handler(args as never, {})) as { content: Array<{ text: string }>; isError?: boolean }
  }

  it('thread_stop hält an und schreibt eine ruhige Zeile in den Projekt-Chat; thread_resume setzt fort', async () => {
    const p = project()
    claude.scripts.push([{ type: 'text', text: 'arbeite …' }]) // bleibt offen bis stop()
    const t = await startThread({ projectId: p.id, title: '**Login** reparieren', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await until(() => isThreadActive(t.id))
    const r = await call(p.id, 'thread_stop', { thread_id: t.id, reason: 'läuft in die **falsche** Richtung' })
    expect(r.isError).toBeFalsy()
    expect(getRepo().getThread(t.id)!.status).toBe('stopped')
    const line = getRepo().listMessages(p.id, null).find((m) => m.kind === 'status' && m.meta.stoppedBy === 'coordinator')
    expect(line?.content).toBe('Thread „Login reparieren“ angehalten – läuft in die falsche Richtung')
    // Gestoppt ist keine Meldung wert: kein eigener Zug
    await sleep(120)
    expect(autoRuns()).toHaveLength(0)
    // Noch einmal stoppen: läuft nicht
    expect((await call(p.id, 'thread_stop', { thread_id: t.id })).isError).toBe(true)

    claude.scripts.push(finishScript('weiter gemacht'))
    const before = claude.inputs.length
    const res = await call(p.id, 'thread_resume', { thread_id: t.id, note: 'Nimm den anderen Ansatz' })
    expect(res.content[0].text).toMatch(/läuft wieder/)
    expect(claude.inputs.length).toBe(before + 1)
    expect(claude.inputs.at(-1)!.prompt).toContain('Nimm den anderen Ansatz')
    await waitForThreadIdle(t.id)
  })

  it('thread_resume: nur angehaltene/fehlgeschlagene Threads; ruhige Zeile im Projekt-Chat, Hinweis als Koordinator-Nachricht im Thread, Weitergabe-Vermerk', async () => {
    const p = project()
    claude.scripts.push(finishScript('fertig'))
    const done = await startThread({ projectId: p.id, title: 'Fertig', prompt: 'x', harness: 'claude-code', startedBy: 'user' })
    await waitForThreadIdle(done.id)
    expect(['done', 'review']).toContain(getRepo().getThread(done.id)!.status)
    const refused = await call(p.id, 'thread_resume', { thread_id: done.id, note: 'weiter' })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toMatch(/nicht angehalten.*thread_message/)

    claude.scripts.push([{ type: 'error', message: 'kaputt' }, { type: 'exit', code: 1 }])
    const t = await startThread({ projectId: p.id, title: '**Import**', prompt: 'x', harness: 'claude-code', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    expect(getRepo().getThread(t.id)!.status).toBe('failed')
    // Zug des Nutzers im Projekt-Chat, aus dem heraus der Koordinator fortsetzt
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
    // Fortgesetzt vom Koordinator: dieser Lauf gehört ihm (eigene Rückmeldung möglich)
    expect(threadRunOrigin(t.id)).toBe('coordinator')
  })

  it('thread_message meldet den Zustellstand ehrlich', async () => {
    const p = project()
    claude.scripts.push([{ type: 'text', text: 'arbeite …' }]) // Lauf bleibt offen, Ersatz-Adapter ohne Eingabestrom
    const t = await startThread({ projectId: p.id, title: 'Lang', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await until(() => isThreadActive(t.id))
    await sleep(20)
    const r = await call(p.id, 'thread_message', { thread_id: t.id, text: 'noch was' })
    expect(r.content[0].text).toMatch(/nach dem Ende des Laufs/)
    await call(p.id, 'thread_stop', { thread_id: t.id })
    claude.scripts.push(finishScript('ok'))
    const r2 = await call(p.id, 'thread_message', { thread_id: t.id, text: 'neuer Auftrag' })
    expect(r2.content[0].text).toBe('Nachricht zugestellt.')
    await waitForThreadIdle(t.id)
  })

  it('thread_resume lehnt einen laufenden Thread ab; thread_rename säubert Markdown', async () => {
    const p = project()
    claude.scripts.push([{ type: 'text', text: 'arbeite …' }])
    const t = await startThread({ projectId: p.id, title: 'Alt', prompt: 'x', harness: 'claude-code', startedBy: 'coordinator' })
    await until(() => isThreadActive(t.id))
    expect((await call(p.id, 'thread_resume', { thread_id: t.id })).content[0].text).toMatch(/läuft schon/)
    const r = await call(p.id, 'thread_rename', { thread_id: t.id, title: '  **Neuer** _Titel_ mit `Code` ' })
    expect(r.content[0].text).toBe('Thread umbenannt in „Neuer Titel mit Code“.')
    expect(getRepo().getThread(t.id)!.title).toBe('Neuer Titel mit Code')
    expect((await call(p.id, 'thread_rename', { thread_id: t.id, title: '**  **' })).isError).toBe(true)
    await call(p.id, 'thread_stop', { thread_id: t.id })
  })

  it('fremde Threads und gesperrte Projekte werden abgelehnt', async () => {
    const p = project()
    const other = project()
    const t = getRepo().createThread({ projectId: other.id, title: 'Fremd', harness: 'claude-code', status: 'stopped' } as never)
    for (const name of ['thread_stop', 'thread_resume', 'thread_rename']) {
      const r = await call(p.id, name, { thread_id: t.id, title: 'x' })
      expect(r.isError, name).toBe(true)
      expect(r.content[0].text).toMatch(/gehört nicht zu diesem Projekt/)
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
