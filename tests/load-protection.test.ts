// Overload protection: many threads and builds on a busy computer wait and continue by themselves. Everything here is
// simulated (made-up measurements, fake harness, commands that never run) – no real load.
import { execFile } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { getPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { ClaudeStreamParser } from '../src/main/harness/claude-code'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue, spawnJsonlRun } from '../src/main/harness/util'
import { setAdmissionTiming } from '../src/main/load/admission'
import { askForPlace, commandDone, heavySlots, isHeavyCommand, resetHeavyCommands, WAIT } from '../src/main/load/heavy-commands'
import { classify, expireMeasurement, measure, setLoadProbe, type Sample } from '../src/main/load/pressure'
import { buildParallelism, runLimitsEnv } from '../src/main/load/run-limits'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'
import { GUARD_URL_ENV, KILL_GUARD_HOOK, killGuardEnv, OPENCODE_KILL_GUARD_PLUGIN } from '../src/main/permissions/kill-guard'
import { autoResumeInterrupted, collectInterruptedAtStartup, rememberRunningAtQuit, resumeTiming } from '../src/main/threads/interrupted'
import { resumeThread, runningThreadIds, sendToThread, startThread, stopAllThreads, stopThread, waitForThreadIdle } from '../src/main/threads/manager'

const CALM: Sample = { available: 0.8, level: 1, load: 0.3 }
const TIGHT: Sample = { available: 0.15, level: 2, load: 3 }
const CRITICAL: Sample = { available: 0.02, level: 4, load: 9 }
let now = CALM
const setLoad = (s: Sample) => {
  now = s
  expireMeasurement()
}

/** Runs stay open until they are finished with end(). */
const runs = new Map<string, { input: HarnessRunInput; q: AsyncQueue<HarnessEvent>; over: boolean }>()
const started: string[] = []
const fake: HarnessAdapter = {
  id: 'claude-code',
  detect: async () => ({ id: 'claude-code', label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected', detail: null, models: [] }),
  start(input): HarnessRun {
    const r = { input, q: new AsyncQueue<HarnessEvent>(), over: false }
    runs.set(input.threadId, r)
    started.push(input.threadId)
    return { events: r.q, pid: 2 ** 30, stop: async () => finish(input.threadId, [{ type: 'exit', code: null }]) }
  }
}
const finish = (id: string, events: HarnessEvent[]) => {
  const r = runs.get(id)!
  if (r.over) return
  r.over = true
  for (const e of events) r.q.push(e)
  r.q.close()
}
const end = (id: string) => finish(id, [{ type: 'text', text: 'fertig' }, { type: 'result', text: 'fertig' }, { type: 'exit', code: 0 }])
const open = () => [...runs].filter(([, r]) => !r.over).map(([id]) => id)

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (ok: () => boolean) => {
  for (const t0 = Date.now(); !ok(); await pause(5)) if (Date.now() - t0 > 4000) throw new Error('timed out')
}
let projects: string[] = []
const start = async (i = 0) => (await startThread({ projectId: projects[i % projects.length], title: `T${i}`, prompt: `Aufgabe ${i}`, harness: 'claude-code', startedBy: 'user' })).id
const startMany = async (n: number) => {
  const ids: string[] = []
  for (let i = 0; i < n; i++) ids.push(await start(i))
  return ids
}
const thread = (id: string) => getRepo().getThread(id)!
const withStatus = (ids: string[], s: string) => ids.filter((id) => thread(id).status === s)

beforeEach(() => {
  runs.clear()
  started.length = 0
  now = CALM
  setLoadProbe(() => now)
  setAdmissionTiming({ tickMs: 5, gapMs: 10 })
  resetHeavyCommands()
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'alraune-load-')), deviceName: 'test' })
  setAdapterForTests('claude-code', fake)
  projects = ['A', 'B', 'C'].map((name) => getRepo().createProject({ name, path: mkdtempSync(join(tmpdir(), 'alraune-load-p-')) }).id)
})
afterEach(async () => {
  await stopAllThreads()
  setAdapterForTests('claude-code', null)
  setLoadProbe(null)
  setAdmissionTiming(null)
})

describe('measurement', () => {
  it('recognises memory pressure and load, and relaxes only with clearly better values', () => {
    expect(classify(CALM, 'ok')).toBe('ok')
    expect(classify({ ...CALM, level: 2 }, 'ok')).toBe('tight')
    expect(classify({ ...CALM, load: 2.6 }, 'ok')).toBe('tight')
    expect(classify({ ...CALM, available: 0.05 }, 'ok')).toBe('critical')
    expect(classify(CRITICAL, 'ok')).toBe('critical')
    const between = { available: 0.24, level: 1, load: 2 }
    expect([classify(between, 'ok'), classify(between, 'tight'), classify(CALM, 'critical')]).toEqual(['ok', 'tight', 'ok'])
  })
  it('a failing measurement holds nothing back', async () => {
    setLoadProbe(() => {
      throw new Error('x')
    })
    expect((await measure()).state).toBe('ok')
  })
})

describe('starting threads', () => {
  it('with room all start at once', async () => {
    const ids = await startMany(12)
    await until(() => started.length === 12)
    expect(withStatus(ids, 'running')).toHaveLength(12)
  })

  it('busy computer: 12 threads of three projects, two work, ten wait and continue by themselves', async () => {
    setLoad(TIGHT)
    const ids = await startMany(12)
    await until(() => withStatus(ids, 'queued').length === 10)
    await pause(60)
    expect(started).toEqual(ids.slice(0, 2))
    expect(thread(ids[5]).stepText).toBe('Rechner ausgelastet – startet von selbst')
    expect(getRepo().listMessages(thread(ids[5]).projectId, ids[5]).filter((m) => m.meta.load)).toHaveLength(1)

    // Still busy: as soon as one is done, the next one starts
    end(ids[0])
    await until(() => started.length === 3)
    await pause(40)
    expect(open()).toHaveLength(2)

    // Calm again: the others start without any click, in order, and everything gets done
    setLoad(CALM)
    await until(() => started.length === 12)
    expect(started).toEqual(ids)
    for (const id of open()) end(id)
    await until(() => withStatus(ids, 'done').length === 12)
  })

  it('critical: one at a time, but never none', async () => {
    setLoad(CRITICAL)
    const ids = await startMany(3)
    await pause(40)
    expect(started).toEqual([ids[0]])
    end(ids[0])
    await until(() => started.length === 2)
    await pause(40)
    expect(started).toHaveLength(2)
  })

  it('a thread waiting for an answer does not block the others', async () => {
    setLoad(CRITICAL)
    const [a, b] = await startMany(2)
    runs.get(a)!.q.push({ type: 'question', text: 'Welche Farbe?' })
    await until(() => started.includes(b))
  })

  it('stop and message while waiting: nothing starts, or both tasks go along', async () => {
    setLoad(CRITICAL)
    const [first, stopped, written] = await startMany(3)
    await until(() => thread(written).status === 'queued')
    expect(runningThreadIds(thread(written).projectId)).toContain(written)
    await stopThread(stopped)
    expect(thread(stopped).status).toBe('stopped')
    await sendToThread(written, 'Noch etwas')
    end(first)
    await until(() => started.includes(written))
    expect(runs.get(written)!.input.prompt).toBe('Aufgabe 2')
    end(written)
    await until(() => started.filter((id) => id === written).length === 2)
    expect(runs.get(written)!.input.prompt).toBe('Noch etwas')
    expect(started).not.toContain(stopped)
  })

  it('stopped while waiting with a new message, then resumed: the message is not lost', async () => {
    const id = await start()
    await until(() => started.length === 1)
    finish(id, [{ type: 'session', sessionId: 's1' }, { type: 'text', text: 'ok' }, { type: 'result', text: 'ok' }, { type: 'exit', code: 0 }])
    await waitForThreadIdle(id)
    setLoad(CRITICAL)
    await start(1)
    await sendToThread(id, 'Jetzt die Tests')
    await until(() => thread(id).status === 'queued')
    await sendToThread(id, 'Und die Doku')
    await stopThread(id)
    setLoad(CALM)
    await resumeThread(id)
    await until(() => started.length === 3)
    expect(runs.get(id)!.input.prompt).toContain('Jetzt die Tests')
    expect(runs.get(id)!.input.prompt).toContain('Und die Doku')
  })

  it('app quit while waiting: continues after the restart with its task', async () => {
    setLoad(CRITICAL)
    const ids = await startMany(2)
    await until(() => thread(ids[1]).status === 'queued')
    rememberRunningAtQuit()
    await stopAllThreads()
    expect(withStatus(ids, 'stopped')).toHaveLength(2)
    started.length = 0
    setLoad(CALM)
    collectInterruptedAtStartup()
    resumeTiming.gapMs = 1
    expect(await autoResumeInterrupted()).toBe(2)
    await until(() => started.length === 2)
    expect(runs.get(ids[1])!.input.prompt + runs.get(ids[1])!.input.systemContext).toContain('Aufgabe 1')
  })

  it('after a restart many threads continue one after another, a new one does not have to wait for them', async () => {
    const ids = await startMany(8)
    await until(() => started.length === 8)
    rememberRunningAtQuit()
    await stopAllThreads()
    started.length = 0
    setAdmissionTiming({ tickMs: 5, gapMs: 150 })
    collectInterruptedAtStartup()
    resumeTiming.gapMs = 1
    expect(await autoResumeInterrupted()).toBe(8)
    await pause(30)
    expect(started.length).toBeLessThanOrEqual(3)
    const fresh = await start(99)
    await until(() => started.includes(fresh))
    expect(withStatus(ids, 'queued').length).toBeGreaterThanOrEqual(4)
    setAdmissionTiming({ tickMs: 5, gapMs: 5 })
    await until(() => started.length === 9)
  })
})

describe('builds of running threads', () => {
  const ask = (threadId: string, toolId: string, over = {}) => askForPlace({ threadId, toolId, command: 'go test ./...', ...over })

  it('knows heavy commands', () => {
    for (const c of ['go build ./...', 'cd api && GOFLAGS=-mod=mod go test ./...', '/opt/homebrew/bin/go vet ./x', 'go -C api build', 'npm run build', 'npm test', 'pnpm --filter web run typecheck', 'npx tsc --noEmit', './gradlew assembleDebug', 'xcodebuild -scheme X', 'cargo +nightly build', 'make -j8', 'docker compose -f x.yml build', "'bash' '-lc' 'go build'", 'zsh -c "npm test"', 'timeout 60 go test ./x'])
      expect(isHeavyCommand(c), c).toBe(true)
    for (const c of ['ls', 'go version', 'go env GOFLAGS', 'git status', 'npm run dev', 'npm install', 'cat Makefile', 'cargo --version', 'docker ps', 'rg gobuild', 'git commit -m "Tests make sense"', 'echo how to go build', 'git commit -m "make builds faster"', 'grep -rn "vitest" .']) expect(isHeavyCommand(c), c).toBe(false)
    const t0 = performance.now()
    isHeavyCommand(`npm ${'--- '.repeat(5000)}docker compose ${'a '.repeat(5000)}`)
    isHeavyCommand('a='.repeat(10_000))
    expect(performance.now() - t0).toBeLessThan(200)
  })

  it('with room builds do not wait; on a busy computer one runs after the other', async () => {
    const ids = await startMany(6)
    await until(() => started.length === 6)
    for (let i = 0; i < heavySlots(); i++) expect(await ask(ids[i], 'x')).toBe('')
    for (const id of ids) commandDone(id, 'x', true)

    setLoad(TIGHT)
    expect(await ask(ids[0], 'a')).toBe('')
    expect(await ask(ids[1], 'b')).toBe(WAIT)
    expect(await ask(ids[2], 'c')).toBe(WAIT)
    expect(thread(ids[1]).stepText).toBe('Rechner ausgelastet – Build geht von selbst weiter')
    expect(await ask(ids[3], 'd', { command: 'git status' })).toBe('') // everything else goes on
    runs.get(ids[0])!.q.push({ type: 'tool_use', id: 'a', name: 'Bash', input: {}, summary: 'go test' })
    runs.get(ids[0])!.q.push({ type: 'tool_result', id: 'a', output: 'ok' })
    await pause(20)
    expect(await ask(ids[2], 'c')).toBe(WAIT) // in order
    expect(await ask(ids[1], 'b')).toBe('')
    expect(thread(ids[1]).stepText).not.toContain('Build geht')
    // Run over: its place is free
    end(ids[1])
    await until(() => thread(ids[1]).status === 'done')
    expect(await ask(ids[2], 'c')).toBe('')
  })

  it('a background command keeps its place although its result comes at once', async () => {
    const [a, b] = await startMany(2)
    await until(() => started.length === 2)
    setLoad(TIGHT)
    expect(await ask(a, '1', { background: true })).toBe('')
    commandDone(a, '1', true)
    expect(await ask(b, '2')).toBe(WAIT)
  })

  it('critical: nothing heavy starts; after the longest wait the agent is told to try later', async () => {
    resetHeavyCommands({ maxWaitMs: 30 })
    const id = await start()
    await until(() => started.length === 1)
    setLoad(CRITICAL)
    expect(await ask(id, '1')).toBe(WAIT)
    await pause(40)
    expect(await ask(id, '1')).toContain('try it again in a few minutes')
    setLoad(TIGHT)
    expect(await ask(id, '2')).toBe('')
  })

  it('tight: after the longest wait the builds do not all start together either', async () => {
    resetHeavyCommands({ maxWaitMs: 30 })
    const ids = await startMany(2)
    await until(() => started.length === 2)
    setLoad(TIGHT)
    expect(await ask(ids[0], '1')).toBe('')
    expect(await ask(ids[1], '2')).toBe(WAIT)
    await pause(40)
    expect(await ask(ids[1], '2')).toContain('try it again in a few minutes')
  })

  it('a finished build of a subagent gives back its place', async () => {
    const id = await start()
    await until(() => started.length === 1)
    setLoad(TIGHT)
    runs.get(id)!.q.push({ type: 'tool_use', id: 'agent', name: 'Task', input: {}, summary: 'x' })
    expect(await ask(id, 'sub1')).toBe('')
    expect(await ask(id, 'sub2')).toBe(WAIT)
    const done = new ClaudeStreamParser().parse({ type: 'user', parent_tool_use_id: 'agent', message: { content: [{ type: 'tool_result', tool_use_id: 'sub1', content: 'ok' }] } })
    expect(done).toEqual([{ type: 'subagent_step_done', id: 'sub1' }])
    for (const e of done) runs.get(id)!.q.push(e)
    await pause(20)
    expect(await ask(id, 'sub2')).toBe('')
  })

  describe.skipIf(process.platform === 'win32')('through the hooks of the harnesses', () => {
    let server: RunningMcpServer
    beforeAll(async () => void (server = await startMcpServer()))
    afterAll(() => server.close())
    const env = (threadId: string) => killGuardEnv({ threadId, location: { kind: 'local', cwd: '/tmp' } } as HarnessRunInput)
    const body = (command: string) => ({ tool_name: 'Bash', tool_input: { command }, tool_use_id: 'u1', cwd: '/tmp' })

    it('Claude Code, Codex, Grok: the hook waits and then lets the command through', async () => {
      const id = await start()
      await until(() => started.length === 1)
      setLoad(CRITICAL)
      let code: number | null = null
      const c = execFile('/bin/sh', ['-c', KILL_GUARD_HOOK], { env: { PATH: '/usr/bin:/bin', ...env(id) } }, (e) => (code = e ? Number(e.code) : 0))
      c.stdin!.end(JSON.stringify(body('go build ./...')))
      await pause(600)
      expect(code).toBeNull()
      setLoad(CALM)
      await until(() => code !== null)
      expect(code).toBe(0)
    })
    it('OpenCode: same in its plugin', async () => {
      const id = await start()
      await until(() => started.length === 1)
      setLoad(CRITICAL)
      const before = process.env[GUARD_URL_ENV]
      process.env[GUARD_URL_ENV] = env(id)[GUARD_URL_ENV]
      try {
        const mod = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(OPENCODE_KILL_GUARD_PLUGIN)}`)
        const h = await mod.AlrauneKillGuard({ directory: '/tmp' })
        let through = false
        void h['tool.execute.before']({ tool: 'bash', callID: 'c1' }, { args: { command: 'go build' } }).then(() => (through = true))
        await pause(300)
        expect(through).toBe(false)
        setLoad(CALM)
        await until(() => through)
      } finally {
        if (before === undefined) delete process.env[GUARD_URL_ENV]
        else process.env[GUARD_URL_ENV] = before
      }
    })
  })
})

describe('defaults for builds', () => {
  it('fit cores and memory', () => {
    const gb = 2 ** 30
    expect([buildParallelism(18, 64 * gb), buildParallelism(10, 32 * gb), buildParallelism(8, 16 * gb), buildParallelism(8, 8 * gb), buildParallelism(1, 4 * gb)]).toEqual([9, 5, 4, 2, 1])
  })
  it('a value of the user wins', () => {
    expect(runLimitsEnv({ GOMAXPROCS: '12' })).toEqual({})
    expect(runLimitsEnv({ GOFLAGS: '-p=12' })).toEqual({ GOMAXPROCS: String(buildParallelism()) })
  })
  it.skipIf(process.platform === 'win32')('reach the processes of a run; GOFLAGS stays as it is, the priority is lower', async () => {
    const before = { GOFLAGS: process.env.GOFLAGS, GOMAXPROCS: process.env.GOMAXPROCS }
    process.env.GOFLAGS = '-mod=mod'
    delete process.env.GOMAXPROCS
    try {
      const lines: string[] = []
      const script = 'sleep 0.3; echo "$GOMAXPROCS|$GOFLAGS|$(sh -c "ps -o nice= -p \\$\\$")"'
      const run = spawnJsonlRun({ label: 'x', cmd: '/bin/sh', args: ['-c', script], cwd: tmpdir(), onJson: () => [], onText: (l: string) => (lines.push(l), []) } as never)
      for await (const e of run.events) void e
      const [max, flags, nice] = lines[0].split('|')
      expect([max, flags]).toEqual([String(buildParallelism()), '-mod=mod'])
      expect(Number(nice)).toBe(Math.max(5, getPriority()))
    } finally {
      for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]
        else process.env[k] = v
    }
  })
})
