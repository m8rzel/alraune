// Nachrichten an einen laufenden Thread: Zustellung im Eingabestrom (Claude Code), nach dem Werkzeugschritt
// (Unterbrechen + Fortsetzen), am Ende des Zugs; Abbruch, Reihenfolge, Anzeige-Logik. Claude-Adapter gegen die
// Ersatz-Harness (scripts/fake-harness/claude, Szene „steps“) – keine echte CLI.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deliveryLabel, deliveryOf, deliveryPending, nextDelivery } from '@shared/delivery'
import { getRepo, initContext } from '../src/main/context'
import { ClaudeCodeAdapter, ClaudeInputTracker, ClaudeStreamParser, isUnknownStreamOptionError } from '../src/main/harness/claude-code'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput, MidRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { sendToThread, startThread, stopThread, waitForThreadIdle } from '../src/main/threads/manager'

const FAKE_CLAUDE = resolve(__dirname, '../scripts/fake-harness/claude')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('Zeitüberschreitung')
    await sleep(5)
  }
}

/** Steuerbare Attrappe: Events schiebt der Test; optional Eingabestrom (inject) oder 'after_step'. */
class StepAdapter implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  runs: { q: AsyncQueue<HarnessEvent>; injected: string[]; stopped: boolean }[] = []
  /** Eingabestrom offen? (stream-Modus) */
  inputOpen = true
  constructor(
    readonly id: HarnessAdapter['id'],
    readonly midRunInput?: MidRunInput
  ) {}
  async detect() {
    return { id: this.id, label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected' as const, detail: null, models: [] }
  }
  get cur() {
    return this.runs[this.runs.length - 1]
  }
  push(...evs: HarnessEvent[]) {
    for (const e of evs) this.cur.q.push(e)
  }
  finish(text = 'ok') {
    this.push({ type: 'result', text }, { type: 'exit', code: 0 })
    this.cur.q.close()
  }
  start(input: HarnessRunInput): HarnessRun {
    this.inputs.push(input)
    const r = { q: new AsyncQueue<HarnessEvent>(), injected: [] as string[], stopped: false }
    this.runs.push(r)
    return {
      events: r.q,
      stop: async () => {
        r.stopped = true
        r.q.push({ type: 'error', message: 'Abgebrochen von der CLI' })
        r.q.push({ type: 'exit', code: null })
        r.q.close()
      },
      ...(this.midRunInput === 'stream'
        ? {
            inject: (text: string) => {
              if (!this.inputOpen) return false
              r.injected.push(text)
              return true
            }
          }
        : {})
    }
  }
}

let adapter: StepAdapter
beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-deliver-')), deviceName: 'test' })
})
afterEach(() => setAdapterForTests('claude-code', null))

async function startWith(a: StepAdapter, prompt = 'los') {
  adapter = a
  setAdapterForTests('claude-code', a)
  const p = getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-deliver-p-')) })
  const t = await startThread({ projectId: p.id, title: 'Lauf', prompt, harness: 'claude-code', startedBy: 'user' })
  await until(() => a.runs.length === 1)
  return { p, t }
}
const userMsg = (projectId: string, threadId: string, content: string) => getRepo().listMessages(projectId, threadId).find((m) => m.role === 'user' && m.content === content)!
const delivery = (projectId: string, threadId: string, content: string) => deliveryOf(userMsg(projectId, threadId, content).meta)

describe('Zustellung während des Laufs – Thread-Manager', () => {
  it('Eingabestrom: Nachricht geht in den laufenden Prozess, „kommt nach dem Schritt an“ → „zugestellt“ mit Rückmeldung, kein zweiter Lauf', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'stream'))
    adapter.push({ type: 'session', sessionId: 'sess-s' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' }, summary: 'ls' })
    await sendToThread(t.id, 'noch was')
    expect(adapter.cur.injected).toEqual(['noch was'])
    expect(delivery(p.id, t.id, 'noch was')).toBe('step')
    expect(getRepo().getThread(t.id)!.stepText).toBe('Neue Nachricht kommt nach dem laufenden Schritt an')
    adapter.push({ type: 'tool_result', id: 't1', output: 'a' }, { type: 'input_ack' })
    await until(() => delivery(p.id, t.id, 'noch was') === 'delivered')
    adapter.finish('beides erledigt')
    await waitForThreadIdle(t.id)
    expect(adapter.inputs).toHaveLength(1)
    expect(['done', 'review']).toContain(getRepo().getThread(t.id)!.status)
  })

  it('Eingabestrom: mehrere Nachrichten in Reihenfolge, Rückmeldungen der Reihe nach', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'stream'))
    await sendToThread(t.id, 'A')
    await sendToThread(t.id, 'B')
    await sendToThread(t.id, 'C')
    expect(adapter.cur.injected).toEqual(['A', 'B', 'C'])
    adapter.push({ type: 'input_ack' })
    await until(() => delivery(p.id, t.id, 'A') === 'delivered')
    expect([delivery(p.id, t.id, 'B'), delivery(p.id, t.id, 'C')]).toEqual(['step', 'step'])
    adapter.push({ type: 'input_ack' }, { type: 'input_ack' })
    await until(() => delivery(p.id, t.id, 'C') === 'delivered')
    adapter.finish()
    await waitForThreadIdle(t.id)
  })

  it('Eingabestrom zu (nach dem Ergebnis): Lauf wird sofort beendet, Nachricht geht gleich mit dem nächsten Lauf hinein', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'stream'))
    adapter.push({ type: 'session', sessionId: 'sess-e' }, { type: 'result', text: 'eins' })
    await sleep(20)
    adapter.inputOpen = false
    await sendToThread(t.id, 'spät')
    expect(delivery(p.id, t.id, 'spät')).not.toBe('end')
    // Prozess läuft noch aus – nicht darauf warten: unterbrochen und fortgesetzt
    await until(() => adapter.runs.length === 2)
    expect(adapter.runs[0].stopped).toBe(true)
    expect(adapter.inputs[1]).toMatchObject({ prompt: 'spät', resumeSessionId: 'sess-e' })
    expect(delivery(p.id, t.id, 'spät')).toBe('delivered')
    expect(getRepo().listMessages(p.id, t.id).some((m) => m.kind === 'error')).toBe(false)
    adapter.finish()
    await waitForThreadIdle(t.id)
  })

  it('Eingabestrom: neuer Zug im selben Prozess läuft noch → Nachricht wartet auf dessen Ende, dann sofort weiter', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'stream'))
    adapter.push({ type: 'session', sessionId: 'sess-z' }, { type: 'result', text: 'eins' }, { type: 'text', text: 'zweiter Zug …' })
    await until(() => getRepo().listMessages(p.id, t.id).some((m) => m.content === 'zweiter Zug …'))
    adapter.inputOpen = false
    await sendToThread(t.id, 'warte')
    expect(delivery(p.id, t.id, 'warte')).toBe('end')
    await sleep(20)
    expect(adapter.runs[0].stopped).toBe(false)
    adapter.push({ type: 'result', text: 'zwei' })
    await until(() => adapter.runs.length === 2)
    expect(adapter.runs[0].stopped).toBe(true)
    expect(adapter.inputs[1]).toMatchObject({ prompt: 'warte', resumeSessionId: 'sess-z' })
    adapter.finish()
    await waitForThreadIdle(t.id)
  })

  it('Eingabestrom: von der CLI nicht bestätigt → mit dem nächsten Lauf zugestellt (nichts geht verloren)', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'stream'))
    adapter.push({ type: 'session', sessionId: 'sess-l' })
    await sendToThread(t.id, 'verschluckt')
    expect(delivery(p.id, t.id, 'verschluckt')).toBe('step')
    adapter.finish()
    await until(() => adapter.runs.length === 2)
    expect(adapter.inputs[1]).toMatchObject({ prompt: 'verschluckt', resumeSessionId: 'sess-l' })
    expect(delivery(p.id, t.id, 'verschluckt')).toBe('delivered')
    adapter.finish()
    await waitForThreadIdle(t.id)
  })

  it('nach dem Werkzeugschritt: unterbricht erst, wenn kein Schritt mehr offen ist, und setzt mit der Nachricht fort – ohne Fehler', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'after_step'))
    adapter.push({ type: 'session', sessionId: 'sess-a' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {}, summary: 'eins' }, { type: 'tool_use', id: 't2', name: 'Bash', input: {}, summary: 'zwei' })
    await sleep(20)
    await sendToThread(t.id, 'Richtung ändern')
    expect(delivery(p.id, t.id, 'Richtung ändern')).toBe('step')
    expect(getRepo().getThread(t.id)!.stepText).toBe('Neue Nachricht kommt nach dem laufenden Schritt an')
    adapter.push({ type: 'tool_result', id: 't1', output: 'a' })
    await sleep(30)
    expect(adapter.runs).toHaveLength(1) // t2 läuft noch: kein halber Werkzeugschritt
    expect(adapter.runs[0].stopped).toBe(false)
    adapter.push({ type: 'tool_result', id: 't2', output: 'b' })
    await until(() => adapter.runs.length === 2)
    expect(adapter.runs[0].stopped).toBe(true)
    expect(adapter.inputs[1]).toMatchObject({ prompt: 'Richtung ändern', resumeSessionId: 'sess-a' })
    expect(delivery(p.id, t.id, 'Richtung ändern')).toBe('delivered')
    adapter.finish()
    await waitForThreadIdle(t.id)
    const msgs = getRepo().listMessages(p.id, t.id)
    expect(msgs.some((m) => m.kind === 'error')).toBe(false) // Abbruchmeldung der CLI zählt nicht
    expect(msgs.some((m) => m.kind === 'status' && m.meta.interruptedForInput)).toBe(true)
    // beide Werkzeug-Ergebnisse stehen im Verlauf
    expect(msgs.filter((m) => m.kind === 'tool_result').map((m) => m.content)).toEqual(['a', 'b'])
    expect(['done', 'review']).toContain(getRepo().getThread(t.id)!.status)
  })

  it('nach dem Werkzeugschritt: Checklisten-Aufrufe (ohne Ergebnis) blockieren das Unterbrechen nicht; mehrere Nachrichten in einem Lauf, Reihenfolge bleibt', async () => {
    const { t } = await startWith(new StepAdapter('claude-code', 'after_step'))
    adapter.push(
      { type: 'session', sessionId: 'sess-o' },
      { type: 'tool_use', id: 'todo', name: 'todo_list', input: { items: [{ text: 'x', completed: false }] }, summary: 'Checkliste' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: {}, summary: 'eins' }
    )
    await sleep(20)
    await sendToThread(t.id, 'erst das')
    await sendToThread(t.id, 'dann das')
    adapter.push({ type: 'tool_result', id: 't1', output: 'a' })
    await until(() => adapter.runs.length === 2)
    expect(adapter.inputs[1].prompt).toBe('erst das\n\ndann das')
    adapter.finish()
    await waitForThreadIdle(t.id)
  })

  it('ohne Zustellung im Lauf: wartet bis zum Ende des Zugs („kommt nach dem Ende des Laufs an“)', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code'))
    adapter.push({ type: 'session', sessionId: 'sess-n' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {}, summary: 'eins' }, { type: 'tool_result', id: 't1', output: 'a' })
    await sleep(20)
    await sendToThread(t.id, 'danach')
    expect(delivery(p.id, t.id, 'danach')).toBe('end')
    adapter.push({ type: 'tool_use', id: 't2', name: 'Bash', input: {}, summary: 'zwei' }, { type: 'tool_result', id: 't2', output: 'b' })
    await sleep(30)
    expect(adapter.runs).toHaveLength(1)
    expect(adapter.cur.stopped).toBe(false)
    adapter.finish()
    await until(() => adapter.runs.length === 2)
    expect(adapter.inputs[1].prompt).toBe('danach')
    expect(delivery(p.id, t.id, 'danach')).toBe('delivered')
    adapter.finish()
    await waitForThreadIdle(t.id)
  })

  it('Stopp, während Nachrichten warten: „nicht zugestellt“, kein weiterer Lauf', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'after_step'))
    adapter.push({ type: 'session', sessionId: 'sess-x' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {}, summary: 'eins' })
    await sleep(20)
    await sendToThread(t.id, 'wartet')
    await stopThread(t.id)
    expect(delivery(p.id, t.id, 'wartet')).toBe('dropped')
    expect(adapter.runs).toHaveLength(1)
    expect(getRepo().getThread(t.id)!.status).toBe('stopped')
  })

  it('nach dem Werkzeugschritt, aber gerade kein Schritt offen: ehrlich „nach dem Ende“, wechselt zu „nach dem Schritt“, sobald einer beginnt', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'after_step'))
    adapter.push({ type: 'session', sessionId: 'sess-w' }, { type: 'text', text: 'denke nach …', partial: true })
    await sleep(20)
    await sendToThread(t.id, 'kurz noch')
    expect(delivery(p.id, t.id, 'kurz noch')).toBe('end')
    expect(getRepo().getThread(t.id)!.stepText).toBe('Neue Nachricht wartet auf das Ende des Laufs')
    adapter.push({ type: 'tool_use', id: 't1', name: 'Bash', input: {}, summary: 'eins' })
    await until(() => delivery(p.id, t.id, 'kurz noch') === 'step')
    adapter.push({ type: 'tool_result', id: 't1', output: 'a' })
    await until(() => adapter.runs.length === 2)
    expect(adapter.inputs[1]).toMatchObject({ prompt: 'kurz noch', resumeSessionId: 'sess-w' })
    expect(delivery(p.id, t.id, 'kurz noch')).toBe('delivered')
    adapter.finish()
    await waitForThreadIdle(t.id)
  })

  it('Eingabestrom-Harness, deren Lauf keinen Eingabestrom hat (Rückfall ältere CLI): „nach dem Ende des Laufs“', async () => {
    const a = new StepAdapter('claude-code', 'stream')
    const start = a.start.bind(a)
    a.start = (input) => {
      const { inject: _i, ...run } = start(input)
      return run
    }
    const { p, t } = await startWith(a)
    adapter.push({ type: 'session', sessionId: 'sess-old' })
    await sleep(20)
    await sendToThread(t.id, 'später')
    expect(delivery(p.id, t.id, 'später')).toBe('end')
    adapter.finish()
    await until(() => adapter.runs.length === 2)
    expect(adapter.inputs[1].prompt).toBe('später')
    adapter.finish()
    await waitForThreadIdle(t.id)
  })

  it('Stopp mit nachgereichter, unbestätigter Nachricht im Eingabestrom: „nicht zugestellt“', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'stream'))
    await sendToThread(t.id, 'im Strom')
    await stopThread(t.id)
    expect(delivery(p.id, t.id, 'im Strom')).toBe('dropped')
    expect(adapter.runs).toHaveLength(1)
  })
})

describe('Claude Code: Eingabestrom gegen die Ersatz-Harness', () => {
  const input = (over: Partial<HarnessRunInput> = {}): HarnessRunInput => ({
    threadId: 'thr_stream',
    projectId: 'prj_none',
    location: { kind: 'local', cwd: tmpdir() },
    prompt: 'eins',
    systemContext: '',
    mcp: { url: '', token: '' },
    ...over
  })
  const withEnv = async <T,>(env: Record<string, string>, fn: () => Promise<T>): Promise<T> => {
    const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
    Object.assign(process.env, env)
    try {
      return await fn()
    } finally {
      for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }

  it('Nachricht während eines Werkzeugschritts: CLI liest sie nach dem Schritt, bestätigt sie, ein Ergebnis für beide; danach Eingabe zu', async () => {
    const events = await withEnv({ FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '2', FAKE_HARNESS_STEP_MS: '150' }, async () => {
      const run = new ClaudeCodeAdapter({ binary: FAKE_CLAUDE }).start(input())
      const out: HarnessEvent[] = []
      let injected = false
      for await (const e of run.events) {
        out.push(e)
        if (e.type === 'tool_use' && !injected) injected = run.inject!('zwei')
        if (e.type === 'result') expect(run.inject!('zu spät')).toBe(false)
      }
      expect(injected).toBe(true)
      return out
    })
    const types = events.map((e) => e.type)
    expect(types.filter((x) => x === 'input_ack')).toHaveLength(1) // nur die nachgereichte, nicht der Auftrag
    expect(types.indexOf('input_ack')).toBeLessThan(types.indexOf('result'))
    const results = events.filter((e) => e.type === 'result')
    expect(results).toHaveLength(1)
    expect((results[0] as { text: string }).text).toContain('eins | zwei')
    expect(events.at(-1)).toEqual({ type: 'exit', code: 0 })
  })

  it('Nachricht nach dem Zug, aber vor dem Schließen gelesen: eigener Zug im selben Prozess, Kosten nur als Zuwachs', async () => {
    const events = await withEnv({ FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '1', FAKE_HARNESS_STEP_MS: '50', FAKE_HARNESS_ANSWER_MS: '150' }, async () => {
      const run = new ClaudeCodeAdapter({ binary: FAKE_CLAUDE }).start(input())
      const out: HarnessEvent[] = []
      // vor dem ersten Ergebnis nachreichen, aber erst nach dem letzten Werkzeugschritt → neuer Zug
      for await (const e of run.events) {
        out.push(e)
        if (e.type === 'tool_result') run.inject!('zwei')
      }
      return out
    })
    const results = events.filter((e): e is Extract<HarnessEvent, { type: 'result' }> => e.type === 'result')
    expect(results.map((r) => r.text.replace(/^.*\((.*)\)$/, '$1'))).toEqual(['eins', 'zwei'])
    expect(results.map((r) => Math.round((r.costUsd ?? 0) * 100))).toEqual([1, 1]) // laufende Summe 0.01 → 0.02
    expect(events.filter((e) => e.type === 'input_ack')).toHaveLength(1)
  })

  it('ältere CLI ohne Rückmeldung: bei sauberem Ende gilt die Nachricht als gelesen', async () => {
    const events = await withEnv({ FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '2', FAKE_HARNESS_STEP_MS: '100', FAKE_HARNESS_NO_ACK: '1' }, async () => {
      const run = new ClaudeCodeAdapter({ binary: FAKE_CLAUDE }).start(input())
      const out: HarnessEvent[] = []
      let done = false
      for await (const e of run.events) {
        out.push(e)
        if (e.type === 'tool_use' && !done) done = run.inject!('zwei')
      }
      return out
    })
    const types = events.map((e) => e.type)
    expect(types.filter((x) => x === 'input_ack')).toHaveLength(1)
    expect(types.indexOf('input_ack')).toBeGreaterThan(types.indexOf('result'))
  })

  it('ältere CLI ohne Eingabestrom-Optionen: einmal ohne neu gestartet, kein Fehler, kein inject; Ort für die Sitzung gemerkt', async () => {
    await withEnv({ FAKE_HARNESS_OLD_CLI: '1' }, async () => {
      const claude = new ClaudeCodeAdapter({ binary: FAKE_CLAUDE })
      const run = claude.start(input({ prompt: 'alter Auftrag' }))
      const out: HarnessEvent[] = []
      for await (const e of run.events) out.push(e)
      expect(out.filter((e) => e.type === 'error')).toEqual([])
      const result = out.find((e): e is Extract<HarnessEvent, { type: 'result' }> => e.type === 'result')
      expect(result?.text).toContain('Auftrag erhalten (alter Auftrag)') // Auftrag als Text, nicht als stream-json-Zeile
      expect(out.at(-1)).toEqual({ type: 'exit', code: 0 })
      expect(run.inject?.('zu spät')).toBe(false)
      expect(claude.isLegacyCli(input().location)).toBe(true)
      // Zweiter Lauf am selben Ort: gleich ohne Eingabestrom (kein inject)
      const run2 = claude.start(input({ threadId: 'thr_stream2', prompt: 'zwei' }))
      expect(run2.inject).toBeUndefined()
      for await (const e of run2.events) out.push(e)
      // Andere CLI-Fehler sind kein Rückfall-Grund
      expect(isUnknownStreamOptionError("error: unknown option '--replay-user-messages'")).toBe(true)
      expect(isUnknownStreamOptionError("error: unknown option '--effort'")).toBe(false)
      expect(isUnknownStreamOptionError('Invalid API key')).toBe(false)
    })
  })

  it('neue CLI: kein Rückfall, Ort nicht gemerkt', async () => {
    await withEnv({ FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '1', FAKE_HARNESS_STEP_MS: '20' }, async () => {
      const claude = new ClaudeCodeAdapter({ binary: FAKE_CLAUDE })
      const run = claude.start(input())
      expect(typeof run.inject).toBe('function')
      for await (const _e of run.events) void _e
      expect(claude.isLegacyCli(input().location)).toBe(false)
    })
  })

  it('durch den Thread-Manager: Nachricht während des Laufs landet im selben Prozess, Status „zugestellt“', async () => {
    await withEnv({ FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '3', FAKE_HARNESS_STEP_MS: '150' }, async () => {
      const claude = new ClaudeCodeAdapter({ binary: FAKE_CLAUDE })
      setAdapterForTests('claude-code', claude)
      const p = getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-deliver-c-')) })
      const t = await startThread({ projectId: p.id, title: 'Strom', prompt: 'eins', harness: 'claude-code', startedBy: 'user' })
      await until(() => getRepo().listMessages(p.id, t.id).some((m) => m.kind === 'tool_use'))
      await sendToThread(t.id, 'zwei')
      expect(delivery(p.id, t.id, 'zwei')).toBe('step')
      await until(() => delivery(p.id, t.id, 'zwei') === 'delivered')
      await waitForThreadIdle(t.id)
      const texts = getRepo()
        .listMessages(p.id, t.id)
        .filter((m) => m.role === 'thread' && m.kind === 'text')
        .map((m) => m.content)
      expect(texts.some((x) => x.includes('Nachricht während des Laufs gelesen (zwei)'))).toBe(true)
      expect(texts.at(-1)).toContain('Zug 1 fertig (eins | zwei)')
      // genau ein Lauf: der Thread-Lauf-Eintrag (Kosten) gibt es einmal
      expect(['done', 'review']).toContain(getRepo().getThread(t.id)!.status)
      await claude.discardWarm()
    })
  })
})

describe('Bausteine', () => {
  it('ClaudeInputTracker: Auftrag selbst wird nicht als nachgereicht gemeldet; Replay und user_message_uuids bestätigen je einmal', () => {
    const tr = new ClaudeInputTracker()
    const first = JSON.parse(tr.line('eins', true))
    const second = JSON.parse(tr.line('zwei', false))
    const third = JSON.parse(tr.line('drei', false))
    expect(tr.onJson({ type: 'user', isReplay: true, uuid: first.uuid, message: {} })).toEqual([])
    expect(tr.onJson({ type: 'user', isReplay: true, uuid: second.uuid, message: {} })).toEqual([{ type: 'input_ack' }])
    expect(tr.onJson({ type: 'result', user_message_uuids: [first.uuid, second.uuid, third.uuid] })).toEqual([{ type: 'input_ack' }])
    expect(tr.unacked()).toBe(0)
    // fremde uuid oder Werkzeug-Ergebnis zählen nicht
    expect(tr.onJson({ type: 'user', isReplay: true, uuid: 'fremd' })).toEqual([])
    expect(tr.onJson({ type: 'user', message: { content: [{ type: 'tool_result' }] } })).toEqual([])
  })

  it('ClaudeInputTracker am Ende: ohne jede Rückmeldung und sauberem Ende → gelesen; mit Rückmeldungen bleiben Unbestätigte offen', () => {
    const a = new ClaudeInputTracker()
    a.line('eins', true)
    a.line('zwei', false)
    expect(a.onClose(1, true)).toEqual([])
    expect(a.onClose(0, false)).toEqual([])
    expect(a.onClose(0, true)).toEqual([{ type: 'input_ack' }])
    const b = new ClaudeInputTracker()
    const f = JSON.parse(b.line('eins', true))
    b.line('zwei', false)
    b.onJson({ type: 'user', isReplay: true, uuid: f.uuid })
    expect(b.onClose(0, true)).toEqual([])
    expect(b.unacked()).toBe(1)
  })

  it('Kosten im Eingabestrom: total_cost_usd ist laufende Summe → je Zug nur der Zuwachs', () => {
    const p = new ClaudeStreamParser()
    const cost = (o: Record<string, unknown>) => (p.parse({ type: 'result', subtype: 'success', result: 'x', ...o })[0] as { costUsd?: number }).costUsd
    expect(cost({ total_cost_usd: 0.5 })).toBe(0.5)
    expect(cost({ total_cost_usd: 0.75 })).toBeCloseTo(0.25)
    expect(cost({})).toBeUndefined()
  })

  it('Anzeige: Texte, wartend/fertig, Übergänge', () => {
    expect(deliveryLabel('step')).toBe('Kommt nach dem laufenden Schritt an')
    expect(deliveryLabel('end')).toBe('Kommt nach dem Ende des Laufs an')
    expect(deliveryLabel('delivered')).toBe('Zugestellt')
    expect(deliveryLabel('dropped')).toBe('Nicht zugestellt – Lauf gestoppt')
    expect([deliveryPending('step'), deliveryPending('end'), deliveryPending('delivered'), deliveryPending('dropped')]).toEqual([true, true, false, false])
    expect(deliveryOf({ delivery: 'step' })).toBe('step')
    expect(deliveryOf({ delivery: 'quatsch' })).toBeNull()
    expect(deliveryOf({})).toBeNull()
    expect(deliveryOf(undefined)).toBeNull()
    // step → end (nicht bestätigt, neuer Lauf) geht; zugestellt/verworfen bleibt
    expect(nextDelivery('step', 'end')).toBe('end')
    expect(nextDelivery('delivered', 'end')).toBe('delivered')
    expect(nextDelivery('dropped', 'delivered')).toBe('dropped')
    expect(nextDelivery(null, 'step')).toBe('step')
  })
})
