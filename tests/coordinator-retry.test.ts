// Koordinator ohne Netz: die CLI meldet api_retry – der Chat erklärt das einmal je Zug, statt stumm zu warten.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@anthropic-ai/claude-agent-sdk', async (orig) => {
  const real = await orig<typeof import('@anthropic-ai/claude-agent-sdk')>()
  return {
    ...real,
    query: () =>
      (async function* () {
        yield { type: 'system', subtype: 'init', session_id: 'sess-k' }
        for (const attempt of [1, 2, 3]) yield { type: 'system', subtype: 'api_retry', attempt, max_retries: 10, retry_delay_ms: 1, error_status: null, error: 'unknown' }
        yield { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'Bin wieder da.' }] } }
        yield { type: 'result', subtype: 'success', session_id: 'sess-k' }
      })()
  }
})

import { getRepo, initContext } from '../src/main/context'
import { isCoordinatorBusy, sendChat } from '../src/main/coordinator/coordinator'

describe('Koordinator: API-Wiederholungen', () => {
  it('meldet Wiederholungen genau einmal und antwortet danach normal', async () => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-koretry-')), deviceName: 'Test' })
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
  })
})
