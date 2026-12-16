// Kontingent-Parser (echte Ausgabeformen von Claude Code 2.1.348 und Codex 0.178.0), Verbrauch, Ollama-Aufteilung.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ClaudeStreamParser } from '../src/main/harness/claude-code'
import { readCodexQuota } from '../src/main/quota/codex'
import { splitOllamaModels } from '../src/main/quota/ollama'
import { lastCodexSnapshot, parseClaudeRateLimitEvent, parseCodexTokenCountLine, weekUsage, windowLabelFromMinutes } from '../src/main/quota/parse'
import { setQuotaSink } from '../src/main/quota/sink'

const CLAUDE_EVENT = {
  type: 'rate_limit_event',
  rate_limit_info: {
    status: 'allowed',
    resetsAt: 1797577200,
    rateLimitType: 'seven_day',
    overageStatus: 'rejected',
    unifiedWindows: { seven_day: { utilization: 0.09, resetsAt: 1797577200, status: 'allowed' } }
  },
  written_at: '2026-12-16T17:02:03.915Z'
}
const CODEX_LINE = JSON.stringify({
  timestamp: '2026-12-16T17:49:10.000Z',
  type: 'event_msg',
  payload: {
    type: 'token_count',
    info: { total_token_usage: { input_tokens: 54042 } },
    rate_limits: { limit_id: 'codex', primary: { used_percent: 12.5, window_minutes: 43200, resets_at: 1800031718 }, secondary: null, plan_type: 'free', rate_limit_reached_type: null }
  }
})

describe('Kontingent-Parser', () => {
  it('Claude rate_limit_event → Füllstand 7 Tage', () => {
    const s = parseClaudeRateLimitEvent(CLAUDE_EVENT)!
    expect(s.status).toBe('allowed')
    expect(s.windows).toEqual([{ label: '7 Tage', usedPercent: 9, resetsAt: new Date(1797577200 * 1000).toISOString() }])
    expect(s.limitedUntil).toBeNull()
    const rej = parseClaudeRateLimitEvent({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1797577200, rateLimitType: 'five_hour' } })!
    expect(rej.limitedUntil).toBe(new Date(1797577200 * 1000).toISOString())
    expect(rej.windows[0]).toMatchObject({ label: '5 Stunden', usedPercent: null })
    expect(parseClaudeRateLimitEvent({ type: 'result' })).toBeNull()
  })

  it('Claude-Parser meldet Füllstand und Token über den Seitenkanal', () => {
    const got: unknown[] = []
    setQuotaSink({ snapshot: (h, s) => got.push([h, s.windows.length]), usage: (h, u) => got.push([h, u]) })
    const p = new ClaudeStreamParser()
    p.parse(CLAUDE_EVENT)
    p.parse({ type: 'result', subtype: 'success', result: 'hi', usage: { input_tokens: 2, cache_read_input_tokens: 10, output_tokens: 5 } })
    setQuotaSink(null)
    expect(got).toEqual([
      ['claude-code', 1],
      ['claude-code', { inputTokens: 12, outputTokens: 5 }]
    ])
  })

  it('Codex token_count → Fenster 30 Tage, Plan, Limit erreicht', () => {
    const s = parseCodexTokenCountLine(CODEX_LINE)!
    expect(s.windows).toEqual([{ label: '30 Tage', usedPercent: 12.5, resetsAt: new Date(1800031718 * 1000).toISOString() }])
    expect(s.plan).toBe('free')
    expect(s.status).toBe('allowed')
    const full = parseCodexTokenCountLine(CODEX_LINE.replace('"rate_limit_reached_type":null', '"rate_limit_reached_type":"primary"'))!
    expect(full.status).toBe('rejected')
    expect(full.limitedUntil).toBe(new Date(1800031718 * 1000).toISOString())
    expect(lastCodexSnapshot(`kaputt\n${CODEX_LINE}\n{"type":"event_msg","payload":{"type":"agent_message"}}\n`)?.windows[0].usedPercent).toBe(12.5)
    expect(windowLabelFromMinutes(300)).toBe('5 Stunden')
    expect(windowLabelFromMinutes(10080)).toBe('7 Tage')
  })

  it('liest die neueste Codex-Logdatei', () => {
    const home = mkdtempSync(join(tmpdir(), 'codex-home-'))
    const dir = join(home, 'sessions', '2026', '12', '16')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'rollout-2026-12-16T10-00-00-a.jsonl'), CODEX_LINE.replace('12.5', '1') + '\n')
    writeFileSync(join(dir, 'rollout-2026-12-16T18-00-00-b.jsonl'), CODEX_LINE + '\n')
    expect(readCodexQuota(home)?.windows[0].usedPercent).toBe(12.5)
    expect(readCodexQuota(join(home, 'gibtsnicht'))).toBeNull()
  })

  it('Verbrauch der Woche aus eigenen Events, ohne Daten null statt 0', () => {
    const now = Date.parse('2026-12-16T12:00:00Z')
    const ev = (type: string, payload: Record<string, unknown>, daysAgo: number) => ({ id: 'e', projectId: null, threadId: null, type, payload, createdAt: new Date(now - daysAgo * 86400000).toISOString() })
    const events = [
      ev('thread.run', { harness: 'claude-code', costUsd: 0.5 }, 1),
      ev('thread.run', { harness: 'claude-code', costUsd: 0.25 }, 2),
      ev('thread.run', { harness: 'claude-code', costUsd: 9 }, 9),
      ev('harness.usage', { harness: 'claude-code', inputTokens: 100, outputTokens: 7 }, 1),
      ev('thread.run', { harness: 'codex' }, 1)
    ]
    expect(weekUsage(events, 'claude-code', now)).toEqual({ runs: 2, costUsd: 0.75, inputTokens: 100, outputTokens: 7 })
    expect(weekUsage(events, 'codex', now)).toEqual({ runs: 1, costUsd: null, inputTokens: null, outputTokens: null })
  })

  it('Ollama: reine Embedding-Modelle zählen nicht als Chat-Modelle', () => {
    expect(
      splitOllamaModels({ models: [{ name: 'qwen3-embedding:0.6b', capabilities: ['tools', 'thinking', 'embedding'] }, { name: 'qwen3-coder', capabilities: ['completion', 'tools'] }, { name: 'alt' }] })
    ).toEqual({ models: ['qwen3-coder', 'alt'], embeddingOnly: ['qwen3-embedding:0.6b'] })
  })
})
