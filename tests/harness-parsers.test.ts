// Parser aller vier Adapter an Beispielzeilen.
// Claude-Code-Zeilen sind gekürzte echte Ausgaben von claude 2.1.348; Codex, Gemini und OpenCode nach offizieller Doku.
import { describe, expect, it } from 'vitest'
import { CLAUDE_MCP_TOOL_TIMEOUT, ClaudeStreamParser, buildClaudeArgs, claudeAllowedTools, claudeMcpConfig } from '../src/main/harness/claude-code'
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexJsonParser, buildCodexArgs, codexAuthHint, codexExtraMcp, codexFallbackModel, codexSecretEnvArgs, isCodexNotice } from '../src/main/harness/codex'
import { GeminiStreamParser, buildGeminiArgs, geminiSettings } from '../src/main/harness/gemini'
import { OpenCodeEventParser, OpenCodeSecretFiles, SseParser, opencodeConfig, splitModel } from '../src/main/harness/opencode'
import type { HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { LineSplitter, parseJsonLine, summarizeToolUse } from '../src/main/harness/util'

const parseAll = (lines: string[], p: { parse(o: Record<string, any>): HarnessEvent[] }) =>
  lines.flatMap((l) => {
    const o = parseJsonLine(l)
    return o ? p.parse(o) : []
  })

const baseInput: HarnessRunInput = {
  threadId: 'thr_1',
  projectId: 'prj_1',
  location: { kind: 'local', cwd: '/tmp' },
  prompt: '-Auftrag mit Minus',
  systemContext: 'KONTEXT',
  mcp: { url: 'http://127.0.0.1:5000/mcp?thread=thr_1', token: 'geheim' }
}

describe('Zeilen-Puffer', () => {
  it('hält unvollständige Zeilen zurück', () => {
    const s = new LineSplitter()
    expect(s.push('{"a":1}\n{"b":')).toEqual(['{"a":1}'])
    expect(s.push('2}\n\n')).toEqual(['{"b":2}'])
    expect(s.push('{"c":3}')).toEqual([])
    expect(s.flush()).toEqual(['{"c":3}'])
    expect(parseJsonLine('{"kaputt":')).toBeNull()
    expect(parseJsonLine('Warnung: irgendwas')).toBeNull()
  })
})

describe('Claude Code', () => {
  const lines = [
    '{"type":"system","subtype":"hook_started","hook_id":"x","session_id":"0bafaddc-62cc-4ffd-aad4-68d227471542"}',
    '{"type":"system","subtype":"init","cwd":"/tmp/x","session_id":"0bafaddc-62cc-4ffd-aad4-68d227471542","tools":["Bash","Read"],"model":"claude-haiku-5-5"}',
    '{"type":"stream_event","event":{"type":"message_start","message":{"id":"msg_1","role":"assistant","content":[]}},"session_id":"s","parent_tool_use_id":null}',
    '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Ich lege "}},"session_id":"s","parent_tool_use_id":null}',
    '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"die Datei an."}},"session_id":"s","parent_tool_use_id":null}',
    '{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"Ich lege die Datei an."}]},"parent_tool_use_id":null,"session_id":"s"}',
    '{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"tool_use","id":"toolu_01","name":"Write","input":{"file_path":"/tmp/x/hallo.txt","content":"Hallo"}}]},"parent_tool_use_id":null,"session_id":"s"}',
    '{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_01","type":"tool_result","content":"File created successfully at: /tmp/x/hallo.txt"}]},"parent_tool_use_id":null,"session_id":"s"}',
    '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_02","name":"Bash","input":{"command":"ls -la"}}]},"parent_tool_use_id":null}',
    '{"type":"user","message":{"content":[{"tool_use_id":"toolu_02","type":"tool_result","content":[{"type":"text","text":"Permission denied"}],"is_error":true}]},"parent_tool_use_id":null}',
    '{"type":"assistant","message":{"content":[{"type":"text","text":"Teilagent spricht"}]},"parent_tool_use_id":"toolu_99"}',
    '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_03","name":"TodoWrite","input":{"todos":[{"content":"Datei anlegen","status":"completed","activeForm":"x"},{"content":"Antworten","status":"in_progress","activeForm":"y"}]}}]},"parent_tool_use_id":null}',
    '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1797577200}}',
    '{"type":"system","subtype":"post_turn_summary","status_category":"review_ready"}',
    '{"type":"result","subtype":"success","is_error":false,"duration_ms":4688,"result":"fertig","session_id":"s","total_cost_usd":0.0085}'
  ]

  it('übersetzt stream-json in HarnessEvents', () => {
    const ev = parseAll(lines, new ClaudeStreamParser())
    expect(ev[0]).toEqual({ type: 'session', sessionId: '0bafaddc-62cc-4ffd-aad4-68d227471542' })
    expect(ev.filter((e) => e.type === 'session')).toHaveLength(1)
    expect(ev.filter((e) => e.type === 'text' && e.partial).map((e) => (e as any).text).join('')).toBe('Ich lege die Datei an.')
    expect(ev).toContainEqual({ type: 'text', text: 'Ich lege die Datei an.' })
    expect(ev).toContainEqual(expect.objectContaining({ type: 'tool_use', id: 'toolu_01', name: 'Write', summary: 'Schreibt hallo.txt' }))
    expect(ev).toContainEqual({ type: 'file_changed', path: '/tmp/x/hallo.txt' })
    expect(ev).toContainEqual({ type: 'tool_result', id: 'toolu_01', output: 'File created successfully at: /tmp/x/hallo.txt', isError: false })
    expect(ev).toContainEqual({ type: 'tool_result', id: 'toolu_02', output: 'Permission denied', isError: true })
    expect(ev).toContainEqual(expect.objectContaining({ type: 'tool_use', name: 'Bash', summary: '$ ls -la' }))
    expect(ev.some((e) => e.type === 'text' && e.text === 'Teilagent spricht')).toBe(false)
    expect(ev.some((e) => e.type === 'limit')).toBe(false)
    expect(ev.at(-1)).toEqual({ type: 'result', text: 'fertig', costUsd: 0.0085, durationMs: 4688, isError: false })
  })

  it('meldet Fehler-Ergebnis und Limit', () => {
    const ev = parseAll(
      [
        '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1797577200}}',
        '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Claude AI usage limit reached","duration_ms":10}'
      ],
      new ClaudeStreamParser()
    )
    expect(ev[0]).toMatchObject({ type: 'limit', resetsAt: new Date(1797577200 * 1000).toISOString() })
    expect(ev).toContainEqual(expect.objectContaining({ type: 'result', isError: true }))
  })

  it('Claude: Wiederholungen (api_retry) und von der CLI erzeugte API-Fehlertexte', () => {
    const ev = parseAll(
      [
        '{"type":"system","subtype":"api_retry","attempt":3,"max_retries":10,"retry_delay_ms":2332,"error_status":null,"error":"unknown"}',
        '{"type":"assistant","error":"server_error","isApiErrorMessage":true,"message":{"model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"API Error: Connection refused"}]}}',
        '{"type":"assistant","message":{"model":"claude-haiku","role":"assistant","content":[{"type":"text","text":"Hallo"}]}}'
      ],
      new ClaudeStreamParser()
    )
    expect(ev[0]).toEqual({ type: 'retry', attempt: 3, maxRetries: 10, delayMs: 2332, error: 'unknown' })
    expect(ev[1]).toEqual({ type: 'error', message: 'API Error: Connection refused' })
    expect(ev[2]).toEqual({ type: 'text', text: 'Hallo' })
    // synthetische Limit-Meldung: kein Antworttext, nur das limit-Ereignis
    const lim = parseAll(['{"type":"assistant","error":"rate_limit","isApiErrorMessage":true,"message":{"model":"<synthetic>","role":"assistant","content":[{"type":"text","text":"Limit erreicht"}]}}'], new ClaudeStreamParser())
    expect(lim.filter((e) => e.type === 'text' || e.type === 'error')).toEqual([])
    expect(lim.some((e) => e.type === 'limit')).toBe(true)
    // max_output_tokens: echte, nur abgeschnittene Modellantwort – bleibt Text
    const cut = parseAll(['{"type":"assistant","error":"max_output_tokens","message":{"model":"claude-haiku","role":"assistant","content":[{"type":"text","text":"Teil 1"}]}}'], new ClaudeStreamParser())
    expect(cut).toEqual([{ type: 'text', text: 'Teil 1' }])
  })

  it('baut die Argumente mit MCP, Rechte-Werkzeug und allowedTools', () => {
    const args = buildClaudeArgs({ ...baseInput, resumeSessionId: 'sess-1', model: 'opus' }, [], '/tmp/x/mcp.json')
    expect(args.slice(0, 5)).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'])
    expect(args).toEqual(expect.arrayContaining(['--resume', 'sess-1', '--model', 'opus', '--append-system-prompt', 'KONTEXT']))
    expect(args[args.indexOf('--mcp-config') + 1]).toBe('/tmp/x/mcp.json')
    expect(args.join(' ')).not.toContain('geheim') // Token nie in der Prozessliste
    const cfg = JSON.parse(claudeMcpConfig(baseInput))
    expect(cfg.mcpServers.leitstand).toEqual({ type: 'http', url: baseInput.mcp.url, headers: { Authorization: 'Bearer geheim' } })
    expect(args[args.indexOf('--permission-prompt-tool') + 1]).toBe('mcp__leitstand__permission_request')
    // allowedTools als letzte Option, kein Auftrag in den Argumenten (geht über stdin)
    expect(args.at(-2)).toBe('--allowedTools')
    expect(args.at(-1)).toContain('mcp__leitstand__checklist_set')
    expect(args.at(-1)).not.toContain('Bash')
    expect(args.at(-1)).not.toContain('permission_request')
    expect(args).not.toContain(baseInput.prompt)
    expect(claudeAllowedTools(false)).not.toContain('mcp__leitstand__checklist_set')
    const noMcp = buildClaudeArgs({ ...baseInput, mcp: { url: '', token: '' } })
    expect(noMcp).not.toContain('--mcp-config')
    expect(CLAUDE_MCP_TOOL_TIMEOUT).toBe('86400000')
  })
})

describe('Codex', () => {
  const lines = [
    '{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}',
    '{"type":"turn.started"}',
    '{"type":"item.completed","item":{"id":"item_0","type":"reasoning","text":"**Überlege**"}}',
    '{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","aggregated_output":"","exit_code":null,"status":"in_progress"}}',
    '{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","aggregated_output":"README.md\\n","exit_code":0,"status":"completed"}}',
    '{"type":"item.started","item":{"id":"item_2","type":"todo_list","items":[{"text":"Datei anlegen","completed":false},{"text":"Antworten","completed":false}]}}',
    '{"type":"item.completed","item":{"id":"item_3","type":"file_change","changes":[{"path":"/tmp/x/hallo.txt","kind":"add"}],"status":"completed"}}',
    '{"type":"item.started","item":{"id":"item_4","type":"mcp_tool_call","server":"leitstand","tool":"checklist_set","arguments":{"items":[]},"status":"in_progress"}}',
    '{"type":"item.completed","item":{"id":"item_4","type":"mcp_tool_call","server":"leitstand","tool":"checklist_set","arguments":{"items":[]},"result":{"content":[{"type":"text","text":"ok"}]},"status":"completed"}}',
    '{"type":"item.completed","item":{"id":"item_5","type":"agent_message","text":"fertig"}}',
    '{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122}}'
  ]
  it('übersetzt JSONL-Events', () => {
    const ev = parseAll(lines, new CodexJsonParser())
    expect(ev[0]).toEqual({ type: 'session', sessionId: '0199a213-81c0-7800-8aa1-bbab2a035a53' })
    expect(ev.filter((e) => e.type === 'tool_use' && e.id === 'item_1')).toHaveLength(1)
    expect(ev).toContainEqual(expect.objectContaining({ type: 'tool_use', id: 'item_1', name: 'shell', summary: '$ bash -lc ls' }))
    expect(ev).toContainEqual({ type: 'tool_result', id: 'item_1', output: 'README.md\n', isError: false })
    expect(ev).toContainEqual(expect.objectContaining({ type: 'tool_use', name: 'todo_list', input: { items: [{ text: 'Datei anlegen', completed: false }, { text: 'Antworten', completed: false }] } }))
    expect(ev).toContainEqual({ type: 'file_changed', path: '/tmp/x/hallo.txt' })
    expect(ev).toContainEqual(expect.objectContaining({ type: 'tool_use', name: 'mcp__leitstand__checklist_set' }))
    expect(ev).toContainEqual({ type: 'text', text: 'fertig' })
    expect(ev.at(-1)).toEqual({ type: 'result', text: 'fertig', inputTokens: 24763, outputTokens: 122 })
    expect(ev.some((e) => e.type === 'text' && e.text.includes('Überlege'))).toBe(false)
  })
  it('Websuche bekommt ein Schrittende (sonst bliebe der Schritt offen und Nachrichten während des Laufs warteten)', () => {
    const ev = parseAll(
      ['{"type":"item.started","item":{"id":"ws1","type":"web_search","query":"wetter"}}', '{"type":"item.completed","item":{"id":"ws1","type":"web_search","query":"wetter"}}'],
      new CodexJsonParser()
    )
    expect(ev.map((e) => e.type)).toEqual(['tool_use', 'tool_result'])
    expect(ev[1]).toMatchObject({ id: 'ws1', output: '' })
  })
  it('meldet Fehler und Limit', () => {
    const ev = parseAll(['{"type":"error","message":"You\'ve hit your usage limit."}', '{"type":"turn.failed","error":{"message":"stream error"}}'], new CodexJsonParser())
    expect(ev[0]).toMatchObject({ type: 'limit' })
    expect(ev[1]).toEqual({ type: 'result', text: 'stream error', isError: true })
  })
  it('abgelaufene Anmeldung (live auf SSH-Ziel gesehen, codex 0.147.0) bekommt einen Login-Hinweis', () => {
    const raw = 'Your access token could not be refreshed. Please log out and sign in again.'
    const ev = parseAll([JSON.stringify({ type: 'error', message: raw }), JSON.stringify({ type: 'turn.failed', error: { message: raw } })], new CodexJsonParser())
    expect(ev[0]).toMatchObject({ type: 'error', message: expect.stringContaining('codex login') })
    expect(ev[1]).toMatchObject({ type: 'result', isError: true, text: (ev[0] as { message: string }).message })
    expect(ev.some((e) => e.type === 'limit')).toBe(false)
    expect(codexAuthHint('stream error')).toBe('stream error')
  })
  it('baut Argumente (neu und fortsetzen)', () => {
    const a = buildCodexArgs({ ...baseInput, model: 'gpt-5-codex', effort: 'high' })
    expect(a.slice(0, 3)).toEqual(['exec', '--json', '--skip-git-repo-check'])
    expect(a).toEqual(expect.arrayContaining(['-m', 'gpt-5-codex', 'mcp_servers.leitstand.url="http://127.0.0.1:5000/mcp?thread=thr_1"', 'model_reasoning_effort="high"']))
    expect(a.join(' ')).not.toContain('geheim') // Token nur per Umgebungsvariable
    expect(a.at(-1)).toBe('-')
    const r = buildCodexArgs({ ...baseInput, resumeSessionId: 'abc' })
    expect(r.slice(-3)).toEqual(['resume', 'abc', '-'])
  })
  it('Sandbox: lokal und SSH workspace-write, Docker danger-full-access (Container ist die Grenze)', () => {
    expect(buildCodexArgs(baseInput)).toContain('sandbox_mode="workspace-write"')
    expect(buildCodexArgs({ ...baseInput, location: { kind: 'ssh', cwd: '/srv', host: 'box' } })).toContain('sandbox_mode="workspace-write"')
    const d = buildCodexArgs({ ...baseInput, location: { kind: 'docker', cwd: '/work', host: 'dev' } })
    expect(d).toContain('sandbox_mode="danger-full-access"')
    expect(d).not.toContain('sandbox_mode="workspace-write"')
  })
})

describe('Gemini CLI', () => {
  const lines = [
    '{"type":"init","timestamp":"2025-10-10T12:00:00.000Z","session_id":"8f0c2b8e-5a7d","model":"gemini-2.5-pro"}',
    '{"type":"message","timestamp":"2025-10-10T12:00:01.000Z","role":"user","content":"Lege hallo.txt an"}',
    '{"type":"message","timestamp":"2025-10-10T12:00:02.000Z","role":"assistant","content":"Ich lege ","delta":true}',
    '{"type":"message","timestamp":"2025-10-10T12:00:02.100Z","role":"assistant","content":"die Datei an.","delta":true}',
    '{"type":"tool_use","timestamp":"2025-10-10T12:00:03.000Z","tool_name":"write_file","tool_id":"write_file-1","parameters":{"file_path":"/tmp/x/hallo.txt","content":"Hallo"}}',
    '{"type":"tool_result","timestamp":"2025-10-10T12:00:03.500Z","tool_id":"write_file-1","status":"success","output":"Successfully created hallo.txt"}',
    '{"type":"tool_use","tool_name":"run_shell_command","tool_id":"sh-1","parameters":{"command":"rm -rf /"}}',
    '{"type":"tool_result","tool_id":"sh-1","status":"error","error":{"type":"denied","message":"Abgelehnt"}}',
    '{"type":"error","severity":"warning","message":"Loop detected"}',
    '{"type":"result","timestamp":"2025-10-10T12:00:05.000Z","status":"success","stats":{"total_tokens":250,"duration_ms":3000,"tool_calls":2}}'
  ]
  it('übersetzt stream-json', () => {
    const ev = parseAll(lines, new GeminiStreamParser())
    expect(ev[0]).toEqual({ type: 'session', sessionId: '8f0c2b8e-5a7d' })
    expect(ev.filter((e) => e.type === 'text')).toEqual([
      { type: 'text', text: 'Ich lege ', partial: true },
      { type: 'text', text: 'die Datei an.', partial: true }
    ])
    expect(ev).toContainEqual(expect.objectContaining({ type: 'tool_use', name: 'write_file', summary: 'Schreibt hallo.txt' }))
    expect(ev).toContainEqual({ type: 'file_changed', path: '/tmp/x/hallo.txt' })
    expect(ev).toContainEqual({ type: 'tool_result', id: 'sh-1', output: 'Abgelehnt', isError: true })
    expect(ev.some((e) => e.type === 'error')).toBe(false) // Warnung wird nicht als Fehler gemeldet
    expect(ev.at(-1)).toEqual({ type: 'result', text: '', isError: false, durationMs: 3000 })
  })
  it('Argumente und MCP-Einstellungen', () => {
    const a = buildGeminiArgs({ ...baseInput, resumeSessionId: 'abc', model: 'gemini-2.5-pro' })
    expect(a[0]).toBe('--prompt=-Auftrag mit Minus') // bei resume ohne Kontext-Vorspann
    expect(a).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--resume', 'abc', '-m', 'gemini-2.5-pro']))
    expect(buildGeminiArgs(baseInput)[0]).toContain('<leitstand-kontext>')
    expect(geminiSettings(baseInput)).toEqual({
      mcpServers: { leitstand: { httpUrl: baseInput.mcp.url, headers: { Authorization: 'Bearer geheim' }, trust: true } }
    })
  })
})

describe('OpenCode', () => {
  it('SSE-Zerlegung über Stückgrenzen', () => {
    const s = new SseParser()
    expect(s.push('data: {"type":"a"')).toEqual([])
    expect(s.push(',"x":1}\n\ndata: {"type":"b"}\n')).toEqual([{ type: 'a', x: 1 }])
    expect(s.push('\n: kommentar\n\n')).toEqual([{ type: 'b' }])
  })
  it('übersetzt Server-Events einer Sitzung', () => {
    const p = new OpenCodeEventParser('ses_1')
    const evs = [
      { type: 'message.updated', properties: { info: { id: 'msg_u', sessionID: 'ses_1', role: 'user' } } },
      { type: 'message.part.updated', properties: { part: { id: 'prt_u', messageID: 'msg_u', sessionID: 'ses_1', type: 'text', text: 'Auftrag', time: { start: 1, end: 2 } } } },
      { type: 'message.updated', properties: { info: { id: 'msg_a', sessionID: 'ses_1', role: 'assistant' } } },
      { type: 'message.part.updated', properties: { part: { id: 'prt_1', messageID: 'msg_a', sessionID: 'ses_1', type: 'text', text: 'Ich' }, delta: 'Ich' } },
      { type: 'message.part.updated', properties: { part: { id: 'prt_1', messageID: 'msg_a', sessionID: 'ses_1', type: 'text', text: 'Ich lege an.' }, delta: ' lege an.' } },
      { type: 'message.part.updated', properties: { part: { id: 'prt_1', messageID: 'msg_a', sessionID: 'ses_1', type: 'text', text: 'Ich lege an.', time: { start: 1, end: 3 } } } },
      { type: 'message.part.updated', properties: { part: { id: 'prt_2', messageID: 'msg_a', sessionID: 'ses_1', type: 'tool', callID: 'call_1', tool: 'write', state: { status: 'running', input: { filePath: '/tmp/x/hallo.txt', content: 'Hallo' } } } } },
      { type: 'message.part.updated', properties: { part: { id: 'prt_2', messageID: 'msg_a', sessionID: 'ses_1', type: 'tool', callID: 'call_1', tool: 'write', state: { status: 'completed', input: { filePath: '/tmp/x/hallo.txt' }, output: 'ok', title: 'hallo.txt' } } } },
      { type: 'message.part.updated', properties: { part: { id: 'prt_x', messageID: 'msg_b', sessionID: 'ses_anders', type: 'text', text: 'fremd', time: { end: 1 } } } },
      { type: 'todo.updated', properties: { sessionID: 'ses_1', todos: [{ content: 'A', status: 'completed' }] } },
      { type: 'session.idle', properties: { sessionID: 'ses_1' } }
    ]
    const out = evs.flatMap((e) => p.parse(e))
    expect(out.filter((e) => e.type === 'text')).toEqual([
      { type: 'text', text: 'Ich', partial: true },
      { type: 'text', text: ' lege an.', partial: true },
      { type: 'text', text: 'Ich lege an.' }
    ])
    expect(out).toContainEqual(expect.objectContaining({ type: 'tool_use', id: 'call_1', name: 'write' }))
    expect(out).toContainEqual({ type: 'file_changed', path: '/tmp/x/hallo.txt' })
    expect(out).toContainEqual({ type: 'tool_result', id: 'call_1', output: 'ok', isError: false })
    expect(out).toContainEqual(expect.objectContaining({ type: 'tool_use', name: 'todowrite' }))
    expect(out.at(-1)).toEqual({ type: 'result', text: 'Ich lege an.' })
    expect(splitModel('openrouter/anthropic/claude-sonnet-4')).toEqual({ providerID: 'openrouter', modelID: 'anthropic/claude-sonnet-4' })
    expect(splitModel('ohne-provider')).toBeUndefined()
  })
})

describe('Connector-Geheimnisse nicht für Shell-Befehle der Harness sichtbar', () => {
  const secretInput: HarnessRunInput = {
    ...baseInput,
    extraMcp: [
      { name: 'github', transport: 'http', url: 'https://mcp.example/gh', headers: { Authorization: 'Bearer GEHEIM1', 'X-Api': 'GEHEIM3' } },
      { name: 'files', transport: 'stdio', command: 'npx', args: ['-y', 'files-mcp'], env: { FILES_TOKEN: 'GEHEIM2' } }
    ]
  }

  it('Codex: Werte nur in der Umgebung, Namen fallen unter Codex-Ausschluss und werden für die Shell geleert', () => {
    const args = buildCodexArgs(secretInput)
    expect(args.join(' ')).not.toMatch(/GEHEIM|geheim/)
    const env = { ...codexExtraMcp(secretInput.extraMcp).env, LEITSTAND_MCP_TOKEN: 'geheim' }
    for (const name of Object.keys(env)) {
      // Codex' Standard-Ausschluss (*KEY*/*SECRET*/*TOKEN*) greift …
      expect(name, name).toMatch(/KEY|SECRET|TOKEN/i)
      // … und zusätzlich leert shell_environment_policy.set den Wert für Shell-Befehle
      expect(args).toContain(`shell_environment_policy.set.${name}=""`)
    }
    expect(args).not.toContain('shell_environment_policy.exclude') // würde eine eigene exclude-/filters-Konfiguration überschreiben
  })

  it('Codex: alle Connector-Variablen leeren (auch DATABASE_URL), nie PATH/HOME/USER/SHELL/LANG/LC_*', () => {
    const names = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'PWD', 'SSH_AUTH_SOCK', 'GPG_AGENT_INFO', 'DATABASE_URL', 'GITHUB_PAT', 'my_api_key', 'LEITSTAND_MCP_SECRET_X_H0']
    const set = codexSecretEnvArgs(names).filter((a) => a !== '-c').map((a) => a.replace(/^shell_environment_policy\.set\.|=""$/g, ''))
    expect(set).toEqual(['DATABASE_URL', 'GITHUB_PAT', 'my_api_key', 'LEITSTAND_MCP_SECRET_X_H0'])
    // stdio-Connector: harmlos benannte Geheimnisse werden geleert, PATH nicht
    const a = buildCodexArgs({ ...baseInput, extraMcp: [{ name: 'db', transport: 'stdio', command: 'npx', env: { PATH: '/x', DATABASE_URL: 'postgres://u:G@h/db' } }] })
    expect(a).toContain('shell_environment_policy.set.DATABASE_URL=""')
    expect(a.join(' ')).not.toContain('shell_environment_policy.set.PATH')
    expect(a.join(' ')).not.toContain('postgres://')
  })

  it('Codex: Variablennamen von „a-b“ und „a_b“ kollidieren nicht', () => {
    const ex = codexExtraMcp([
      { name: 'a-b', transport: 'http', url: 'https://x.dev/1', headers: { Authorization: 'Bearer EINS' } },
      { name: 'a_b', transport: 'http', url: 'https://x.dev/2', headers: { Authorization: 'Bearer ZWEI' } }
    ])
    const names = Object.keys(ex.env)
    expect(names).toHaveLength(2)
    expect(new Set(Object.values(ex.env))).toEqual(new Set(['Bearer EINS', 'Bearer ZWEI']))
    for (const n of names) expect(n).toMatch(/^LEITSTAND_MCP_SECRET_A_B_[0-9A-F]{6}_H0$/)
    // einfache Namen bleiben lesbar
    expect(Object.keys(codexExtraMcp([{ name: 'github', transport: 'http', url: 'https://x.dev', headers: { A: 'b' } }]).env)).toEqual(['LEITSTAND_MCP_SECRET_GITHUB_H0'])
  })

  it('OpenCode: Konfiguration enthält nur {file:…}-Verweise auf 0600-Dateien, die nach dem Lauf gelöscht werden', () => {
    const s = new OpenCodeSecretFiles()
    const text = JSON.stringify(opencodeConfig(secretInput, {}, s.ref))
    expect(text).not.toMatch(/GEHEIM|geheim/)
    const refs = [...text.matchAll(/\{file:([^}]+)\}/g)].map((m) => m[1])
    expect(refs).toHaveLength(4) // 2 Kopfzeilen, 1 Umgebungswert, Leitstand-Token
    expect(statSync(s.path!).mode & 0o777).toBe(0o700)
    for (const f of refs) expect(statSync(f).mode & 0o777).toBe(0o600)
    expect(refs.map((f) => readFileSync(f, 'utf8')).sort()).toEqual(['Bearer GEHEIM1', 'Bearer geheim', 'GEHEIM2', 'GEHEIM3'])
    const cfg = JSON.parse(text)
    expect(cfg.mcp.files.environment.FILES_TOKEN).toMatch(/^\{file:\/.+\}$/)
    s.cleanup()
    for (const f of refs) expect(existsSync(f)).toBe(false)
  })

  it('Claude Code und Gemini: Werte nur in der Konfigurationsdatei, nicht in Argumenten', () => {
    expect(buildClaudeArgs(secretInput, [], '/tmp/x.json').join(' ')).not.toMatch(/GEHEIM|geheim/)
    expect(buildGeminiArgs(secretInput).join(' ')).not.toMatch(/GEHEIM|geheim/)
  })
})

describe('Werkzeug-Zusammenfassung', () => {
  it('kurze deutsche Beschreibungen', () => {
    expect(summarizeToolUse('Read', { file_path: '/a/b/c.ts' })).toBe('Liest c.ts')
    expect(summarizeToolUse('Edit', { file_path: '/a/b/c.ts' })).toBe('Ändert c.ts')
    expect(summarizeToolUse('mcp__leitstand__decision_request', {})).toBe('Alraune: decision_request')
    expect(summarizeToolUse('Grep', { pattern: 'foo' })).toBe('Sucht „foo“')
  })
})

describe('codexFallbackModel', () => {
  const home = (config?: string, cache = true) => {
    const d = mkdtempSync(join(tmpdir(), 'codex-home-'))
    if (cache)
      writeFileSync(join(d, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'm-a', visibility: 'list' }, { slug: 'm-hidden', visibility: 'hide' }, { slug: 'm-b', visibility: 'list' }] }))
    if (config !== undefined) writeFileSync(join(d, 'config.toml'), config)
    return d
  }
  it('lässt ein freigegebenes Modell stehen', () => expect(codexFallbackModel(home('model = "m-b"\n'))).toBeNull())
  it('weicht bei gesperrtem Modell auf das erste freigegebene aus', () => expect(codexFallbackModel(home('model = "m-hidden"\n'))).toBe('m-a'))
  it('ohne Modell in config.toml bleibt Codex-Standard', () => expect(codexFallbackModel(home('approval_policy = "never"\n'))).toBeNull())
  it('ohne Modell-Cache kein Ausweichen', () => expect(codexFallbackModel(home('model = "x"\n', false))).toBeNull())
})

describe('isCodexNotice', () => {
  it('erkennt Hinweise, die keine Fehler sind', () => {
    expect(isCodexNotice('clamping SessionEnd hook timeout to 3s in /x/hooks.json')).toBe(true)
    expect(isCodexNotice('Model metadata for `gpt-5.5` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.')).toBe(true)
    expect(isCodexNotice("The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.")).toBe(false)
    expect(isCodexNotice('stream disconnected before completion')).toBe(false)
  })
})
