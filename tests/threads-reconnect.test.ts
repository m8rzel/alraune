// Lid closed, Wi-Fi gone: threads wait for the internet and continue by themselves instead of failing.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { setOnlineProbe } from '../src/main/net/online'
import { autoResumeInterrupted, collectInterruptedAtStartup, rememberRunningAtQuit } from '../src/main/threads/interrupted'
import { noteSleep, noteWake, runningThreadIds, sendToThread, startThread, stopThread } from '../src/main/threads/manager'
import { autoResumeList } from '../src/main/threads/run-record'
import { isConnectionError, setReconnectTiming, waitingForConnection } from '../src/main/threads/reconnect'

const inputs: HarnessRunInput[] = []
let scripts: HarnessEvent[][] = []
/** A script without 'exit' hangs until stop(). */
const fake: HarnessAdapter = {
  id: 'claude-code',
  detect: async () => ({ id: 'claude-code', label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected', detail: null, models: [] }),
  start(input): HarnessRun {
    inputs.push(input)
    const q = new AsyncQueue<HarnessEvent>()
    const script = scripts.shift() ?? [{ type: 'text', text: 'fertig' }, { type: 'result', text: 'fertig' }, { type: 'exit', code: 0 }]
    for (const e of script) q.push(e)
    if (script.some((e) => e.type === 'exit')) q.close()
    return { events: q, pid: 2 ** 30, stop: async () => (q.push({ type: 'exit', code: null }), q.close()) }
  }
}
const cut = (message = 'API Error: Unable to connect to API (ECONNRESET)', before: HarnessEvent[] = []): HarnessEvent[] => [
  { type: 'session', sessionId: 'sess-1' },
  ...before,
  { type: 'error', message },
  { type: 'result', text: message, isError: true },
  { type: 'exit', code: 1 }
]
const until = async (ok: () => boolean) => {
  for (const t0 = Date.now(); !ok(); ) {
    if (Date.now() - t0 > 4000) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
let online = true
let projectId = ''
const start = async () => (await startThread({ projectId, title: 'N', prompt: 'Aufgabe', harness: 'claude-code', startedBy: 'user' })).id
const status = (id: string) => getRepo().getThread(id)!.status
const msgs = (id: string) => getRepo().listMessages(projectId, id)

beforeEach(() => {
  inputs.length = 0
  scripts = []
  online = true
  setOnlineProbe(() => online)
  setReconnectTiming({ tickMs: 5, settleMs: 5, delaysMs: [10, 10, 10], stallMs: 60 })
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-reconnect-')), deviceName: 'test' })
  setAdapterForTests('claude-code', fake)
  projectId = getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-reconnect-p-')) }).id
})
afterEach(async () => {
  for (const id of waitingForConnection()) await stopThread(id)
  setAdapterForTests('claude-code', null)
  setOnlineProbe(null)
  setReconnectTiming(null)
})

describe('threads after a lost connection', () => {
  it('waits while offline and continues the session once back online, without any error', async () => {
    online = false
    scripts.push(cut('API Error: Unable to connect to API (ConnectionRefused)', [{ type: 'text', text: 'halb' }]))
    const id = await start()
    await until(() => status(id) === 'queued')
    await pause(60)
    expect(inputs).toHaveLength(1) // nothing is tried while offline
    expect(getRepo().getThread(id)!.stepText).toBe('Kein Internet – geht von selbst weiter')
    expect(runningThreadIds(projectId)).toEqual([id])
    online = true
    await until(() => status(id) === 'done')
    expect(inputs[1]).toMatchObject({ resumeSessionId: 'sess-1', prompt: 'The connection was interrupted. Continue where you left off.' })
    expect(msgs(id).some((m) => m.kind === 'error')).toBe(false)
    expect(getRepo().listMessages(projectId, null).some((m) => m.meta.status === 'failed')).toBe(false)
    expect(msgs(id).filter((m) => m.meta.reconnect).map((m) => m.meta.reconnect)).toEqual(['waiting', 'back'])
  })

  it('several threads all continue', async () => {
    online = false
    scripts.push(cut(), cut(), cut())
    const ids = [await start(), await start(), await start()]
    await until(() => ids.every((id) => status(id) === 'queued'))
    online = true
    await until(() => ids.every((id) => status(id) === 'done'))
    expect(inputs).toHaveLength(6)
  })

  it('sends the task again if nothing came back before the abort', async () => {
    scripts.push(cut())
    const id = await start()
    await until(() => status(id) === 'done')
    expect(inputs[1].prompt).toBe('Aufgabe')
  })

  it('online but provider unreachable: gives up after the last attempt and shows the error once', async () => {
    scripts.push(cut(), cut(), cut(), cut())
    const id = await start()
    await until(() => status(id) === 'failed')
    expect(inputs).toHaveLength(4)
    expect(msgs(id).filter((m) => m.kind === 'error')).toHaveLength(1)
    expect(msgs(id).filter((m) => m.meta.reconnect === 'waiting')).toHaveLength(1)
  })

  it('other errors still fail right away', async () => {
    scripts.push(cut('Invalid model name'))
    const id = await start()
    await until(() => status(id) === 'failed')
    expect(inputs).toHaveLength(1)
  })

  it('Stop ends the waiting for good', async () => {
    online = false
    scripts.push(cut())
    const id = await start()
    await until(() => status(id) === 'queued')
    await stopThread(id)
    online = true
    await pause(60)
    expect(status(id)).toBe('stopped')
    expect(inputs).toHaveLength(1)
  })

  it('a message while waiting starts the thread together with the task that had not gone out', async () => {
    online = false
    scripts.push(cut())
    const id = await start()
    await until(() => status(id) === 'queued')
    online = true
    await sendToThread(id, 'und noch das', { from: 'user' })
    await until(() => status(id) === 'done')
    await pause(40)
    expect(inputs).toHaveLength(2)
    expect(inputs[1].prompt).toBe('Aufgabe\n\nund noch das')
  })

  it('aborted by sleep: continues even if the message does not mention the network', async () => {
    scripts.push([{ type: 'session', sessionId: 'sess-1' }, { type: 'text', text: 'arbeite' }])
    const id = await start()
    await until(() => msgs(id).some((m) => m.content === 'arbeite'))
    noteSleep()
    noteWake()
    await until(() => status(id) === 'done') // no sign of life after waking up: ended and continued
    expect(inputs).toHaveLength(2)
    expect(inputs[1].resumeSessionId).toBe('sess-1')
    expect(msgs(id).some((m) => m.kind === 'error')).toBe(false)
  })

  it('after waking up, a running command is left alone', async () => {
    scripts.push([{ type: 'session', sessionId: 'sess-1' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'make' }, summary: 'make' }])
    const id = await start()
    await until(() => msgs(id).some((m) => m.kind === 'tool_use'))
    noteSleep()
    noteWake()
    await pause(150)
    expect(status(id)).toBe('running')
    expect(inputs).toHaveLength(1)
    await stopThread(id)
  })

  it('app ended while waiting: the thread continues by itself after the restart', async () => {
    online = false
    scripts.push(cut())
    const id = await start()
    await until(() => status(id) === 'queued')
    online = true
    collectInterruptedAtStartup()
    expect(await autoResumeInterrupted()).toBe(1)
    await until(() => status(id) !== 'queued' && status(id) !== 'stopped')
  })

  it('app quit while waiting: continues too, and does not count as a crash', async () => {
    online = false
    scripts.push(cut())
    const id = await start()
    await until(() => status(id) === 'queued')
    rememberRunningAtQuit()
    collectInterruptedAtStartup()
    expect(autoResumeList()).toEqual({ [id]: { crash: false } })
    await stopThread(id)
  })

  it('tells connection errors from other ones', () => {
    for (const m of ['getaddrinfo ENOTFOUND api.anthropic.com', 'stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses)', 'TypeError: fetch failed', 'client_loop: send disconnect: Broken pipe', 'API Error: Request timed out.'])
      expect(isConnectionError(m), m).toBe(true)
    for (const m of ['Invalid API key', 'connect ECONNRESET 127.0.0.1:4096', 'API Error: Connection refused', 'Claude Code exited with code 1'])
      expect(isConnectionError(m), m).toBe(false)
  })
})
