// ThreadManager flow with a fake adapter: events → messages, status, checklist, queue, switch, stop.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HarnessId, HarnessInfo, UiEvent } from '@shared/types'
import { clearHarnessLimit, setHarnessInfoProvider } from '../src/main/routing/availability'
import { addUiSink, internal } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { answerDecision, createDecision, waitForDecision } from '../src/main/services/decisions'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { bridgeCwd } from '../src/main/hub/connector-proxy'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { onThreadAttention, type ThreadAttention } from '../src/main/threads/events'
import { reservedMcpThreadProject, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { ensureInbox } from '../src/main/threads/inbox'
import {
  prewarmNewChat,
  recoverCrashedThreads,
  settleDirectThreads,
  resumeThread,
  runningThreadIds,
  sendToThread,
  startThread,
  stopThread,
  threadsPausedForHandoff,
  waitForThreadIdle
} from '../src/main/threads/manager'

/** Fake: plays a script per run; a script without 'exit' stays open until stop() comes. */
class FakeAdapter implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  scripts: HarnessEvent[][] = []
  /** Queue of the last run: tests can push events in from outside */
  queue: AsyncQueue<HarnessEvent> | null = null
  constructor(readonly id: HarnessAdapter['id']) {}
  async detect() {
    return { id: this.id, label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected' as const, detail: null, models: [] }
  }
  start(input: HarnessRunInput): HarnessRun {
    this.inputs.push(input)
    const script = this.scripts.shift() ?? [{ type: 'result', text: 'ok' }, { type: 'exit', code: 0 }]
    const q = new AsyncQueue<HarnessEvent>()
    this.queue = q
    void (async () => {
      for (const e of script) {
        await new Promise((r) => setTimeout(r, 2))
        q.push(e)
      }
      if (script.some((e) => e.type === 'exit')) q.close()
    })()
    return {
      events: q,
      stop: async () => {
        q.push({ type: 'exit', code: null })
        q.close()
      }
    }
  }
}

function gitProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-mgr-repo-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  writeFileSync(join(dir, 'README.md'), '# Test\n')
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir })
  return dir
}

let claude: FakeAdapter
let codex: FakeAdapter
let ui: UiEvent[]
let attention: ThreadAttention[]
let offs: Array<() => void>
let finished: Array<{ projectId: string; threadId: string; status: string; summary?: string }>

beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-mgr-')), deviceName: 'test' })
  claude = new FakeAdapter('claude-code')
  codex = new FakeAdapter('codex')
  setAdapterForTests('claude-code', claude)
  setAdapterForTests('codex', codex)
  ui = []
  attention = []
  finished = []
  const onFin = (e: (typeof finished)[number]) => finished.push(e)
  internal.on('thread.finished', onFin)
  offs = [addUiSink((e) => ui.push(e)), onThreadAttention((a) => attention.push(a)), () => internal.off('thread.finished', onFin)]
})
afterEach(() => {
  offs.forEach((o) => o())
  setAdapterForTests('claude-code', null)
  setAdapterForTests('codex', null)
})

describe('Push from the thread', () => {
  const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  /** Runs a thread that commits and pushes to main as a tool step; the run stays open until end(). */
  async function pushingThread(before: (folder: string) => void = () => undefined) {
    const folder = gitProject()
    const remote = mkdtempSync(join(tmpdir(), 'leitstand-mgr-remote-'))
    g(remote, 'init', '-q', '--bare')
    g(folder, 'branch', '-M', 'main')
    g(folder, 'remote', 'add', 'origin', remote)
    g(folder, 'push', '-q', '-u', 'origin', 'main')
    const p = getRepo().createProject({ name: 'Push', path: folder })
    claude.scripts.push([])
    const t = await startThread({ projectId: p.id, title: 'Push', prompt: 'x', harness: 'claude-code', startedBy: 'user' })
    before(folder)
    while (!claude.inputs.length) await new Promise((r) => setTimeout(r, 5))
    const wt = getRepo().getThread(t.id)!.worktreePath!
    writeFileSync(join(wt, 'README.md'), 'thread\n')
    g(wt, 'commit', '-qam', 'work')
    claude.queue!.push({ type: 'tool_use', id: 'x', name: 'Bash', summary: 'git push', input: { command: 'cd . && git push origin HEAD:main' } })
    g(wt, 'push', '-q', 'origin', 'HEAD:main')
    claude.queue!.push({ type: 'tool_result', id: 'x', output: 'ok' })
    const end = async () => {
      claude.queue!.push({ type: 'result', text: 'Gepusht.' })
      claude.queue!.push({ type: 'exit', code: 0 })
      claude.queue!.close()
      await waitForThreadIdle(t.id)
      return getRepo().getThread(t.id)!
    }
    return { p, folder, wt, end }
  }
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 20))
    expect(ok()).toBe(true)
  }

  it('to the project branch: the folder follows while the thread still runs, the thread counts as merged at the end', async () => {
    const { folder, wt, end } = await pushingThread()
    await until(() => g(folder, 'rev-parse', 'HEAD') === g(wt, 'rev-parse', 'HEAD'))
    expect(await end()).toMatchObject({ status: 'done', stepText: 'Übernommen in main' })
  })

  it('blocked by an uncommitted change: told right away, the thread stays open', async () => {
    const { p, folder, end } = await pushingThread((f) => writeFileSync(join(f, 'README.md'), 'mine\n'))
    const told = () => getRepo().listMessages(p.id, null).filter((m) => m.meta.event === 'folder.behind')
    await until(() => told().length === 1)
    expect(await end()).toMatchObject({ status: 'review', stepText: 'Gepusht – noch nicht im Projektordner' })
    expect(told()).toHaveLength(1)
    expect(g(folder, 'status', '--porcelain')).toContain('README.md')
  })
})

describe('ThreadManager', () => {
  it('a long result: short in the project chat and in the notification, the whole text in the details', async () => {
    const p = getRepo().createProject({ name: 'Lang', path: gitProject() })
    const long = `Die Startseite lädt jetzt doppelt so schnell. ${'Dafür wurde vieles umgebaut und geprüft. '.repeat(12)}\n\nTechnik: 68 Tests.`
    claude.scripts.push([{ type: 'text', text: long }, { type: 'result', text: long }, { type: 'exit', code: 0 }])
    const t = await startThread({ projectId: p.id, title: 'Tempo', prompt: 'x', harness: 'claude-code', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    const m = getRepo().listMessages(p.id, null).find((x) => x.role === 'thread' && x.meta.threadId === t.id)!
    expect(m.content.length).toBeLessThan(330)
    expect(m.meta.details).toBe(long)
    expect(attention.at(-1)!.text).toMatch(/^Die Startseite lädt jetzt doppelt so schnell\..*geprüft\.$/)
    expect(attention.at(-1)!.text.length).toBeLessThanOrEqual(200)
  })

  it('starts: routing status line, worktree, events → messages, checklist, status review, summary in the project chat', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: gitProject() })
    claude.scripts.push([
      { type: 'session', sessionId: 'sess-1' },
      { type: 'text', text: 'Ich ', partial: true },
      { type: 'text', text: 'fange an.', partial: true },
      { type: 'text', text: 'Ich fange an.' },
      { type: 'tool_use', id: 't1', name: 'TodoWrite', input: { todos: [{ content: 'Datei anlegen', status: 'in_progress' }, { content: 'Antworten', status: 'pending' }] }, summary: 'Checkliste' },
      { type: 'tool_result', id: 't1', output: 'ok' },
      { type: 'tool_use', id: 't2', name: 'Write', input: { file_path: 'hallo.txt', content: 'Hallo' }, summary: 'Schreibt hallo.txt' },
      { type: 'file_changed', path: 'hallo.txt' },
      { type: 'tool_result', id: 't2', output: 'File created' },
      { type: 'text', text: 'fertig' },
      { type: 'result', text: 'fertig', costUsd: 0.01 },
      { type: 'exit', code: 0 }
    ])
    const t = await startThread({ projectId: p.id, title: 'Hallo-Datei', prompt: 'Lege hallo.txt an', startedBy: 'user' })
    expect(t.harness).toBe('claude-code')
    expect(t.worktreePath).toContain(join('worktrees', p.id, t.id))
    expect(t.branch).toMatch(/^leitstand\/hallo-datei-/)
    // What the stub's write event describes really exists in the worktree (otherwise it would be "nothing changed")
    writeFileSync(join(t.worktreePath!, 'hallo.txt'), 'Hallo')
    await waitForThreadIdle(t.id)

    const done = repo.getThread(t.id)!
    expect(done).toMatchObject({ status: 'review', sessionId: 'sess-1', unread: true, stepText: 'Fertig – Review bereit' })
    const msgs = repo.listMessages(p.id, t.id)
    expect(msgs[0]).toMatchObject({ role: 'system', kind: 'status', meta: { routing: true } })
    expect(msgs[0].content).toMatch(/^Claude Code gewählt/)
    expect(msgs.find((m) => m.kind === 'text' && m.role === 'user')?.content).toBe('Lege hallo.txt an')
    expect(msgs.some((m) => m.kind === 'status' && m.content.includes('Eigener Worktree'))).toBe(true)
    const texts = msgs.filter((m) => m.role === 'thread' && m.kind === 'text').map((m) => m.content)
    expect(texts).toEqual(['Ich fange an.', 'fertig'])
    // a completed stream message no longer counts as "streaming" (otherwise the writing cursor would stay)
    expect(msgs.find((m) => m.content === 'Ich fange an.')?.meta).toMatchObject({ streaming: false, harness: 'claude-code' })
    expect(msgs.filter((m) => m.kind === 'tool_use').map((m) => m.content)).toEqual(['Schreibt hallo.txt'])
    expect(msgs.filter((m) => m.kind === 'tool_result').map((m) => m.content)).toEqual(['File created'])
    expect(repo.getChecklist(t.id).map((c) => [c.text, c.state])).toEqual([
      ['Datei anlegen', 'doing'],
      ['Antworten', 'todo']
    ])
    // Live text: created once (empty), then deltas with the new chunks
    const deltas = ui.filter((e) => e.type === 'message.delta').map((e) => (e as any).text)
    expect(deltas).toEqual(['Ich ', 'fange an.'])
    expect(ui.some((e) => e.type === 'checklist.updated')).toBe(true)
    // Project chat: thread_card + summary
    const chat = repo.listMessages(p.id, null)
    expect(chat.map((m) => m.kind)).toEqual(['thread_card', 'text'])
    expect(chat[1]).toMatchObject({ role: 'thread', meta: { threadId: t.id, threadTitle: 'Hallo-Datei' } })
    expect(chat[1].content).toContain('fertig')
    expect(attention.map((a) => a.kind)).toEqual(['finished'])
    // origin: started directly in the UI (no own reply from the coordinator)
    expect(finished).toEqual([{ projectId: p.id, threadId: t.id, status: 'review', summary: 'fertig', origin: 'user' }])
    expect(repo.listMessages(p.id, null)[0].meta).toMatchObject({ threadId: t.id, harness: 'claude-code' })
    // System context contains project and thread rules
    expect(claude.inputs[0].systemContext).toContain('# Project: Demo')
    expect(claude.inputs[0].systemContext).toContain('Rules for this thread')
    // In every message the most important sentence first
    expect(claude.inputs[0].systemContext).toMatch(/most important sentence comes first[^\n]*bold only what is decisive/)
    expect(claude.inputs[0].location.cwd).toBe(t.worktreePath)
    expect(claude.inputs[0].resumeSessionId).toBeNull()
  })

  it('only read (no change, no commit) → straight to "Done" instead of "Ready for review"', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Nur lesen', path: gitProject() })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-r' }, { type: 'text', text: 'Zwei Funktionen.' }, { type: 'result', text: 'Zwei Funktionen.' }, { type: 'exit', code: 0 }])
    const t = await startThread({ projectId: p.id, title: 'Zählen', prompt: 'Wie viele Funktionen? Nichts ändern.', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    expect(repo.getThread(t.id)).toMatchObject({ status: 'done', stepText: 'Fertig – nichts geändert' })
  })

  it('on app start: finished threads without an own branch leave "Ready for review", the order stays', () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Alt', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    const make = (patch: object) => repo.updateThread(repo.createThread({ projectId: p.id, title: 'A', harness: 'claude-code', status: 'review' }).id, { stepText: 'Fertig – Review bereit', ...patch })
    const direct = make({})
    const own = make({ branch: 'leitstand/a-1' })
    const away = make({ lockedByDevice: 'Mac mini' })
    const asks = make({ status: 'needs_you', stepText: 'Welche Farbe?' })
    settleDirectThreads()
    expect(repo.getThread(direct.id)).toMatchObject({ status: 'done', stepText: 'Fertig', updatedAt: direct.updatedAt })
    expect(repo.getThread(own.id)).toMatchObject({ status: 'review', stepText: 'Fertig – Review bereit' })
    expect(repo.getThread(away.id)!.status).toBe('review')
    expect(repo.getThread(asks.id)!.status).toBe('needs_you')
  })

  it('follow-up message resumes the session; during a run it lands in the queue', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push(
      [{ type: 'session', sessionId: 'sess-a' }, { type: 'text', text: 'eins' }, { type: 'result', text: 'eins' }, { type: 'exit', code: 0 }],
      [{ type: 'text', text: 'zwei' }, { type: 'result', text: 'zwei' }, { type: 'exit', code: 0 }]
    )
    const t = await startThread({ projectId: p.id, title: 'Q', prompt: 'los', startedBy: 'coordinator' })
    expect(repo.getThread(t.id)!.worktreePath).toBe(p.path) // no git → project folder
    await sendToThread(t.id, 'und weiter') // still running → queue
    await waitForThreadIdle(t.id)
    expect(claude.inputs).toHaveLength(2)
    expect(claude.inputs[1]).toMatchObject({ prompt: 'und weiter', resumeSessionId: 'sess-a' })
    expect(claude.inputs[1].resumeContext).toMatch(/Write for people[\s\S]*no branch names, commit hashes or tool names/)
    // works directly in the project folder: nothing to apply, so it does not wait for a review
    expect(repo.getThread(t.id)).toMatchObject({ status: 'done', stepText: 'Fertig', unread: true })
    // coordinator start: no thread_card, but summary
    expect(repo.listMessages(p.id, null).map((m) => m.kind)).toEqual(['text'])
    expect(repo.listMessages(p.id, t.id).find((m) => m.content === 'los')?.role).toBe('coordinator')
  })

  it('error → failed; harness switch starts a new session with history', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-x' }, { type: 'error', message: 'kaputt' }, { type: 'exit', code: 1 }])
    const t = await startThread({ projectId: p.id, title: 'F', prompt: 'mach was', model: 'haiku' })
    await waitForThreadIdle(t.id)
    expect(repo.getThread(t.id)!.status).toBe('failed')
    expect(repo.getThread(t.id)!.model).toBe('haiku')
    expect(attention.at(-1)?.kind).toBe('failed')
    expect(repo.listMessages(p.id, t.id).some((m) => m.kind === 'error' && m.content === 'kaputt')).toBe(true)

    codex.scripts.push([{ type: 'session', sessionId: 'cx-1' }, { type: 'text', text: 'Codex hier' }, { type: 'result', text: 'Codex hier' }, { type: 'exit', code: 0 }])
    await sendToThread(t.id, 'versuch du es', { harness: 'codex', switchMode: 'once' })
    await waitForThreadIdle(t.id)
    const after = repo.getThread(t.id)!
    expect(after).toMatchObject({ harness: 'codex', sessionId: 'cx-1', status: 'done' })
    expect(codex.inputs[0].resumeSessionId).toBeNull()
    expect(codex.inputs[0].systemContext).toContain('Previous history')
    expect(codex.inputs[0].systemContext).toContain('mach was')
    expect(repo.listMessages(p.id, t.id).some((m) => m.kind === 'status' && m.content.includes('Wechsel von Claude Code zu Codex'))).toBe(true)
    expect(after.model).toBeNull() // Codex: do not take over a Claude model

    // Switching back: resume the Claude session and restore the model used there (not silently the default)
    claude.scripts.push([{ type: 'text', text: 'zurück' }, { type: 'result', text: 'zurück' }, { type: 'exit', code: 0 }])
    await sendToThread(t.id, 'und wieder du', { harness: 'claude-code', switchMode: 'once' })
    await waitForThreadIdle(t.id)
    expect(repo.getThread(t.id)).toMatchObject({ harness: 'claude-code', model: 'haiku', sessionId: 'sess-x' })
    expect(claude.inputs.at(-1)).toMatchObject({ model: 'haiku', resumeSessionId: 'sess-x' })
  })

  it('stop for device switch and resume; crash cleanup', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-h' }, { type: 'text', text: 'arbeite …', partial: true }]) // stays open
    const t = await startThread({ projectId: p.id, title: 'H', prompt: 'lange Aufgabe' })
    await new Promise((r) => setTimeout(r, 30))
    expect(runningThreadIds(p.id)).toEqual([t.id])
    await stopThread(t.id, { forHandoff: true })
    expect(runningThreadIds(p.id)).toEqual([])
    expect(repo.getThread(t.id)).toMatchObject({ status: 'stopped', sessionId: 'sess-h' })
    expect(threadsPausedForHandoff(p.id)).toEqual([t.id])
    expect(attention).toHaveLength(0) // stop is not "done"
    expect(finished.map((f) => f.status)).toEqual(['stopped'])

    await resumeThread(t.id)
    await waitForThreadIdle(t.id)
    expect(claude.inputs[1]).toMatchObject({ resumeSessionId: 'sess-h', prompt: 'Continue where you left off.' })
    expect(threadsPausedForHandoff(p.id)).toEqual([])
    expect(repo.getThread(t.id)!.status).toBe('done')

    const crashed = repo.createThread({ projectId: p.id, title: 'C', harness: 'claude-code', status: 'running' })
    const half = repo.addMessage({ projectId: p.id, threadId: crashed.id, role: 'thread', kind: 'text', content: 'Ich schrei', meta: { streaming: true } })
    const empty = repo.addMessage({ projectId: p.id, threadId: crashed.id, role: 'thread', kind: 'text', content: '', meta: { streaming: true } })
    expect(recoverCrashedThreads()).toBe(1)
    expect(repo.getThread(crashed.id)!.status).toBe('stopped')
    const after = repo.listMessages(p.id, crashed.id)
    expect(after.find((m) => m.id === half.id)).toMatchObject({ content: 'Ich schrei', meta: { streaming: false, interrupted: true } })
    expect(after.find((m) => m.id === empty.id)!.content).toContain('verloren')
  })

  it('limit without fallback: only one limit message, not additionally the CLI\'s error result', async () => {
    const repo = getRepo()
    // Only Claude Code available: no fallback (and never a real CLI from detection)
    const info = (id: HarnessId, status: HarnessInfo['status']): HarnessInfo => ({ id, label: id, installed: status !== 'not_installed', binaryPath: null, version: '1', loggedIn: status === 'connected', plan: null, status, detail: null, models: [] })
    setHarnessInfoProvider(() => [info('claude-code', 'connected'), info('codex', 'not_installed'), info('gemini', 'not_installed'), info('opencode', 'not_installed'), info('grok', 'not_installed')])
    offs.push(() => {
      setHarnessInfoProvider(null)
      clearHarnessLimit()
    })
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([
      { type: 'session', sessionId: 'sess-l' },
      { type: 'limit', message: 'Nutzungslimit von Claude Code erreicht', resetsAt: new Date(Date.now() + 3600_000).toISOString() },
      { type: 'limit', message: 'Claude AI usage limit reached' },
      { type: 'result', text: 'Claude AI usage limit reached', isError: true },
      { type: 'exit', code: 1 }
    ])
    const t = await startThread({ projectId: p.id, title: 'L', prompt: 'x', harness: 'claude-code' })
    await waitForThreadIdle(t.id)
    const errs = repo.listMessages(p.id, t.id).filter((m) => m.kind === 'error')
    expect(errs.map((m) => m.content)).toEqual(['Limit erreicht: Nutzungslimit von Claude Code erreicht'])
    expect(repo.getThread(t.id)!.stepText).toBe('Limit erreicht')
  })

  it('no network: retries as step text, explained once; error only once', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([
      { type: 'session', sessionId: 'sess-n' },
      { type: 'retry', attempt: 1, maxRetries: 10 },
      { type: 'retry', attempt: 2, maxRetries: 10 },
      { type: 'error', message: 'API Error: Connection refused' },
      { type: 'result', text: 'API Error: Connection refused', isError: true },
      { type: 'exit', code: 1 }
    ])
    const t = await startThread({ projectId: p.id, title: 'N', prompt: 'x' })
    await waitForThreadIdle(t.id)
    const msgs = repo.listMessages(p.id, t.id)
    expect(msgs.filter((m) => m.meta.retry === true)).toHaveLength(1)
    expect(msgs.filter((m) => m.content === 'API Error: Connection refused')).toHaveLength(1)
    expect(ui.some((e) => e.type === 'thread.updated')).toBe(true)
    expect(repo.getThread(t.id)!.status).toBe('failed')
  })

  it('open cards are aborted when no run is waiting for them anymore (stop, crash)', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-k' }, { type: 'text', text: 'warte …', partial: true }]) // stays open
    const t = await startThread({ projectId: p.id, title: 'K', prompt: 'Aufgabe' })
    await new Promise((r) => setTimeout(r, 30))
    const d = createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Darf ich?', options: [{ id: 'o1', label: 'Erlauben' }] })
    const waiting = waitForDecision(d.id)
    await stopThread(t.id)
    expect(repo.getDecision(d.id)!.status).toBe('cancelled')
    await expect(waiting).resolves.toBe('') // waiters do not hang
    expect(repo.getThread(t.id)!.status).toBe('stopped')

    // Crash: needs_you with an open card → stopped; needs_you without a card (question in the text) stays
    const withCard = repo.createThread({ projectId: p.id, title: 'W', harness: 'claude-code', status: 'running' })
    const d2 = createDecision({ projectId: p.id, threadId: withCard.id, kind: 'permission', question: 'Darf ich?', options: [{ id: 'o1', label: 'Erlauben' }] })
    const asked = repo.createThread({ projectId: p.id, title: 'F', harness: 'claude-code', status: 'needs_you' })
    expect(repo.getThread(withCard.id)!.status).toBe('needs_you')
    const neverStarted = repo.createThread({ projectId: p.id, title: 'Q', harness: 'claude-code', status: 'queued' })
    expect(recoverCrashedThreads()).toBe(2)
    expect(repo.getThread(neverStarted.id)!.status).toBe('stopped')
    expect(repo.getThread(withCard.id)!.status).toBe('stopped')
    expect(repo.getDecision(d2.id)!.status).toBe('cancelled')
    expect(repo.getThread(asked.id)!.status).toBe('needs_you')
    // an orphaned card on an already stopped thread (e.g. from an older state) is also closed on start
    const old = createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Alt?', options: [{ id: 'o1', label: 'Erlauben' }] })
    repo.updateThread(t.id, { status: 'stopped' })
    expect(recoverCrashedThreads()).toBe(0)
    expect(repo.getDecision(old.id)!.status).toBe('cancelled')
    expect(repo.getThread(t.id)!.status).toBe('stopped')
  })

  it('aborted card cannot be answered afterwards', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-c' }])
    const t = await startThread({ projectId: p.id, title: 'C', prompt: 'x' })
    await new Promise((r) => setTimeout(r, 20))
    const d = createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Darf ich?', options: [{ id: 'o1', label: 'Erlauben' }] })
    await stopThread(t.id)
    const after = answerDecision(d.id, 'o1')
    expect(after.status).toBe('cancelled')
    expect(repo.getDecision(d.id)).toMatchObject({ status: 'cancelled', answer: '' })
    expect(repo.listEvents({ type: 'decision.answered', limit: 10 })).toHaveLength(0)
    expect(repo.getThread(t.id)!.status).toBe('stopped')
  })

  it('run ends with an open card → card closed, thread no longer on "waiting for you"', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-o' }])
    const t = await startThread({ projectId: p.id, title: 'O', prompt: 'x' })
    await new Promise((r) => setTimeout(r, 20))
    const d = createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Darf ich?', options: [{ id: 'o1', label: 'Erlauben' }] })
    const waiting = waitForDecision(d.id)
    expect(repo.getThread(t.id)!.status).toBe('needs_you')
    claude.queue!.push({ type: 'result', text: 'fertig ohne Antwort' })
    claude.queue!.push({ type: 'exit', code: 0 })
    claude.queue!.close()
    await waitForThreadIdle(t.id)
    await expect(waiting).resolves.toBe('')
    await new Promise((r) => setTimeout(r, 10)) // waiters (e.g. MCP prompt) catch up
    expect(repo.getDecision(d.id)!.status).toBe('cancelled')
    expect(repo.getThread(t.id)).toMatchObject({ status: 'review', stepText: 'Lauf endete, während eine Frage offen war – schreib einfach weiter, um fortzusetzen' })
  })

  it('retry: "Keine Verbindung" disappears as soon as it continues; partial text is saved periodically', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-r' }, { type: 'retry', attempt: 1, maxRetries: 10 }])
    const t = await startThread({ projectId: p.id, title: 'R', prompt: 'x' })
    await new Promise((r) => setTimeout(r, 30))
    expect(repo.getThread(t.id)!.stepText).toBe('Keine Verbindung – Versuch 1 von 10')
    claude.queue!.push({ type: 'text', text: 'Hallo ', partial: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(repo.getThread(t.id)!.stepText).not.toMatch(/Keine Verbindung/)
    const msg = () => repo.listMessages(p.id, t.id).find((m) => m.meta.streaming === true)
    expect(msg()!.content).toBe('') // first part not saved yet
    await new Promise((r) => setTimeout(r, 1050))
    claude.queue!.push({ type: 'text', text: 'Welt', partial: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(msg()!.content).toBe('Hallo Welt') // saved after STREAM_SAVE_MS, still during the run
    claude.queue!.push({ type: 'exit', code: 0 })
    claude.queue!.close()
    await waitForThreadIdle(t.id)
  })

  it('thread_start reports branch and worktree to the coordinator', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: gitProject() })
    const def = coordinatorToolDefs(p.id, () => undefined).find((x) => x.name === 'thread_start')!
    const res = (await def.handler({ title: 'Login fixen', prompt: 'Behebe den Login', harness: 'claude-code' } as never, {})) as { content: Array<{ text: string }> }
    expect(res.content[0].text).toMatch(/^Thread started: thr_\w+ "Login fixen" with Claude Code\./)
    expect(res.content[0].text).toMatch(/Works in its own Git worktree on branch leitstand\/login-fixen-\w+ – separate from other threads/)
    const t = repo.listThreads(p.id).find((x) => x.title === 'Login fixen')!
    await waitForThreadIdle(t.id)
  })
})

describe('costs per run (block 4)', () => {
  it('thread.run carries reported tokens and costs; without a cost figure the price stays unknown', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Kosten', path: gitProject() })
    codex.scripts.push([
      { type: 'text', text: 'fertig' },
      { type: 'result', text: 'fertig', inputTokens: 1200, outputTokens: 80 },
      { type: 'exit', code: 0 }
    ])
    const t = await startThread({ projectId: p.id, title: 'Token', prompt: 'x', harness: 'codex', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    const runs = repo.listEvents({ projectId: p.id, type: 'thread.run' })
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ threadId: t.id, payload: { inputTokens: 1200, outputTokens: 80, harness: 'codex' } })
    expect(runs[0].payload.costUsd).toBeUndefined()
    const { threadCosts } = await import('../src/main/review/costs')
    expect(threadCosts(t.id)).toEqual({ runs: 1, costUsd: null, inputTokens: 1200, outputTokens: 80 })
  })
})

describe('prewarming a new chat', () => {
  it('chat without project with fixed harness: start takes over the reserved ID with equal inputs; a different model discards it', async () => {
    const warmed: HarnessRunInput[] = []
    const discarded: string[] = []
    Object.assign(claude, {
      prewarm: (i: HarnessRunInput) => void warmed.push(i),
      discardWarm: async (id?: string) => void discarded.push(id ?? '*'),
      warmCount: () => warmed.length - discarded.length,
      isWarm: (id: string) => warmed.some((w) => w.threadId === id) && !discarded.includes(id)
    })
    setMcpEndpointResolver((scope) => ({ url: `http://127.0.0.1:1/mcp?thread=${scope.threadId}`, token: 'x' }))
    try {
      const inbox = ensureInbox()
      await prewarmNewChat({ projectId: inbox.id, harness: 'claude-code' })
      expect(warmed).toHaveLength(1)
      const id = warmed[0].threadId
      expect(reservedMcpThreadProject(id)).toBe(inbox.id)
      const t = await startThread({ projectId: inbox.id, title: '', prompt: 'Hallo, was geht?', harness: 'claude-code' })
      expect(t.id).toBe(id)
      await waitForThreadIdle(t.id)
      const { prompt: _a, ...run } = claude.inputs.at(-1)!
      const { prompt: _b, ...warm } = warmed[0]
      expect(run).toEqual(warm)
      expect(run.systemContext).toMatch(/One question per card[^\n]*Consequences, costs/)
      expect(reservedMcpThreadProject(id)).toBeNull()

      // Reserved with the default model, sent with another → new ID, prewarmed process discarded
      await prewarmNewChat({ projectId: inbox.id, harness: 'claude-code' })
      const id2 = warmed.at(-1)!.threadId
      const t2 = await startThread({ projectId: inbox.id, title: '', prompt: 'Noch was', harness: 'claude-code', model: 'haiku' })
      expect(t2.id).not.toBe(id2)
      expect(discarded).toContain(id2)
      expect(reservedMcpThreadProject(id2)).toBeNull()
      await waitForThreadIdle(t2.id)
    } finally {
      setMcpEndpointResolver(null)
    }
  })

  it('project thread: worktree with a provisional branch, renamed on send; equal inputs; discarded worktree disappears', async () => {
    const warmed: HarnessRunInput[] = []
    const discarded: string[] = []
    Object.assign(claude, {
      prewarm: (i: HarnessRunInput) => void warmed.push(i),
      discardWarm: async (id?: string) => void discarded.push(id ?? '*'),
      warmCount: () => warmed.length - discarded.length,
      isWarm: (id: string) => warmed.some((w) => w.threadId === id) && !discarded.includes(id)
    })
    setMcpEndpointResolver((scope) => ({ url: `http://127.0.0.1:1/mcp?thread=${scope.threadId}`, token: 'x' }))
    const repoDir = gitProject()
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repoDir }).toString().trim()
    try {
      const p = getRepo().createProject({ name: 'Repo', path: repoDir })
      await prewarmNewChat({ projectId: p.id, harness: 'claude-code' })
      expect(warmed).toHaveLength(1)
      const w = warmed[0]
      const id = w.threadId
      // Worktree already exists, context without title and branch name
      expect(git('worktree', 'list')).toContain(id)
      expect(w.systemContext).not.toMatch(/Thread: /)
      expect(w.systemContext).toContain('git branch --show-current')
      // stdio connectors via the bridge already start during prewarming in the worktree, not in the main checkout
      expect(bridgeCwd(p.id, id)).toBe(w.location.cwd)
      expect(w.location.cwd).not.toBe(repoDir)
      const t = await startThread({ projectId: p.id, title: '', prompt: 'Login-Seite bauen', harness: 'claude-code' })
      expect(t.id).toBe(id)
      await waitForThreadIdle(t.id)
      const { prompt: _a, ...run } = claude.inputs.at(-1)!
      const { prompt: _b, ...warm } = w
      expect(run).toEqual(warm)
      // Branch now carries the title, the provisional one is gone
      const now = getRepo().getThread(id)!
      expect(now.branch).toMatch(/^leitstand\/login-seite-bauen-/)
      expect(git('branch', '--list', now.branch!)).toContain(now.branch!)
      expect(git('branch', '--list', 'leitstand/thread-*')).toBe('')

      // Prewarmed, then sent with another harness → worktree and provisional branch are cleaned up
      await prewarmNewChat({ projectId: p.id, harness: 'claude-code' })
      const id2 = warmed.at(-1)!.threadId
      expect(git('worktree', 'list')).toContain(id2)
      const t2 = await startThread({ projectId: p.id, title: '', prompt: 'Etwas anderes', harness: 'codex' })
      expect(t2.id).not.toBe(id2)
      await waitForThreadIdle(t2.id)
      for (let i = 0; i < 50 && git('worktree', 'list').includes(id2); i++) await new Promise((r) => setTimeout(r, 20))
      expect(git('worktree', 'list')).not.toContain(id2)
      expect(git('branch', '--list', 'leitstand/thread-*')).toBe('')
    } finally {
      setMcpEndpointResolver(null)
    }
  })
})
