// Prewarming the coordinator: the process started in advance gets exactly the run input of the next turn (except for the
// message) – otherwise the adapter discards it and starts anew. Plus the Claude arguments for the prewarmed run.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { isCoordinatorBusy, prewarmChat, sendChat } from '../src/main/coordinator/coordinator'
import { buildClaudeCoordinatorArgs } from '../src/main/harness/claude-code'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { setMcpEndpointResolver } from '../src/main/mcp/endpoint'

const started: HarnessRunInput[] = []
const warmed: HarnessRunInput[] = []
const fake: HarnessAdapter = {
  id: 'claude-code',
  detect: async () => ({ id: 'claude-code', label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected', detail: null, models: [] }),
  prewarm(input) {
    warmed.push(input)
  },
  start(input) {
    started.push(input)
    const q = new AsyncQueue<HarnessEvent>()
    void (async () => {
      for (const e of [{ type: 'session', sessionId: 'sess-w' }, { type: 'text', text: 'Ok.' }, { type: 'result', text: 'Ok.' }, { type: 'exit', code: 0 }] as HarnessEvent[]) {
        await new Promise((r) => setTimeout(r, 1))
        q.push(e)
      }
      q.close()
    })()
    return { events: q, stop: async () => q.close() }
  }
}

afterAll(() => {
  setAdapterForTests('claude-code', null)
  setMcpEndpointResolver(null)
})

const waitIdle = async (projectId: string) => {
  const t0 = Date.now()
  while ((isCoordinatorBusy(projectId) || t0 + 50 > Date.now()) && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 10))
}
const withoutPrompt = ({ prompt: _p, ...rest }: HarnessRunInput) => rest

describe('Prewarming the coordinator', () => {
  it('prewarms after the turn with the input that the next turn uses', async () => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-kowarm-')), deviceName: 'Test' })
    setAdapterForTests('claude-code', fake)
    setMcpEndpointResolver((s) => ({ url: `http://127.0.0.1:1/mcp?project=${s.projectId}&role=${s.role}`, token: 't' }))
    const p = getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-kowarm-p-')) })

    sendChat(p.id, 'Erste Frage')
    await waitIdle(p.id)
    // after the turn: prewarmed, namely with the session of the turn
    expect(warmed).toHaveLength(1)
    expect(warmed[0]).toMatchObject({ threadId: `coordinator:${p.id}`, role: 'coordinator', resumeSessionId: 'sess-w', prompt: '' })

    sendChat(p.id, 'Zweite Frage')
    await waitIdle(p.id)
    expect(started).toHaveLength(2)
    expect(started[1].prompt).toContain('Zweite Frage')
    expect(withoutPrompt(started[1])).toEqual(withoutPrompt(warmed[0]))
  })

  it('does not prewarm while a turn is running', async () => {
    const p = getRepo().createProject({ name: 'Demo 2', path: mkdtempSync(join(tmpdir(), 'leitstand-kowarm-p-')) })
    const before = warmed.length
    sendChat(p.id, 'Frage')
    prewarmChat(p.id)
    expect(warmed.length).toBe(before)
    await waitIdle(p.id)
    expect(warmed.length).toBe(before + 1)
  })

  it('does not prewarm if the harness cannot prewarm', async () => {
    const p = getRepo().createProject({ name: 'Demo 3', path: mkdtempSync(join(tmpdir(), 'leitstand-kowarm-p-')) })
    setAdapterForTests('claude-code', { ...fake, prewarm: undefined })
    const before = warmed.length
    prewarmChat(p.id)
    expect(warmed.length).toBe(before)
    setAdapterForTests('claude-code', fake)
  })

  it('Claude arguments: when prewarmed the message comes as stream-json via stdin', () => {
    const base = { threadId: 'coordinator:p', projectId: 'p', role: 'coordinator', location: { kind: 'local', cwd: '/tmp' }, prompt: '', systemContext: '', model: null, effort: null, resumeSessionId: null, mcp: null, extraMcp: [] } as unknown as HarnessRunInput
    const warm = buildClaudeCoordinatorArgs(base, undefined, true)
    expect(warm).toEqual(expect.arrayContaining(['--input-format', 'stream-json']))
    expect(buildClaudeCoordinatorArgs(base)).not.toContain('--input-format')
    // prewarmed, the coordinator stays read-only: the same tool and permission arguments as cold
    const cold = buildClaudeCoordinatorArgs(base)
    const i = warm.indexOf('--input-format')
    expect([...warm.slice(0, i), ...warm.slice(i + 2)]).toEqual(cold)
    expect(warm).toEqual(expect.arrayContaining(['--permission-mode', 'default', '--disallowedTools', 'Bash,Edit,Write,MultiEdit,NotebookEdit,CronCreate,CronDelete,CronList,ScheduleWakeup']))
  })
})
