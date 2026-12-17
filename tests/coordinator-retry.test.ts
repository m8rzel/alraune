// Koordinator ohne Netz: die CLI meldet Wiederholungen – der Chat erklärt das einmal je Zug, statt stumm zu warten.
// Läuft über den Harness-Adapter (wie jede Harness), hier mit einem Fake-Adapter für Claude Code.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { isCoordinatorBusy, sendChat } from '../src/main/coordinator/coordinator'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { setMcpEndpointResolver } from '../src/main/mcp/endpoint'

const inputs: HarnessRunInput[] = []
const fake: HarnessAdapter = {
  id: 'claude-code',
  detect: async () => ({ id: 'claude-code', label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected', detail: null, models: [] }),
  start(input) {
    inputs.push(input)
    const q = new AsyncQueue<HarnessEvent>()
    const script: HarnessEvent[] = [
      { type: 'session', sessionId: 'sess-k' },
      ...[1, 2, 3].map((attempt) => ({ type: 'retry', attempt, maxRetries: 10 }) as HarnessEvent),
      { type: 'text', text: 'Bin wieder da.' },
      { type: 'result', text: 'Bin wieder da.' },
      { type: 'exit', code: 0 }
    ]
    void (async () => {
      for (const e of script) {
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

describe('Koordinator: API-Wiederholungen', () => {
  it('meldet Wiederholungen genau einmal und antwortet danach normal', async () => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-koretry-')), deviceName: 'Test' })
    setAdapterForTests('claude-code', fake)
    setMcpEndpointResolver((s) => ({ url: `http://127.0.0.1:1/mcp?project=${s.projectId}&role=${s.role}`, token: 't' }))
    const p = getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-koretry-p-')) })
    sendChat(p.id, 'Hallo')
    const t0 = Date.now()
    while ((isCoordinatorBusy(p.id) || t0 + 50 > Date.now()) && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 10))
    const msgs = getRepo().listMessages(p.id, null)
    const retry = msgs.filter((m) => m.meta.retry === true)
    expect(retry).toHaveLength(1)
    expect(retry[0].content).toBe('Der Koordinator erreicht die API gerade nicht und versucht es erneut (bis zu 10×). Prüfe Netz, VPN oder Proxy – mit Stopp brichst du ab.')
    expect(msgs.some((m) => m.role === 'coordinator' && m.content === 'Bin wieder da.')).toBe(true)
    expect(msgs.some((m) => m.kind === 'error')).toBe(false)
    // Standard ohne eigene Wahl: Claude Code, als Koordinator-Lauf (nur lesend) mit dem Koordinator-Bezug des MCP-Servers
    expect(inputs[0]).toMatchObject({ role: 'coordinator', projectId: p.id, extraMcp: [] })
    expect(inputs[0].mcp.url).toContain('role=coordinator')
  })
})
