// Runs cut off from outside: interrupted instead of failed, and they continue by themselves after the next start.
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { coordinatorRetry, resumeCoordinatorTurns, sendChat, waitForCoordinatorIdle } from '../src/main/coordinator/coordinator'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { createDecision } from '../src/main/services/decisions'
import { autoResumeInterrupted, collectInterruptedAtStartup, interruptedNotice, rememberRunningAtQuit, resumeTiming } from '../src/main/threads/interrupted'
import { resumeThread, sendToThread, startThread, stopAllThreads, stopThread, waitForThreadIdle } from '../src/main/threads/manager'
import { endLeftover, noteRun, noteRunProcess, noteSpawn, startOf } from '../src/main/threads/run-record'

interface Started {
  input: HarnessRunInput
  q: AsyncQueue<HarnessEvent>
}
let runs: Started[] = []
/** A pid beyond what the systems hand out: this process never exists. */
const GONE = 2 ** 30
/** Stays open until the test ends it. */
const fake: HarnessAdapter = {
  id: 'claude-code',
  detect: async () => ({ id: 'claude-code', label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected', detail: null, models: [] }),
  start(input) {
    const q = new AsyncQueue<HarnessEvent>()
    runs.push({ input, q })
    q.push({ type: 'session', sessionId: `s${runs.length}` })
    return { events: q, pid: GONE, stop: async () => finish(q, { type: 'exit', code: null }) }
  }
}
const finish = (q: AsyncQueue<HarnessEvent>, ...evs: HarnessEvent[]) => {
  for (const e of evs) q.push(e)
  q.close()
}
const KILLED: HarnessEvent = { type: 'exit', code: 143, killed: true }
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))
const until = async (ok: () => boolean) => {
  for (const end = Date.now() + 5000; !ok() && Date.now() < end; ) await tick(10)
  expect(ok()).toBe(true)
}
const dir = (n: string) => mkdtempSync(join(tmpdir(), `auto-resume-${n}-`))
const project = () => getRepo().createProject({ name: 'Alpha', path: dir('p') })
const start = async (projectId: string, title = 'A') => {
  const n = runs.length
  const t = await startThread({ projectId, title, prompt: `Aufgabe ${title}`, harness: 'claude-code', startedBy: 'user' })
  await until(() => runs.length > n && !!getRepo().getThread(t.id)!.sessionId)
  return t.id
}
const thread = (id: string) => getRepo().getThread(id)!
const messages = (id: string) => getRepo().listMessages(thread(id).projectId, id, 1000)

/** Hard end of the app: what the settings and the database say at that moment is all the next start gets. */
async function crash(ids: string[]): Promise<void> {
  const db = getRepo().db
  const settings = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
  const threads = ids.map((id) => thread(id))
  const decisions = db.prepare("SELECT id FROM decisions WHERE status = 'open'").all() as { id: string }[]
  const deliveries = ids.flatMap((id) => messages(id)).map((m) => ({ id: m.id, meta: m.meta }))
  for (const id of ids) await stopThread(id)
  db.prepare('DELETE FROM settings').run()
  for (const s of settings) db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(s.key, s.value)
  for (const t of threads) getRepo().updateThread(t.id, { status: t.status, stepText: t.stepText })
  for (const d of decisions) db.prepare("UPDATE decisions SET status = 'open', answer = NULL WHERE id = ?").run(d.id)
  for (const m of deliveries) getRepo().updateMessage(m.id, { meta: m.meta })
}

beforeEach(() => {
  initContext({ dataDir: dir('data'), deviceName: 'test' })
  runs = []
  resumeTiming.gapMs = 1
  coordinatorRetry.pauseMs = 1
  setAdapterForTests('claude-code', fake)
  setMcpEndpointResolver((s) => ({ url: `http://127.0.0.1:1/mcp?project=${s.projectId}`, token: 't' }))
})
afterEach(async () => {
  for (const r of runs) finish(r.q, { type: 'exit', code: 0 })
  await tick()
  setAdapterForTests('claude-code', null)
  setAdapterForTests('codex', null)
  setMcpEndpointResolver(null)
})

describe('ended from outside while the app runs', () => {
  it('is interrupted with a readable sentence, not failed, and offers the button', async () => {
    const id = await start(project().id)
    finish(runs[0].q, { type: 'text', text: 'Zwischenstand' }, KILLED)
    await waitForThreadIdle(id)
    expect(thread(id).status).toBe('stopped')
    expect(messages(id).filter((m) => m.kind === 'error')).toEqual([])
    expect(messages(id).some((m) => m.content.startsWith('Der Lauf wurde unterbrochen: Claude Code wurde von außen beendet'))).toBe(true)
    expect(getRepo().listMessages(thread(id).projectId, null).some((m) => m.content.includes('fehlgeschlagen'))).toBe(false)
    expect(interruptedNotice()!.threads.map((t) => t.threadId)).toEqual([id])
  })

  it('also when background work was still running after a result; an error result stays a failure', async () => {
    const p = project().id
    const a = await start(p)
    finish(runs[0].q, { type: 'result', text: 'Ich warte noch auf die Reviews.' }, KILLED)
    const b = await start(p, 'B')
    finish(runs[1].q, { type: 'result', text: 'kaputt', isError: true }, KILLED)
    const c = await start(p, 'C')
    finish(runs[2].q, { type: 'error', message: 'boom' }, { type: 'exit', code: 1 })
    for (const id of [a, b, c]) await waitForThreadIdle(id)
    expect([a, b, c].map((id) => thread(id).status)).toEqual(['stopped', 'failed', 'failed'])
  })

  it('keeps a message that was waiting and delivers it once', async () => {
    const id = await start(project().id)
    await sendToThread(id, 'Bitte auch Blau')
    finish(runs[0].q, { type: 'text', text: 'x' }, KILLED)
    await waitForThreadIdle(id)
    expect(runs).toHaveLength(1) // no new process on its own
    collectInterruptedAtStartup()
    expect(await autoResumeInterrupted()).toBe(1)
    await until(() => runs.length === 2)
    expect(runs[1].input.resumeSessionId).toBe('s1')
    expect(runs[1].input.prompt.match(/Bitte auch Blau/g)).toHaveLength(1)
    expect(messages(id).find((m) => m.content === 'Bitte auch Blau')!.meta.delivery).toBe('delivered')
  })
})

describe('after a crash', () => {
  it('stopped by the user after it continued: no notice that offers it again', async () => {
    const id = await start(project().id)
    await crash([id])
    collectInterruptedAtStartup()
    expect(await autoResumeInterrupted()).toBe(1)
    await until(() => runs.length === 2)
    await stopThread(id)
    expect(thread(id).status).toBe('stopped')
    expect(interruptedNotice()).toBeNull()
  })

  it('a message with another harness right after the start: only this one run', async () => {
    setAdapterForTests('codex', { ...fake, id: 'codex', detect: async () => ({ ...(await fake.detect()), id: 'codex' }) })
    const id = await start(project().id)
    await crash([id])
    collectInterruptedAtStartup()
    const sent = sendToThread(id, 'Weiter mit Codex', { harness: 'codex' })
    expect(await autoResumeInterrupted()).toBe(0)
    await sent
    await until(() => runs.length === 2)
    await tick()
    expect(runs).toHaveLength(2)
    expect(runs[1].input.prompt).toContain('Weiter mit Codex')
  })

  it('work location on another machine: only the button, the CLI there may still work', async () => {
    const p = project().id
    const id = await start(p)
    getRepo().db.prepare("UPDATE projects SET location = 'ssh:server' WHERE id = ?").run(p)
    finish(runs[0].q, KILLED)
    await waitForThreadIdle(id)
    collectInterruptedAtStartup()
    expect(await autoResumeInterrupted()).toBe(0)
    expect(interruptedNotice()!.threads.map((t) => t.threadId)).toEqual([id])
  })

  it('running threads continue in their session and folder, stopped ones stay stopped', async () => {
    const p = project().id
    const a = await start(p)
    const b = await start(p, 'B')
    await stopThread(b)
    const cwd = runs[0].input.location.cwd
    await crash([a])
    expect(collectInterruptedAtStartup()).toBe(1)
    expect(interruptedNotice()).toBeNull() // continues anyway, no button needed
    expect(await autoResumeInterrupted()).toBe(1)
    await until(() => runs.length === 3)
    expect(runs[2].input).toMatchObject({ threadId: a, resumeSessionId: 's1', location: { cwd } })
    expect(thread(b).status).toBe('stopped')
    // Once only
    expect(await autoResumeInterrupted()).toBe(0)
    expect(runs).toHaveLength(3)
  })

  it('an open card is asked again', async () => {
    const id = await start(project().id)
    runs[0].q.push({ type: 'text', text: 'Frage kommt' })
    createDecision({ projectId: thread(id).projectId, threadId: id, kind: 'choice', question: 'Rot oder Blau?', options: [{ id: 'r', label: 'Rot' }, { id: 'b', label: 'Blau' }] })
    await tick()
    await crash([id])
    collectInterruptedAtStartup()
    await autoResumeInterrupted()
    await until(() => runs.length === 2)
    expect(runs[1].input.prompt).toContain('Rot oder Blau? (Rot / Blau)')
  })

  it('after repeated crashes only the button is left; continuing by hand starts counting again', async () => {
    const id = await start(project().id)
    for (const n of [1, 2]) {
      await crash([id])
      collectInterruptedAtStartup()
      expect(await autoResumeInterrupted()).toBe(1)
      await until(() => runs.length === n + 1)
    }
    await crash([id])
    collectInterruptedAtStartup()
    expect(await autoResumeInterrupted()).toBe(0)
    expect(interruptedNotice()!.threads.map((t) => t.threadId)).toEqual([id])
    await resumeThread(id, undefined, undefined, { by: 'user' })
    await until(() => runs.length === 4)
    await crash([id])
    collectInterruptedAtStartup()
    expect(await autoResumeInterrupted()).toBe(1)
  })

  it('states this app never ran (synced, copied data folder) are not started', async () => {
    const p = project()
    const synced = getRepo().createThread({ projectId: p.id, title: 'Fremd', harness: 'claude-code', status: 'running' })
    getRepo().updateThread(synced.id, { worktreePath: p.path })
    const copied = getRepo().createThread({ projectId: p.id, title: 'Kopie', harness: 'claude-code', status: 'running' })
    getRepo().updateThread(copied.id, { worktreePath: p.path })
    getRepo().setSetting('threads.activeRuns', { dir: '/anderer/ordner', value: { [copied.id]: { owner: 1 } } })
    collectInterruptedAtStartup()
    expect(await autoResumeInterrupted()).toBe(0)
    expect(runs).toHaveLength(0)
  })
})

describe('after a normal quit', () => {
  it('running threads continue as often as the app is quit, the message in between is not lost', async () => {
    const id = await start(project().id)
    await sendToThread(id, 'Noch etwas')
    for (const n of [1, 2, 3, 4]) {
      rememberRunningAtQuit()
      await stopAllThreads()
      expect(thread(id).status).toBe('stopped')
      collectInterruptedAtStartup()
      expect(await autoResumeInterrupted()).toBe(1)
      await until(() => runs.length === n + 1)
    }
    expect(runs[1].input.prompt).toContain('Noch etwas')
    expect(runs[3].input.prompt).not.toContain('Noch etwas\n\nNoch etwas')
  })
})

describe('old process of a crashed app', () => {
  const children: ChildProcess[] = []
  const child = async (code = 'setInterval(() => {}, 1000)') => {
    const c = spawn(process.execPath, ['-e', `${code}; console.log('ok')`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'ignore'] })
    children.push(c)
    await new Promise((r) => c.stdout!.once('data', r))
    return c
  }
  /** A pid that certainly does not exist anymore. */
  const deadPid = async () => {
    const c = await child('0')
    await new Promise((r) => (c.exitCode !== null ? r(0) : c.once('exit', r)))
    return c.pid!
  }
  afterEach(() => children.splice(0).forEach((c) => c.kill('SIGKILL')))

  it.skipIf(process.platform === 'win32')('is ended by pid and start time before the thread continues, even if it ignores SIGTERM', async () => {
    const owner = await deadPid()
    const c = await child(`process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)`)
    const started = (await startOf(c.pid!))!
    expect(await endLeftover({ owner, pid: c.pid, started }, 300)).toBe(true)
    if (!c.signalCode) await new Promise((r) => (c.once('exit', r), setTimeout(r, 2000)))
    expect(c.signalCode).toBe('SIGKILL')
  })

  it.skipIf(process.platform === 'win32')('foreign processes stay untouched: reused pid, unknown start time, app still alive', async () => {
    const owner = await deadPid()
    const c = await child()
    expect(await endLeftover({ owner, pid: c.pid, started: 'Mon Jan  1 00:00:00 2024' })).toBe(true)
    expect(await endLeftover({ owner, pid: c.pid })).toBe(false)
    expect(await endLeftover({ owner: process.pid, pid: c.pid, started: (await startOf(c.pid!))! })).toBe(false)
    expect(await endLeftover({ owner, remote: true })).toBe(false)
    expect(await endLeftover({ owner, spawned: true })).toBe(false) // crashed before the pid was known
    expect(await endLeftover({ owner })).toBe(true) // no harness started yet
    await tick(50)
    expect(c.exitCode === null && c.signalCode === null).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('stopped while waiting for it: the harness does not start, the waiting message does not go out later', async () => {
    const id = await start(project().id)
    await sendToThread(id, 'Bitte auch Blau')
    await crash([id])
    const c = await child(`process.on('SIGTERM', () => setTimeout(() => process.exit(0), 700)); setInterval(() => {}, 1000)`)
    getRepo().setSetting('threads.activeRuns', { dir: getCtx().dataDir, value: { [id]: { owner: await deadPid(), pid: c.pid, started: await startOf(c.pid!) } } })
    collectInterruptedAtStartup()
    await resumeThread(id)
    await stopThread(id)
    expect(runs).toHaveLength(1)
    expect(messages(id).find((m) => m.content === 'Bitte auch Blau')!.meta.delivery).toBe('dropped')
  })

  it('a finished run does not put its process on the record of the next one', async () => {
    let current = 1
    noteRun('thr_a')
    noteRunProcess('thr_a', () => (current === 1 ? GONE : undefined))
    current = 2
    noteRun('thr_a')
    noteSpawn('thr_a')
    await tick(1200) // first look again after 1 s
    expect(getRepo().getSetting('threads.activeRuns', null)).toEqual({ dir: getCtx().dataDir, value: { thr_a: { owner: process.pid, spawned: true } } })
  })

  it('still on record if the app ends again before it is gone', async () => {
    const c = await child()
    const record = { owner: process.pid, pid: c.pid, started: 'x' }
    getRepo().setSetting('threads.activeRuns', { dir: getCtx().dataDir, value: { thr_a: record, thr_b: { owner: process.pid, pid: GONE } } })
    collectInterruptedAtStartup()
    await tick()
    expect(getRepo().getSetting('threads.activeRuns', null)).toMatchObject({ value: { thr_a: record } })
    expect(Object.keys(getRepo().getSetting<{ value: object }>('threads.activeRuns', { value: {} }).value)).toEqual(['thr_a'])
  })

  it('if it may still be running, the thread does not continue by itself but offers the button', async () => {
    const id = await start(project().id)
    await crash([id])
    const c = await child()
    getRepo().setSetting('threads.activeRuns', { dir: getCtx().dataDir, value: { [id]: { owner: process.pid, pid: c.pid, started: 'x' } } })
    collectInterruptedAtStartup()
    expect(await autoResumeInterrupted()).toBe(0)
    expect(runs).toHaveLength(1)
    expect(interruptedNotice()!.threads.map((t) => t.threadId)).toEqual([id])
  })
})

describe('coordinator', () => {
  const chat = (projectId: string) => getRepo().listMessages(projectId, null)
  it('ended from outside: tries once more right away, without an error in the chat', async () => {
    const p = project().id
    sendChat(p, 'Wie steht es?')
    await until(() => runs.length === 1)
    finish(runs[0].q, KILLED)
    await until(() => runs.length === 2)
    expect(runs[1].input.prompt).toContain('was cut off from outside')
    finish(runs[1].q, { type: 'text', text: 'Alles gut.' }, { type: 'result', text: 'Alles gut.' }, { type: 'exit', code: 0 })
    await waitForCoordinatorIdle(p)
    expect(chat(p).filter((m) => m.kind === 'error')).toEqual([])
    expect(chat(p).filter((m) => m.content === 'Alles gut.')).toHaveLength(1)
    expect(resumeCoordinatorTurns()).toBe(0)
  })

  it('does not continue by itself while the old process may still run', async () => {
    const p = project().id
    getRepo().setSetting('threads.activeRuns', { dir: getCtx().dataDir, value: { [`coordinator:${p}`]: { owner: process.pid, spawned: true } } })
    getRepo().setSetting(`coordinator.openTurn.${p}`, { dir: getCtx().dataDir, value: { texts: ['Wie steht es?'], ids: [], tries: 0 } })
    collectInterruptedAtStartup()
    expect(resumeCoordinatorTurns()).toBe(1)
    await waitForCoordinatorIdle(p)
    expect(runs).toHaveLength(0)
    expect(chat(p).at(-1)!.content).toContain('Schreib noch einmal')
  })

  it('unanswered messages are answered after the restart, at most twice', async () => {
    const p = project().id
    noteRun(`coordinator:${p}`)
    const open = (tries: number) => getRepo().setSetting(`coordinator.openTurn.${p}`, { dir: getCtx().dataDir, value: { texts: ['Wie steht es?'], ids: [], tries } })
    open(0)
    expect(resumeCoordinatorTurns()).toBe(1)
    await until(() => runs.length === 1)
    expect(runs[0].input.prompt).toContain('Wie steht es?')
    // While it runs it is still on record for the next start
    expect(getRepo().getSetting<{ value: { tries: number } } | null>(`coordinator.openTurn.${p}`, null)!.value.tries).toBe(1)
    finish(runs[0].q, { type: 'result', text: 'Gut.' }, { type: 'exit', code: 0 })
    await waitForCoordinatorIdle(p)
    expect(getRepo().getSetting(`coordinator.openTurn.${p}`, null)).toBeNull()
    open(2)
    expect(resumeCoordinatorTurns()).toBe(0)
    expect(chat(p).at(-1)!.content).toContain('Schreib noch einmal')
  })
})
