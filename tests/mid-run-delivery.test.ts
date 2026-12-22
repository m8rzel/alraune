// Messages to a running thread: delivery in the input stream (Claude Code), after the tool step
// (interrupt + resume), at the end of the turn; abort, order, display logic. Claude adapter against the
// stand-in harness (scripts/fake-harness/claude, scene "steps") – no real CLI.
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

/** Controllable mock: the test pushes events; optionally input stream (inject) or 'after_step'. */
class StepAdapter implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  runs: { q: AsyncQueue<HarnessEvent>; injected: string[]; stopped: boolean }[] = []
  /** Input stream open? (stream mode) */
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

describe('Delivery during the run – thread manager', () => {
  it('input stream: message goes into the running process, "arrives after the step" → "delivered" with acknowledgment, no second run', async () => {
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

  it('input stream: several messages in order, acknowledgments in sequence', async () => {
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

  it('input stream closed (after the result): run is ended immediately, message goes in right away with the next run', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'stream'))
    adapter.push({ type: 'session', sessionId: 'sess-e' }, { type: 'result', text: 'eins' })
    await sleep(20)
    adapter.inputOpen = false
    await sendToThread(t.id, 'spät')
    expect(delivery(p.id, t.id, 'spät')).not.toBe('end')
    // Process is still winding down – do not wait for it: interrupted and resumed
    await until(() => adapter.runs.length === 2)
    expect(adapter.runs[0].stopped).toBe(true)
    expect(adapter.inputs[1]).toMatchObject({ prompt: 'spät', resumeSessionId: 'sess-e' })
    expect(delivery(p.id, t.id, 'spät')).toBe('delivered')
    expect(getRepo().listMessages(p.id, t.id).some((m) => m.kind === 'error')).toBe(false)
    adapter.finish()
    await waitForThreadIdle(t.id)
  })

  it('input stream: a new turn in the same process is still running → message waits for its end, then continues immediately', async () => {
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

  it('input stream: not acknowledged by the CLI → delivered with the next run (nothing gets lost)', async () => {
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

  it('after the tool step: interrupts only when no step is open anymore and resumes with the message – without error', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'after_step'))
    adapter.push({ type: 'session', sessionId: 'sess-a' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {}, summary: 'eins' }, { type: 'tool_use', id: 't2', name: 'Bash', input: {}, summary: 'zwei' })
    await sleep(20)
    await sendToThread(t.id, 'Richtung ändern')
    expect(delivery(p.id, t.id, 'Richtung ändern')).toBe('step')
    expect(getRepo().getThread(t.id)!.stepText).toBe('Neue Nachricht kommt nach dem laufenden Schritt an')
    adapter.push({ type: 'tool_result', id: 't1', output: 'a' })
    await sleep(30)
    expect(adapter.runs).toHaveLength(1) // t2 still running: no half tool step
    expect(adapter.runs[0].stopped).toBe(false)
    adapter.push({ type: 'tool_result', id: 't2', output: 'b' })
    await until(() => adapter.runs.length === 2)
    expect(adapter.runs[0].stopped).toBe(true)
    expect(adapter.inputs[1]).toMatchObject({ prompt: 'Richtung ändern', resumeSessionId: 'sess-a' })
    expect(delivery(p.id, t.id, 'Richtung ändern')).toBe('delivered')
    adapter.finish()
    await waitForThreadIdle(t.id)
    const msgs = getRepo().listMessages(p.id, t.id)
    expect(msgs.some((m) => m.kind === 'error')).toBe(false) // the CLI's abort message does not count
    expect(msgs.some((m) => m.kind === 'status' && m.meta.interruptedForInput)).toBe(true)
    // both tool results are in the history
    expect(msgs.filter((m) => m.kind === 'tool_result').map((m) => m.content)).toEqual(['a', 'b'])
    expect(['done', 'review']).toContain(getRepo().getThread(t.id)!.status)
  })

  it('after the tool step: checklist calls (without result) do not block interrupting; several messages in one run, order stays', async () => {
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

  it('without delivery during the run: waits until the end of the turn ("arrives after the end of the run")', async () => {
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

  it('stop while messages are waiting: "not delivered", no further run', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'after_step'))
    adapter.push({ type: 'session', sessionId: 'sess-x' }, { type: 'tool_use', id: 't1', name: 'Bash', input: {}, summary: 'eins' })
    await sleep(20)
    await sendToThread(t.id, 'wartet')
    await stopThread(t.id)
    expect(delivery(p.id, t.id, 'wartet')).toBe('dropped')
    expect(adapter.runs).toHaveLength(1)
    expect(getRepo().getThread(t.id)!.status).toBe('stopped')
  })

  it('after the tool step, but no step open right now: honestly "after the end", switches to "after the step" as soon as one begins', async () => {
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

  it('input-stream harness whose run has no input stream (fallback older CLI): "after the end of the run"', async () => {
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

  it('stop with a submitted, unacknowledged message in the input stream: "not delivered"', async () => {
    const { p, t } = await startWith(new StepAdapter('claude-code', 'stream'))
    await sendToThread(t.id, 'im Strom')
    await stopThread(t.id)
    expect(delivery(p.id, t.id, 'im Strom')).toBe('dropped')
    expect(adapter.runs).toHaveLength(1)
  })
})

describe('Claude Code: input stream against the stand-in harness', () => {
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

  it('message during a tool step: CLI reads it after the step, acknowledges it, one result for both; input closed afterwards', async () => {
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
    expect(types.filter((x) => x === 'input_ack')).toHaveLength(1) // only the submitted one, not the task
    expect(types.indexOf('input_ack')).toBeLessThan(types.indexOf('result'))
    const results = events.filter((e) => e.type === 'result')
    expect(results).toHaveLength(1)
    expect((results[0] as { text: string }).text).toContain('eins | zwei')
    expect(events.at(-1)).toEqual({ type: 'exit', code: 0 })
  })

  it('message after the turn, but read before closing: own turn in the same process, cost only as an increment', async () => {
    const events = await withEnv({ FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '1', FAKE_HARNESS_STEP_MS: '50', FAKE_HARNESS_ANSWER_MS: '150' }, async () => {
      const run = new ClaudeCodeAdapter({ binary: FAKE_CLAUDE }).start(input())
      const out: HarnessEvent[] = []
      // submit before the first result, but only after the last tool step → new turn
      for await (const e of run.events) {
        out.push(e)
        if (e.type === 'tool_result') run.inject!('zwei')
      }
      return out
    })
    const results = events.filter((e): e is Extract<HarnessEvent, { type: 'result' }> => e.type === 'result')
    expect(results.map((r) => r.text.replace(/^.*\((.*)\)$/, '$1'))).toEqual(['eins', 'zwei'])
    expect(results.map((r) => Math.round((r.costUsd ?? 0) * 100))).toEqual([1, 1]) // running total 0.01 → 0.02
    expect(events.filter((e) => e.type === 'input_ack')).toHaveLength(1)
  })

  it('older CLI without acknowledgment: on a clean end the message counts as read', async () => {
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

  it('older CLI without input-stream options: restarted once without, no error, no inject; location remembered for the session', async () => {
    await withEnv({ FAKE_HARNESS_OLD_CLI: '1' }, async () => {
      const claude = new ClaudeCodeAdapter({ binary: FAKE_CLAUDE })
      const run = claude.start(input({ prompt: 'alter Auftrag' }))
      const out: HarnessEvent[] = []
      for await (const e of run.events) out.push(e)
      expect(out.filter((e) => e.type === 'error')).toEqual([])
      const result = out.find((e): e is Extract<HarnessEvent, { type: 'result' }> => e.type === 'result')
      expect(result?.text).toContain('Auftrag erhalten (alter Auftrag)') // task as text, not as a stream-json line
      expect(out.at(-1)).toEqual({ type: 'exit', code: 0 })
      expect(run.inject?.('zu spät')).toBe(false)
      expect(claude.isLegacyCli(input().location)).toBe(true)
      // Second run at the same location: directly without input stream (no inject)
      const run2 = claude.start(input({ threadId: 'thr_stream2', prompt: 'zwei' }))
      expect(run2.inject).toBeUndefined()
      for await (const e of run2.events) out.push(e)
      // Other CLI errors are no reason for fallback
      expect(isUnknownStreamOptionError("error: unknown option '--replay-user-messages'")).toBe(true)
      expect(isUnknownStreamOptionError("error: unknown option '--effort'")).toBe(false)
      expect(isUnknownStreamOptionError('Invalid API key')).toBe(false)
    })
  })

  it('new CLI: no fallback, location not remembered', async () => {
    await withEnv({ FAKE_HARNESS_SCENARIO: 'steps', FAKE_HARNESS_STEPS: '1', FAKE_HARNESS_STEP_MS: '20' }, async () => {
      const claude = new ClaudeCodeAdapter({ binary: FAKE_CLAUDE })
      const run = claude.start(input())
      expect(typeof run.inject).toBe('function')
      for await (const _e of run.events) void _e
      expect(claude.isLegacyCli(input().location)).toBe(false)
    })
  })

  it('through the thread manager: message during the run lands in the same process, status "delivered"', async () => {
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
      // exactly one run: the thread run entry (cost) exists once
      expect(['done', 'review']).toContain(getRepo().getThread(t.id)!.status)
      await claude.discardWarm()
    })
  })
})

describe('Building blocks', () => {
  it('ClaudeInputTracker: the task itself is not reported as submitted; replay and user_message_uuids acknowledge once each', () => {
    const tr = new ClaudeInputTracker()
    const first = JSON.parse(tr.line('eins', true))
    const second = JSON.parse(tr.line('zwei', false))
    const third = JSON.parse(tr.line('drei', false))
    expect(tr.onJson({ type: 'user', isReplay: true, uuid: first.uuid, message: {} })).toEqual([])
    expect(tr.onJson({ type: 'user', isReplay: true, uuid: second.uuid, message: {} })).toEqual([{ type: 'input_ack' }])
    expect(tr.onJson({ type: 'result', user_message_uuids: [first.uuid, second.uuid, third.uuid] })).toEqual([{ type: 'input_ack' }])
    expect(tr.unacked()).toBe(0)
    // foreign uuid or tool result do not count
    expect(tr.onJson({ type: 'user', isReplay: true, uuid: 'fremd' })).toEqual([])
    expect(tr.onJson({ type: 'user', message: { content: [{ type: 'tool_result' }] } })).toEqual([])
  })

  it('ClaudeInputTracker at the end: without any acknowledgment and with a clean end → read; with acknowledgments unacknowledged ones stay open', () => {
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

  it('cost in the input stream: total_cost_usd is a running total → only the increment per turn', () => {
    const p = new ClaudeStreamParser()
    const cost = (o: Record<string, unknown>) => (p.parse({ type: 'result', subtype: 'success', result: 'x', ...o })[0] as { costUsd?: number }).costUsd
    expect(cost({ total_cost_usd: 0.5 })).toBe(0.5)
    expect(cost({ total_cost_usd: 0.75 })).toBeCloseTo(0.25)
    expect(cost({})).toBeUndefined()
  })

  it('display: texts, waiting/done, transitions', () => {
    expect(deliveryLabel('step')).toBe('Kommt nach dem laufenden Schritt an')
    expect(deliveryLabel('end')).toBe('Kommt nach dem Ende des Laufs an')
    expect(deliveryLabel('delivered')).toBe('Zugestellt')
    expect(deliveryLabel('dropped')).toBe('Nicht zugestellt – Lauf gestoppt')
    expect([deliveryPending('step'), deliveryPending('end'), deliveryPending('delivered'), deliveryPending('dropped')]).toEqual([true, true, false, false])
    expect(deliveryOf({ delivery: 'step' })).toBe('step')
    expect(deliveryOf({ delivery: 'quatsch' })).toBeNull()
    expect(deliveryOf({})).toBeNull()
    expect(deliveryOf(undefined)).toBeNull()
    // step → end (not acknowledged, new run) is allowed; delivered/discarded stays
    expect(nextDelivery('step', 'end')).toBe('end')
    expect(nextDelivery('delivered', 'end')).toBe('delivered')
    expect(nextDelivery('dropped', 'delivered')).toBe('dropped')
    expect(nextDelivery(null, 'step')).toBe('step')
  })
})
