// Several accounts per harness: folders and links, which account applies, login state, limits and switching in a thread.
// Everything runs in temp folders with fake adapters – no real CLI, no real login.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { accountClick, harnessPickability } from '@shared/harness-pick'
import { addUiSink } from '../src/main/bus'
import { coordinatorAccount, coordinatorRetry, sendChat, stopChat, waitForCoordinatorIdle } from '../src/main/coordinator/coordinator'
import { migrate } from '../src/main/db/db'
import { getRepo, initContext } from '../src/main/context'
import {
  accountEnv,
  accountLoginCommand,
  addAccount,
  codexCredentialArgs,
  extraAccounts,
  mainDir,
  noteCodexSession,
  ownEntries,
  prepareAccountDir,
  projectAccounts,
  removeAccount,
  renameAccount,
  resolveAccount,
  runAccount,
  setDefaultAccount,
  setProjectAccount,
  setThreadAccount
} from '../src/main/harness/accounts'
import { buildClaudeArgs, claudeMcpConfig } from '../src/main/harness/claude-code'
import { buildCodexArgs } from '../src/main/harness/codex'
import { loginHintFor } from '../src/main/harness/login'
import { listHarnesses, recheckHarnesses, setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { registerHarnessAccountsIpc } from '../src/main/harness/accounts-ipc'
import { localHandler } from '../src/main/ipc/handle'
import { setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { listQuotas, restoreLimits, storeSnapshot } from '../src/main/quota/service'
import { clearHarnessLimit, getHarnessAvailability, harnessLimitedUntil, markHarnessLimited } from '../src/main/routing/availability'
import { recordRoutingFeedback } from '../src/main/routing/service'
import { chooseThreadAccount, currentThreadAccount, sendToThread, startThread, waitForThreadIdle } from '../src/main/threads/manager'

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, clipboard: { writeText: () => undefined }, app: { isPackaged: false, getPath: () => tmpdir() }, shell: {} }))

const keep = { claude: process.env.CLAUDE_CONFIG_DIR, codex: process.env.CODEX_HOME }
let home: string

/** Answers per account: 'ok', 'limit', 'broken' (session of another account cannot be continued) or 'killed' (ended from outside). */
class FakeAdapter implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  behaviour = new Map<string, 'ok' | 'limit' | 'broken' | 'killed'>()
  loggedIn = new Map<string, boolean>()
  /** Set: the run waits in an open tool step until it is called. */
  hold: Promise<void> | null = null
  /** Set: the limit is reported only after this. */
  limitHold: Promise<void> | null = null
  constructor(
    readonly id: HarnessId,
    readonly midRunInput?: 'stream' | 'after_step'
  ) {}
  async detect(account?: { id: string }): Promise<HarnessInfo> {
    const ok = this.loggedIn.get(account?.id ?? 'main') ?? true
    return { id: this.id, label: this.id, installed: true, binaryPath: null, version: '1', loggedIn: ok, plan: ok ? `Plan ${account?.id ?? 'main'}` : null, status: ok ? 'connected' : 'not_logged_in', detail: null, models: [] }
  }
  start(input: HarnessRunInput) {
    this.inputs.push(input)
    const q = new AsyncQueue<HarnessEvent>()
    const what = this.behaviour.get(input.account?.id ?? 'main') ?? 'ok'
    let stopped = false
    void (async () => {
      await new Promise((r) => setTimeout(r, 1))
      if (what === 'killed') {
        q.push({ type: 'exit', code: null, killed: true })
        return q.close()
      }
      if (what === 'broken' && input.resumeSessionId) {
        q.push({ type: 'result', text: 'encrypted content could not be verified', isError: true })
      } else {
        q.push({ type: 'session', sessionId: input.resumeSessionId ?? `s-${this.id}-${this.inputs.length}` })
        if (what === 'limit') {
          await this.limitHold
          q.push({ type: 'limit', message: 'usage limit', resetsAt: new Date(Date.now() + 3600_000).toISOString() })
          q.push({ type: 'result', text: 'usage limit', isError: true })
        } else {
          if (this.hold) {
            const wait = this.hold
            this.hold = null
            q.push({ type: 'tool_use', id: 't1', name: 'Bash', input: {}, summary: 'step' })
            await wait
            q.push({ type: 'tool_result', id: 't1', output: 'done' })
            await new Promise((r) => setTimeout(r, 20))
          }
          if (!stopped) {
            q.push({ type: 'text', text: 'ok' })
            q.push({ type: 'result', text: 'ok' })
          }
        }
      }
      q.push({ type: 'exit', code: stopped ? null : what === 'ok' ? 0 : 1 })
      q.close()
    })()
    return { events: q, stop: async () => void (stopped = true), ...(this.midRunInput === 'stream' ? { inject: () => !stopped } : {}) }
  }
}

let claude: FakeAdapter
let codex: FakeAdapter

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'alraune-accounts-home-'))
  process.env.CLAUDE_CONFIG_DIR = join(home, 'claude')
  process.env.CODEX_HOME = join(home, 'codex')
  for (const d of ['claude/skills', 'codex/sessions']) mkdirSync(join(home, d), { recursive: true })
  writeFileSync(join(home, 'claude/settings.json'), '{"a":1}')
  writeFileSync(join(home, 'codex/config.toml'), 'model = "gpt-5"\n')
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'alraune-accounts-')), deviceName: 'Test' })
  claude = new FakeAdapter('claude-code', 'stream')
  codex = new FakeAdapter('codex', 'after_step')
  setAdapterForTests('claude-code', claude)
  setAdapterForTests('codex', codex)
  for (const h of ['gemini', 'opencode', 'grok'] as HarnessId[]) {
    const other = new FakeAdapter(h)
    other.loggedIn.set('main', false)
    setAdapterForTests(h, other)
  }
  setMcpEndpointResolver(() => ({ url: 'http://127.0.0.1:1/mcp', token: 't' }))
  clearHarnessLimit()
})
afterAll(() => {
  for (const h of ['claude-code', 'codex', 'gemini', 'opencode', 'grok'] as HarnessId[]) setAdapterForTests(h, null)
  setMcpEndpointResolver(null)
  if (keep.claude === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = keep.claude
  if (keep.codex === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = keep.codex
})

const project = () => getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'alraune-accounts-p-')) })
const texts = (projectId: string, threadId: string) => getRepo().listMessages(projectId, threadId).map((m) => m.content)

describe('account folder', () => {
  it('links settings and chats to the main folder, the login stays separate', () => {
    const a = addAccount('claude-code', 'Work')
    expect(readFileSync(join(a.dir, 'settings.json'), 'utf8')).toBe('{"a":1}')
    writeFileSync(join(a.dir, 'projects', 'x.jsonl'), 'chat')
    expect(readFileSync(join(mainDir('claude-code'), 'projects', 'x.jsonl'), 'utf8')).toBe('chat')
    writeFileSync(join(a.dir, '.credentials.json'), 'login')
    expect(existsSync(join(mainDir('claude-code'), '.credentials.json'))).toBe(false)
    if (process.platform !== 'win32') expect(lstatSync(a.dir).mode & 0o777).toBe(0o700)
  })

  it('adds later settings, drops links to removed ones and never replaces an own file', () => {
    const a = addAccount('codex', 'Work')
    writeFileSync(join(a.dir, 'AGENTS.md'), 'own')
    writeFileSync(join(home, 'codex/AGENTS.md'), 'main')
    mkdirSync(join(home, 'codex/prompts'))
    expect(prepareAccountDir('codex', a.dir)).toEqual(['AGENTS.md'])
    expect(ownEntries('codex', a.dir)).toEqual(['AGENTS.md'])
    expect(readFileSync(join(a.dir, 'AGENTS.md'), 'utf8')).toBe('own')
    expect(lstatSync(join(a.dir, 'prompts')).isSymbolicLink()).toBe(true)
  })

  it('removing an account leaves settings and chats of the main account untouched', () => {
    const a = addAccount('claude-code', 'Work')
    writeFileSync(join(a.dir, 'projects', 'x.jsonl'), 'chat')
    setDefaultAccount('claude-code', a.id)
    expect(removeAccount('claude-code', a.id)).toBeNull()
    expect(existsSync(a.dir)).toBe(false)
    expect(existsSync(join(home, 'claude/projects/x.jsonl'))).toBe(true)
    expect(existsSync(join(home, 'claude/settings.json'))).toBe(true)
    expect(resolveAccount('claude-code').accountId).toBe('main')
  })

  it('keeps the folder if it holds chats of its own', () => {
    const a = addAccount('codex', 'Work')
    const other = join(a.dir, '..', 'own')
    mkdirSync(join(other, 'sessions'), { recursive: true })
    writeFileSync(join(other, 'sessions', 'r.jsonl'), 'x')
    getRepo().setSetting('harness.accounts', [{ ...a, dir: other }])
    expect(removeAccount('codex', a.id)).toContain('own')
    expect(existsSync(join(other, 'sessions', 'r.jsonl'))).toBe(true)
  })

  it('rejects empty and duplicate names, other harnesses and removing the main account', () => {
    addAccount('codex', 'Work')
    expect(() => addAccount('codex', ' work ')).toThrow()
    expect(() => addAccount('codex', '  ')).toThrow()
    expect(() => addAccount('gemini', 'Work')).toThrow()
    expect(() => removeAccount('codex', 'main')).toThrow()
    renameAccount('codex', 'main', 'Private')
    expect(() => addAccount('codex', 'Private')).toThrow()
  })
})

describe('command and environment', () => {
  it('login command names the folder, quoted for the shell', () => {
    expect(accountLoginCommand('claude-code', "/Users/o'neil/x", 'darwin')).toBe(`CLAUDE_CONFIG_DIR='/Users/o'\\''neil/x' claude auth login`)
    expect(accountLoginCommand('codex', '/a b', 'darwin')).toBe(`CODEX_HOME='/a b' codex -c 'cli_auth_credentials_store="keyring"' login`)
    expect(accountLoginCommand('claude-code', 'C:\\x', 'win32')).toBe(`$env:CLAUDE_CONFIG_DIR='C:\\x'; claude auth login`)
  })

  it('main account runs unchanged, additional ones without login variables of the shell', () => {
    expect(accountEnv('claude-code', undefined)).toEqual({})
    expect(accountEnv('claude-code', { dir: '/x' })).toMatchObject({ CLAUDE_CONFIG_DIR: '/x', ANTHROPIC_API_KEY: undefined })
    const input = { threadId: 't', projectId: 'p', location: { kind: 'local', cwd: '/w' }, prompt: 'x', systemContext: '', mcp: { url: '', token: '' } } as HarnessRunInput
    expect(buildCodexArgs(input).join(' ')).not.toContain('cli_auth_credentials_store')
    expect(buildCodexArgs({ ...input, account: { id: 'a', dir: '/x' } })).toContain(codexCredentialArgs()[1])
    expect(buildClaudeArgs(input).join(' ')).not.toContain('/x')
  })

  it('threads under another account keep the MCP servers of the main account, the coordinator does not', () => {
    writeFileSync(join(home, 'claude/.claude.json'), JSON.stringify({ mcpServers: { docs: { command: 'docs' }, off: { command: 'off' } }, projects: { '/w': { disabledMcpServers: ['off'] } }, oauthAccount: { emailAddress: 'x' } }))
    const input = { threadId: 't', projectId: 'p', location: { kind: 'local', cwd: '/w' }, prompt: 'x', systemContext: '', mcp: { url: '', token: '' } } as HarnessRunInput
    const account = { id: 'a', dir: '/x' }
    expect(JSON.parse(claudeMcpConfig(input))).toEqual({ mcpServers: {} })
    expect(JSON.parse(claudeMcpConfig({ ...input, account }))).toEqual({ mcpServers: { docs: { command: 'docs' } } })
    expect(JSON.parse(claudeMcpConfig({ ...input, account, role: 'coordinator' }))).toEqual({ mcpServers: {} })
  })
})

describe('which account applies', () => {
  it('project before thread before default; remote locations use their own login', () => {
    const p = project()
    const [a, b] = [addAccount('codex', 'A'), addAccount('codex', 'B')]
    const ctx = { projectId: p.id, threadId: 'thr_x' }
    expect(resolveAccount('codex', ctx)).toEqual({ accountId: 'main', source: 'default' })
    setDefaultAccount('codex', a.id)
    expect(resolveAccount('codex', ctx).accountId).toBe(a.id)
    setThreadAccount('thr_x', 'codex', 'main')
    expect(resolveAccount('codex', ctx)).toEqual({ accountId: 'main', source: 'thread' })
    setProjectAccount(p.id, 'codex', b.id)
    expect(resolveAccount('codex', ctx)).toEqual({ accountId: b.id, source: 'project' })
    expect(resolveAccount('claude-code', ctx).accountId).toBe('main')
    getRepo().db.prepare('UPDATE projects SET location = ? WHERE id = ?').run('ssh:box', p.id)
    expect(resolveAccount('codex', ctx).accountId).toBe('main')
    expect(resolveAccount('codex', { projectId: p.id, local: true }).accountId).toBe(b.id)
    removeAccount('codex', b.id)
    expect(resolveAccount('codex', { projectId: p.id, local: true }).accountId).toBe(a.id)
    expect(runAccount('codex', b.id)).toBeUndefined()
  })
})

describe('login state', () => {
  it('shows every account; the state on top follows the default account', async () => {
    const a = addAccount('claude-code', 'Work')
    claude.loggedIn.set(a.id, false)
    await recheckHarnesses(['claude-code'])
    const info = async () => (await listHarnesses()).find((h) => h.id === 'claude-code')!
    expect((await info()).status).toBe('connected')
    expect((await info()).accounts?.map((x) => [x.id, x.status, x.isDefault])).toEqual([['main', 'connected', true], [a.id, 'not_logged_in', false]])
    setDefaultAccount('claude-code', a.id)
    const { changed } = await recheckHarnesses(['claude-code'])
    expect(changed).toEqual(['claude-code'])
    expect((await info()).status).toBe('not_logged_in')
    expect(harnessPickability('claude-code', await info()).reason).toContain('Work')
    expect(loginHintFor(await info())?.command).toContain(a.dir)
    const p = project()
    expect((await getHarnessAvailability({ projectId: p.id }))['claude-code']?.available).toBe(false)
    setProjectAccount(p.id, 'claude-code', 'main')
    expect((await getHarnessAvailability({ projectId: p.id }))['claude-code']?.available).toBe(true)
  })

  it('without additional accounts nothing changes', async () => {
    await recheckHarnesses(['claude-code'])
    expect((await listHarnesses()).every((h) => !h.accounts)).toBe(true)
    expect(listQuotas().every((q) => !q.accounts)).toBe(true)
  })
})

describe('limits per account', () => {
  it('a limit counts for one account only and survives a restart', async () => {
    const a = addAccount('codex', 'Work')
    const p = project()
    const until = new Date(Date.now() + 3600_000).toISOString()
    markHarnessLimited('codex', until, a.id)
    expect(harnessLimitedUntil('codex')).toBeNull()
    expect(harnessLimitedUntil('codex', a.id)).not.toBeNull()
    expect((await getHarnessAvailability({ projectId: p.id })).codex?.available).toBe(true)
    setProjectAccount(p.id, 'codex', a.id)
    expect((await getHarnessAvailability({ projectId: p.id })).codex).toMatchObject({ available: false, reason: 'limit' })
    clearHarnessLimit()
    getRepo().addEvent('harness.limit', { harness: 'codex', account: a.id, message: 'x', resetsAt: until })
    getRepo().addEvent('harness.limit_cleared', { harness: 'codex' })
    restoreLimits()
    expect(harnessLimitedUntil('codex')).toBeNull()
    expect(harnessLimitedUntil('codex', a.id)).toBe(Date.parse(until))
    const q = listQuotas().find((x) => x.harness === 'codex')!
    expect(q.status).not.toBe('limited')
    expect(q.accounts?.map((x) => [x.accountId, x.status === 'limited'])).toEqual([['main', false], [a.id, true]])
  })

  it('an account that is signed out does not count as available because of an old level', async () => {
    const a = addAccount('codex', 'Work')
    const snap = { status: 'allowed', windows: [], plan: null, limitedUntil: null, source: 'x', observedAt: new Date().toISOString() }
    storeSnapshot('codex', snap)
    storeSnapshot('codex', snap, a.id)
    codex.loggedIn.set(a.id, false)
    await recheckHarnesses(['codex'])
    expect(listQuotas().find((x) => x.harness === 'codex')!.accounts!.map((x) => x.status)).toEqual(['ok', 'unknown'])
  })

  it('a level from before the reset is unknown afterwards, for that account only', () => {
    const a = addAccount('claude-code', 'Work')
    const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString()
    const level = (usedPercent: number, resetsAt: string) => ({ status: 'allowed', windows: [{ label: '7 Tage', usedPercent, resetsAt }], plan: null, limitedUntil: null, source: 'x', observedAt: at(-30) })
    const [over, ahead] = [at(-1), at(5)]
    storeSnapshot('claude-code', level(100, over))
    storeSnapshot('claude-code', level(56, ahead), a.id)
    const q = listQuotas().find((x) => x.harness === 'claude-code')!
    expect(q.accounts!.map((x) => x.windows)).toEqual([[{ label: '7 Tage', usedPercent: null, resetsAt: over }], [{ label: '7 Tage', usedPercent: 56, resetsAt: ahead }]])
  })

  it('an open view is told when a level resets, without any run', () => {
    vi.useFakeTimers()
    try {
      storeSnapshot('claude-code', { status: 'allowed', windows: [{ label: '7 Tage', usedPercent: 100, resetsAt: new Date(Date.now() + 3600_000).toISOString() }], plan: null, limitedUntil: null, source: 'x', observedAt: new Date().toISOString() })
      const seen: (number | null | undefined)[] = []
      const level = () => listQuotas().find((x) => x.harness === 'claude-code')!.windows[0]?.usedPercent
      expect(level()).toBe(100)
      const off = addUiSink((e) => void (e.type === 'harness.updated' && seen.push(level())))
      vi.advanceTimersByTime(3500_000)
      expect(seen).toEqual([])
      vi.advanceTimersByTime(200_000)
      off()
      expect(seen).toEqual([null])
    } finally {
      vi.useRealTimers()
    }
  })

  it('an older reading never replaces a newer one', () => {
    const snap = (usedPercent: number, observedAt: string) => ({ status: 'allowed', windows: [{ label: '7 Tage', usedPercent, resetsAt: null }], plan: null, limitedUntil: null, source: 'x', observedAt })
    storeSnapshot('claude-code', snap(40, '2026-12-22T12:00:00.000Z'))
    storeSnapshot('claude-code', snap(3, '2026-12-22T10:00:00.000Z'))
    expect(listQuotas().find((x) => x.harness === 'claude-code')!.windows[0].usedPercent).toBe(40)
  })

  it('assigns Codex levels from the shared logs to the account that ran the session', () => {
    const a = addAccount('codex', 'Work')
    const dir = join(home, 'codex/sessions/2026/12/22')
    mkdirSync(dir, { recursive: true })
    const ids = ['01a29dff-8fb4-7192-be20-572a039cf06c', '01a29dff-8fb4-7192-be20-572a039cf06d']
    const later = new Date(Date.now() + 1000).toISOString()
    const line = (pct: number, at: string) => JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: {}, rate_limits: { primary: { used_percent: pct, window_minutes: 300, resets_at: 2000000000 }, plan_type: 'plus' } } }) + '\n'
    noteCodexSession(ids[1], a.id)
    writeFileSync(join(dir, `rollout-2026-12-22T10-00-00-${ids[0]}.jsonl`), line(10, later))
    writeFileSync(join(dir, `rollout-2026-12-22T11-00-00-${ids[1]}.jsonl`), line(70, later))
    const used = () => listQuotas().find((x) => x.harness === 'codex')!.accounts!.map((x) => x.windows[0]?.usedPercent)
    expect(used()).toEqual([10, 70])
    // Session continued under the main account: the old reading still belongs to the other account
    getRepo().setSetting('harness.codexSessionAccounts', { [ids[1]]: { account: 'main', since: new Date(Date.now() + 5000).toISOString() } })
    expect(used()).toEqual([10, 70])
  })
})

describe('threads', () => {
  for (const h of ['claude-code', 'codex'] as const)
    it(`${h}: a thread without a choice follows a new default and keeps its session`, async () => {
      const fake = h === 'codex' ? codex : claude
      const p = project()
      const a = addAccount(h, 'Work')
      const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: h })
      await waitForThreadIdle(t.id)
      setDefaultAccount(h, a.id)
      for (const text of ['two', 'three']) {
        await sendToThread(t.id, text)
        await waitForThreadIdle(t.id)
      }
      expect(fake.inputs.map((i) => [i.account?.id, i.resumeSessionId])).toEqual([[undefined, null], [a.id, `s-${h}-1`], [a.id, `s-${h}-1`]])
      expect(resolveAccount(h, { projectId: p.id, threadId: t.id })).toEqual({ accountId: a.id, source: 'default' })
      expect(texts(p.id, t.id).filter((x) => /Standard-Account „Work“/.test(x))).toHaveLength(1)
      setDefaultAccount(h, 'main')
      await sendToThread(t.id, 'four')
      await waitForThreadIdle(t.id)
      expect(fake.inputs.at(-1)!.account).toBeUndefined()
    })

  it('a thread from before there were accounts follows the default too', async () => {
    const p = project()
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'claude-code' })
    await waitForThreadIdle(t.id)
    const a = addAccount('claude-code', 'Work')
    setDefaultAccount('claude-code', a.id)
    await sendToThread(t.id, 'two')
    await waitForThreadIdle(t.id)
    expect(claude.inputs.at(-1)).toMatchObject({ account: { id: a.id }, resumeSessionId: 's-claude-code-1' })
  })

  it('an account chosen in the thread stays when the default changes', async () => {
    const p = project()
    const a = addAccount('claude-code', 'Work')
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'claude-code' })
    await waitForThreadIdle(t.id)
    chooseThreadAccount(t.id, 'claude-code', 'main')
    setDefaultAccount('claude-code', a.id)
    await sendToThread(t.id, 'two')
    await waitForThreadIdle(t.id)
    expect(claude.inputs.at(-1)!.account).toBeUndefined()
    expect(currentThreadAccount(getRepo().getThread(t.id)!, 'claude-code')).toEqual({ accountId: 'main', source: 'thread' })
  })

  it('a new default does not touch the run in progress; the thread shows its account until it ends', async () => {
    const p = project()
    const a = addAccount('claude-code', 'Work')
    let release!: () => void
    claude.hold = new Promise((r) => (release = r))
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'claude-code' })
    while (!texts(p.id, t.id).includes('step')) await new Promise((r) => setTimeout(r, 5))
    setDefaultAccount('claude-code', a.id)
    const shown = () => currentThreadAccount(getRepo().getThread(t.id)!, 'claude-code').accountId
    expect(shown()).toBe('main')
    recordRoutingFeedback(t.id, 'limit')
    expect([!!harnessLimitedUntil('claude-code'), !!harnessLimitedUntil('claude-code', a.id)]).toEqual([true, false])
    expect((await sendToThread(t.id, 'into the running process')).delivery).toBe('step')
    release()
    await waitForThreadIdle(t.id)
    expect(claude.inputs[0].account).toBeUndefined()
    expect(texts(p.id, t.id).some((x) => /unterbrochen/.test(x))).toBe(false)
    expect(shown()).toBe(a.id)
  })

  const limitDuringRun = async (prepare: (a: string) => void | Promise<void>) => {
    const p = project()
    const a = addAccount('claude-code', 'Work')
    await recheckHarnesses(['claude-code', 'codex'])
    let release!: () => void
    claude.limitHold = new Promise((r) => (release = r))
    claude.behaviour.set('main', 'limit')
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'claude-code' })
    while (!claude.inputs.length) await new Promise((r) => setTimeout(r, 5))
    await prepare(a.id)
    setDefaultAccount('claude-code', a.id)
    release()
    await waitForThreadIdle(t.id)
    return { a, t }
  }

  it('limit: continues with the default set meanwhile before another harness takes over', async () => {
    const { a, t } = await limitDuringRun(() => {})
    expect(claude.inputs.map((i) => [i.account?.id, i.resumeSessionId, i.prompt])).toEqual([[undefined, null, 'one'], [a.id, 's-claude-code-1', 'one']])
    expect(codex.inputs).toHaveLength(0)
    expect(getRepo().getThread(t.id)!.harness).toBe('claude-code')
  })

  it('limit: another harness takes over if the default is at its limit too', async () => {
    const { t } = await limitDuringRun((id) => markHarnessLimited('claude-code', undefined, id))
    expect(claude.inputs).toHaveLength(1)
    expect(codex.inputs).toHaveLength(1)
    expect(getRepo().getThread(t.id)!.harness).toBe('codex')
  })

  it('limit, message waiting, session not usable under the new default: starts fresh with the history, then delivers the message', async () => {
    const p = project()
    const a = addAccount('codex', 'Work')
    let release!: () => void
    codex.limitHold = new Promise((r) => (release = r))
    codex.behaviour.set('main', 'limit')
    codex.behaviour.set(a.id, 'broken')
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'codex' })
    while (!getRepo().getThread(t.id)!.sessionId) await new Promise((r) => setTimeout(r, 5))
    expect((await sendToThread(t.id, 'waiting')).delivery).toBe('end')
    setDefaultAccount('codex', a.id)
    codex.behaviour.set(a.id, 'broken')
    release()
    while (codex.inputs.length < 3) await new Promise((r) => setTimeout(r, 5))
    codex.behaviour.set(a.id, 'ok')
    await waitForThreadIdle(t.id)
    expect(codex.inputs.map((i) => [i.account?.id, !!i.resumeSessionId])).toEqual([[undefined, false], [a.id, true], [a.id, false], [a.id, true]])
    expect(codex.inputs[2].systemContext).toContain('one')
    expect(codex.inputs[3].prompt).toContain('waiting')
    expect(claude.inputs).toHaveLength(0)
  })

  it('a limit in the first run after the switch does not block starting fresh later', async () => {
    const p = project()
    const a = addAccount('codex', 'Work')
    claude.loggedIn.set('main', false)
    await recheckHarnesses(['claude-code', 'codex'])
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'codex' })
    await waitForThreadIdle(t.id)
    setDefaultAccount('codex', a.id)
    for (const [text, what] of [['two', 'limit'], ['three', 'broken']] as const) {
      codex.behaviour.set(a.id, what)
      await sendToThread(t.id, text)
      await waitForThreadIdle(t.id)
    }
    expect(codex.inputs.map((i) => !!i.resumeSessionId)).toEqual([false, true, true, false])
    expect(codex.inputs.at(-1)!.systemContext).toContain('one')
  })

  it('entries of older versions: only accounts with a trace of a choice stay', () => {
    const repo = getRepo()
    const p = project()
    const [auto, switched, pending, both] = ['auto', 'switched', 'pending', 'both'].map((title) => repo.createThread({ projectId: p.id, title, harness: 'claude-code' }).id)
    const status = (threadId: string, account: string) => repo.addMessage({ projectId: p.id, threadId, role: 'system', kind: 'status', content: 'x', meta: { account } })
    const set = (id: string, own: object, last?: object) => {
      repo.setSetting(`threads.account.${id}`, own)
      if (last) repo.setSetting(`threads.lastAccount.${id}`, last)
    }
    set(auto, { 'claude-code': 'main' })
    set(switched, { 'claude-code': 'acc_a' }, { 'claude-code': 'acc_a' })
    status(switched, 'acc_a')
    set(pending, { 'claude-code': 'acc_a' })
    set(both, { 'claude-code': 'acc_a', codex: 'acc_b' }, { 'claude-code': 'acc_a', codex: 'acc_b' })
    status(both, 'acc_b')
    repo.db.prepare("DELETE FROM applied_migrations WHERE name = 'accounts-1-only-chosen-threads'").run()
    migrate(repo.db)
    const own = (id: string) => repo.getSetting(`threads.account.${id}`, null)
    expect([auto, switched, pending, both].map(own)).toEqual([null, { 'claude-code': 'acc_a' }, { 'claude-code': 'acc_a' }, { codex: 'acc_b' }])
    expect(repo.getSetting(`threads.lastAccount.${switched}`, null)).toEqual({ 'claude-code': 'acc_a' })
  })

  it('switching continues the same session under the other account and says so once', async () => {
    const p = project()
    const a = addAccount('claude-code', 'Work')
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'claude-code' })
    await waitForThreadIdle(t.id)
    for (const text of ['two', 'three']) {
      await sendToThread(t.id, text, { accountId: a.id })
      await waitForThreadIdle(t.id)
    }
    expect(claude.inputs.map((i) => [i.account?.id, i.resumeSessionId])).toEqual([[undefined, null], [a.id, 's-claude-code-1'], [a.id, 's-claude-code-1']])
    expect(getRepo().listMessages(p.id, t.id).filter((m) => m.meta.account === a.id)).toHaveLength(1)
  })

  it('starts fresh with a summary if the session cannot be continued under the other account', async () => {
    const p = project()
    const a = addAccount('codex', 'Work')
    codex.behaviour.set(a.id, 'broken')
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'codex' })
    await waitForThreadIdle(t.id)
    await sendToThread(t.id, 'two', { accountId: a.id })
    await waitForThreadIdle(t.id)
    expect(codex.inputs.map((i) => [i.account?.id, !!i.resumeSessionId])).toEqual([[undefined, false], [a.id, true], [a.id, false]])
    expect(codex.inputs.at(-1)!.systemContext).toContain('one')
    expect(getRepo().getThread(t.id)!.status).not.toBe('failed')
  })

  it('limit: message names the account, no switch through the other accounts, continuing by hand works', async () => {
    const p = project()
    const a = addAccount('claude-code', 'Work')
    claude.behaviour.set('main', 'limit')
    codex.loggedIn.set('main', false)
    await recheckHarnesses(['claude-code', 'codex'])
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'claude-code' })
    await waitForThreadIdle(t.id)
    expect(claude.inputs).toHaveLength(1)
    const msg = getRepo().listMessages(p.id, t.id).find((m) => m.meta.limit)!
    expect(msg.meta).toMatchObject({ harness: 'claude-code', accountId: 'main' })
    expect(harnessLimitedUntil('claude-code')).not.toBeNull()
    expect(harnessLimitedUntil('claude-code', a.id)).toBeNull()
    await sendToThread(t.id, 'go on', { harness: 'claude-code', accountId: a.id })
    await waitForThreadIdle(t.id)
    expect(claude.inputs.at(-1)!.account?.id).toBe(a.id)
    expect(harnessLimitedUntil('claude-code')).not.toBeNull()
  })

  it('a message for another account is not fed into the running process', async () => {
    const p = project()
    const a = addAccount('claude-code', 'Work')
    let release!: () => void
    claude.hold = new Promise((r) => (release = r))
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'claude-code' })
    while (!texts(p.id, t.id).includes('step')) await new Promise((r) => setTimeout(r, 5))
    expect((await sendToThread(t.id, 'same account')).delivery).toBe('step')
    expect((await sendToThread(t.id, 'other account', { accountId: a.id })).delivery).toBe('step')
    release()
    await waitForThreadIdle(t.id)
    expect(claude.inputs).toHaveLength(2)
    expect(claude.inputs[1]).toMatchObject({ account: { id: a.id }, resumeSessionId: 's-claude-code-1' })
    expect(claude.inputs[1].prompt).toContain('other account')
  })

  it('a project with a fixed account allows no switch in the thread', async () => {
    const p = project()
    const a = addAccount('claude-code', 'Work')
    setProjectAccount(p.id, 'claude-code', a.id)
    const t = await startThread({ projectId: p.id, title: 'T', prompt: 'one', harness: 'claude-code' })
    await waitForThreadIdle(t.id)
    expect(claude.inputs[0].account?.id).toBe(a.id)
    expect(() => chooseThreadAccount(t.id, 'claude-code', 'main')).toThrow(/Work/)
    expect(extraAccounts('claude-code')).toHaveLength(1)
  })
})

describe('coordinator', () => {
  const say = async (projectId: string, text: string) => {
    sendChat(projectId, text)
    await waitForCoordinatorIdle(projectId)
  }
  const chat = (projectId: string) => getRepo().listMessages(projectId, null).map((m) => m.content)
  const setup = async () => {
    const p = project()
    getRepo().updateProject(p.id, { coordinatorHarness: 'claude-code' })
    const a = addAccount('claude-code', 'Work')
    await recheckHarnesses(['claude-code', 'codex'])
    return { p, a }
  }

  it('switching applies to this project only, keeps chat and session, and leads back to the default', async () => {
    const { p, a } = await setup()
    const other = project()
    await say(p.id, 'one')
    setProjectAccount(p.id, 'claude-code', a.id)
    await say(p.id, 'two')
    expect(coordinatorAccount(other.id, 'claude-code')).toBe('main')
    expect(resolveAccount('claude-code').accountId).toBe('main')
    setProjectAccount(p.id, 'claude-code', null)
    await say(p.id, 'three')
    expect(claude.inputs.map((i) => [i.account?.id, i.resumeSessionId])).toEqual([[undefined, null], [a.id, 's-claude-code-1'], [undefined, 's-claude-code-1']])
    expect(chat(p.id).filter((x) => ['one', 'two', 'three'].includes(x))).toHaveLength(3)
    expect(projectAccounts(p.id)).toEqual({})
    // Without a fixed account it follows a later default again
    setDefaultAccount('claude-code', a.id)
    expect(coordinatorAccount(p.id, 'claude-code')).toBe(a.id)
  })

  it('a switch during a reply lets it finish and applies from the next message', async () => {
    const { p, a } = await setup()
    let release!: () => void
    claude.hold = new Promise((r) => (release = r))
    sendChat(p.id, 'one')
    while (!claude.inputs.length) await new Promise((r) => setTimeout(r, 5))
    setProjectAccount(p.id, 'claude-code', a.id)
    sendChat(p.id, 'two')
    await new Promise((r) => setTimeout(r, 30))
    expect(claude.inputs).toHaveLength(1)
    release()
    await waitForCoordinatorIdle(p.id)
    expect(claude.inputs.map((i) => i.account?.id)).toEqual([undefined, a.id])
    expect(chat(p.id).filter((x) => x === 'ok')).toHaveLength(2)
  })

  it('a reply that is tried again keeps the account it started with', async () => {
    const { p, a } = await setup()
    const pause = coordinatorRetry.pauseMs
    coordinatorRetry.pauseMs = 50
    try {
      claude.behaviour.set('main', 'killed')
      sendChat(p.id, 'one')
      while (!claude.inputs.length) await new Promise((r) => setTimeout(r, 5))
      setProjectAccount(p.id, 'claude-code', a.id)
      await waitForCoordinatorIdle(p.id)
      expect(claude.inputs.map((i) => i.account?.id)).toEqual([undefined, undefined])
    } finally {
      coordinatorRetry.pauseMs = pause
      stopChat(p.id)
    }
  })

  it('a click on a signed-out account signs in instead of switching', async () => {
    const { a } = await setup()
    claude.loggedIn.set(a.id, false)
    await recheckHarnesses(['claude-code'])
    const [main, work] = (await listHarnesses()).find((h) => h.id === 'claude-code')!.accounts!
    expect(accountClick(work, 'main')).toBe('login')
    expect(accountClick(work, work.id)).toBe('login')
    expect(accountClick(main, work.id)).toBe('switch')
    expect(accountClick(main, 'main')).toBeNull()
  })
})

describe('project or chat handed off to another computer', () => {
  it('refuses a choice in the locked copy instead of saving it without effect', () => {
    registerHarnessAccountsIpc()
    const repo = getRepo()
    const a = addAccount('claude-code', 'Work')
    const p = project()
    const t = repo.createThread({ projectId: p.id, title: 'T', harness: 'claude-code' })
    const setProject = () => localHandler('accounts.setProject')!(p.id, 'claude-code', a.id)
    const setThread = (id: string) => localHandler('accounts.setThread')!(id, 'claude-code', a.id)
    repo.db.prepare('UPDATE projects SET locked_by_device = ? WHERE id = ?').run('Mac mini', p.id)
    expect(setProject).toThrow(/Mac mini/)
    expect(() => setThread(t.id)).toThrow(/Mac mini/)
    expect([projectAccounts(p.id), resolveAccount('claude-code', { threadId: t.id }).source]).toEqual([{}, 'default'])
    // A chat handed off on its own
    const chat = repo.createThread({ projectId: project().id, title: 'C', harness: 'claude-code' })
    repo.db.prepare('UPDATE threads SET locked_by_device = ? WHERE id = ?').run('MacBook', chat.id)
    expect(() => setThread(chat.id)).toThrow(/MacBook/)
    // Brought back: possible again
    repo.db.prepare('UPDATE projects SET locked_by_device = NULL WHERE id = ?').run(p.id)
    setThread(t.id)
    setProject()
    expect(projectAccounts(p.id)).toEqual({ 'claude-code': a.id })
  })
})
