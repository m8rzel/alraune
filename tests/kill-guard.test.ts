// How the lock reaches the harnesses. No real signals: the only programs named pkill/killall that run here are Alraune's substitutes.
import { execFile, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildClaudeArgs, buildClaudeCoordinatorArgs } from '../src/main/harness/claude-code'
import { buildCodexArgs } from '../src/main/harness/codex'
import { buildGrokArgs, writeGrokPlugin } from '../src/main/harness/grok'
import type { HarnessRunInput } from '../src/main/harness/types'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'
import { geminiKillGuardRegex, guardToolCall, GUARD_URL_ENV, installKillShims, KILL_GUARD_HOOK, killGuardEnv, OPENCODE_KILL_GUARD_PLUGIN, withKillShims } from '../src/main/permissions/kill-guard'

const FATAL = 'pkill -f "next build" -u $(id -u) -g 0 2>/dev/null'
const input = (over: Partial<HarnessRunInput> = {}): HarnessRunInput => ({ threadId: 't', projectId: 'p', location: { kind: 'local', cwd: '/tmp' }, prompt: 'x', systemContext: '', model: null, effort: null, resumeSessionId: null, ...over }) as HarnessRunInput
const dir = mkdtempSync(join(tmpdir(), 'alraune-kill-guard-'))

let server: RunningMcpServer
beforeAll(async () => void (server = await startMcpServer()))
afterAll(() => server.close())

/** Runs the hook like a harness does; it only reads the JSON, the command itself never runs. */
const hook = (body: unknown, env: Record<string, string>): Promise<{ code: number; err: string }> =>
  new Promise((resolve) => {
    const c = execFile('/bin/sh', ['-c', KILL_GUARD_HOOK], { env: { PATH: '/usr/bin:/bin', ...env } }, (e, _o, err) => resolve({ code: e ? Number(e.code) : 0, err }))
    c.stdin!.end(JSON.stringify(body))
  })
const bash = (command: string): unknown => ({ tool_name: 'Bash', tool_input: { command }, cwd: dir })

describe.skipIf(process.platform === 'win32')('hook', () => {
  it('asks the local server', async () => {
    const env = killGuardEnv(input())
    const no = await hook(bash(FATAL), env)
    expect(no.code).toBe(2)
    expect(no.err).toContain('kill <pid>')
    expect((await hook(bash('git commit -m "no more pkill; pkill x"'), env)).code).toBe(0)
    expect((await hook(bash('kill 4711'), env)).code).toBe(0)
    // Field names of Grok
    expect((await hook({ toolName: 'run_terminal_command', toolInput: { command: 'killall node' } }, env)).code).toBe(2)
    expect((await hook({ tool_name: 'Read', tool_input: { file_path: '/x/pkill' } }, env)).code).toBe(0)
  })
  it('script files are read locally, not for remote runs', async () => {
    writeFileSync(join(dir, 'x.sh'), 'pkill vite\n')
    expect((await hook(bash('bash x.sh'), killGuardEnv(input()))).code).toBe(2)
    const remote = killGuardEnv(input({ location: { kind: 'ssh', host: 'h', cwd: '/x' }, mcp: { url: 'http://127.0.0.1:1/mcp', token: 't' } } as never))
    expect((await hook(bash('bash x.sh'), remote)).code).toBe(0)
    expect((await hook(bash('pkill x'), remote)).code).toBe(2)
  })
  it('without the server the text check applies', async () => {
    for (const env of [{}, { [GUARD_URL_ENV]: 'http://127.0.0.1:9/x' }] as Record<string, string>[]) {
      for (const c of [FATAL, 'cd x && sudo /usr/bin/killall node', 'ls\npkill x']) expect((await hook(bash(c), env)).code, c).toBe(2)
      for (const c of ['kill 4711', 'grep -rn pkill src', 'git commit -m "Block pkill and killall"']) expect((await hook(bash(c), env)).code, c).toBe(0)
    }
  })
  it('the address needs the secret path', async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/kill-guard/x`, { method: 'POST', body: '{}' })
    expect(res.status).toBe(404)
  })
})

describe('harnesses', () => {
  it('Claude Code: one --settings, also when everything is allowed', () => {
    const a = buildClaudeArgs(input({ managedPlugins: ['a@b'] } as never), [], undefined, { permissionMode: 'bypassPermissions', allowedTools: [], disallowedTools: [], addDirs: [] } as never)
    expect(a.filter((x) => x === '--settings')).toHaveLength(1)
    const s = JSON.parse(a[a.indexOf('--settings') + 1])
    expect(s.enabledPlugins).toEqual({ 'a@b': false })
    expect(s.hooks.PreToolUse[0].hooks[0].command).toBe(KILL_GUARD_HOOK)
    expect(a[a.indexOf('--disallowedTools') + 1]).toContain('Bash(pkill:*)')
    expect(a).toContain('bypassPermissions')
  })
  it('Claude Code coordinator has no shell', () => {
    const a = buildClaudeCoordinatorArgs(input({ role: 'coordinator' }))
    expect(a[a.indexOf('--tools') + 1]).not.toContain('Bash')
  })
  it('Codex: hook with trust entry, for threads and the coordinator', () => {
    for (const role of [undefined, 'coordinator'] as const) {
      const a = buildCodexArgs(input({ role } as never)).join('\n')
      expect(a).toContain('hooks.PreToolUse=')
      expect(a).toMatch(/pre_tool_use:0:0"=\{trusted_hash="sha256:[0-9a-f]{64}"/)
      expect(a).not.toContain('bypass-hook-trust')
    }
  })
  it('Grok: hook in the plugin even without MCP, no approval for Leitstand tools then', () => {
    const p = writeGrokPlugin(input(), dir)!
    expect(readFileSync(join(p, 'hooks', 'hooks.json'), 'utf8')).toContain('"onFailure":"block"')
    const a = buildGrokArgs(input(), null, null, p)
    expect(a).toContain('Bash(pkill*)')
    expect(a.join(' ')).not.toContain('leitstand__')
  })
  it('OpenCode: the plugin rejects with the message', async () => {
    const f = join(dir, 'guard.mjs')
    writeFileSync(f, OPENCODE_KILL_GUARD_PLUGIN)
    const before = process.env[GUARD_URL_ENV]
    for (const url of [killGuardEnv(input())[GUARD_URL_ENV], 'http://127.0.0.1:9/x']) {
      process.env[GUARD_URL_ENV] = url
      const h = await (await import(/* @vite-ignore */ f)).AlrauneKillGuard({ directory: dir })
      await expect(h['tool.execute.before']({ tool: 'bash' }, { args: { command: FATAL } })).rejects.toThrow('Blocked by')
      await expect(h['tool.execute.before']({ tool: 'bash' }, { args: { command: 'echo "pkill" && kill 4711' } })).resolves.toBeUndefined()
    }
    if (before === undefined) delete process.env[GUARD_URL_ENV]
    else process.env[GUARD_URL_ENV] = before
  })
  it('Gemini policy: direct forms', () => {
    const hit = (c: string): boolean => new RegExp(`\\x00"command":"(?:${geminiKillGuardRegex()})`).test(`\x00"command":${JSON.stringify(c)}\x00`)
    for (const c of ['pkill -f x', '/usr/bin/killall node', 'sudo pkill x', 'bash -c "pkill x"', 'kill -9 -1', 'kill 0', 'kill -- -5', 'kill -TERM -$P']) expect(hit(c), c).toBe(true)
    for (const c of ['kill 4711', 'kill -9 4711', 'kill -1 4711', 'echo pkill x', 'grep pkill a', 'git commit -m "pkill x"', 'kill $P']) expect(hit(c), c).toBe(false)
  })
  it('permission check: array form and foreign tools', () => {
    expect(guardToolCall('shell', { command: ['bash', '-lc', FATAL] }, null)).toContain('Blocked by')
    expect(guardToolCall('shell', { command: ['bash', '-lc', 'cd x\n' + FATAL] }, null)).toContain('Blocked by')
    expect(guardToolCall('Edit', { command: FATAL }, null)).toBeNull()
  })
})

describe.skipIf(process.platform === 'win32')('substitutes in the PATH', () => {
  it('catch programs that call pkill themselves', () => {
    installKillShims(dir)
    // Only the folder with the substitutes in the PATH: the real programs are not reachable
    const only = withKillShims('').replace(/:$/, '')
    expect(only).toBe(join(dir, 'run-bin'))
    for (const n of ['pkill', 'killall']) {
      const r = spawnSync(n, ['x'], { env: { PATH: only }, encoding: 'utf8' })
      expect(r.status).toBe(126)
      expect(r.stderr).toContain('kill <pid>')
    }
  })
})
