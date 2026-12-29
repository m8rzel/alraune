// Hint after restart: threads running on quit and left behind after a crash, once, resumable.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { autoResumeInterrupted, collectInterruptedAtStartup, dismissInterrupted, interruptedNotice, rememberRunningAtQuit, resumeInterrupted } from '../src/main/threads/interrupted'
import { startThread, stopAllThreads, waitForThreadIdle } from '../src/main/threads/manager'

const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH || tmpdir()
mkdirSync(SCRATCH, { recursive: true })

/** Run stays open until stop() comes; the second run (resume) ends immediately. */
class HangingAdapter implements HarnessAdapter {
  starts = 0
  constructor(readonly id: HarnessAdapter['id']) {}
  async detect() {
    return { id: this.id, label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected' as const, detail: null, models: [] }
  }
  start(_input: HarnessRunInput): HarnessRun {
    this.starts++
    const q = new AsyncQueue<HarnessEvent>()
    if (this.starts > 2) {
      setTimeout(() => (q.push({ type: 'result', text: 'weiter' }), q.push({ type: 'exit', code: 0 }), q.close()), 5)
    } else q.push({ type: 'session', sessionId: `s${this.starts}` })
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
  const dir = mkdtempSync(join(SCRATCH, 'intr-repo-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  writeFileSync(join(dir, 'README.md'), '# Test\n')
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir })
  return dir
}

let fake: HangingAdapter
beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(SCRATCH, 'intr-data-')), deviceName: 'test' })
  fake = new HangingAdapter('claude-code')
  setAdapterForTests('claude-code', fake)
})
afterEach(() => setAdapterForTests('claude-code', null))

describe('hint after restart', () => {
  it('remembers running threads on quit, continues them after start and shows the rest with a button', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Alpha', path: gitProject() })
    const a = await startThread({ projectId: p.id, title: 'A', prompt: 'A', harness: 'claude-code', startedBy: 'user' })
    const b = await startThread({ projectId: p.id, title: 'B', prompt: 'B', harness: 'claude-code', startedBy: 'user' })
    const idle = repo.createThread({ projectId: p.id, title: 'Schon gestoppt', harness: 'claude-code', status: 'stopped' })
    await new Promise((r) => setTimeout(r, 30))
    // Quit: first remember, then stop (like installQuitHook)
    rememberRunningAtQuit()
    await stopAllThreads()
    expect(repo.getThread(a.id)!.status).toBe('stopped')
    // Crash leftover: thread is still on running in the DB
    const crashed = repo.createThread({ projectId: p.id, title: 'Abgestürzt', harness: 'claude-code', status: 'running' })

    expect(collectInterruptedAtStartup()).toBe(1)
    // A and B continue by themselves; the leftover this app has no record of only gets the button
    const n = interruptedNotice()!
    expect(n.threads.map((t) => t.threadId)).toEqual([crashed.id])
    expect(n.threads.some((t) => t.threadId === idle.id)).toBe(false)
    expect(n.threads[0].projectName).toBe('Alpha')

    // Second start without a new interruption: hint stays (not viewed yet), and A and B still continue
    collectInterruptedAtStartup()
    expect(interruptedNotice()!.threads).toHaveLength(1)
    expect(await autoResumeInterrupted()).toBe(2)

    const r = await resumeInterrupted()
    expect(r).toEqual({ resumed: 1, failed: [] })
    expect(interruptedNotice()).toBeNull()
    for (const id of [a.id, b.id, crashed.id]) await waitForThreadIdle(id)
  })

  it('individual threads: manually resumed ones drop out, × hides permanently', () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Beta', path: gitProject() })
    const t1 = repo.createThread({ projectId: p.id, title: 'Eins', harness: 'claude-code', status: 'running' })
    const t2 = repo.createThread({ projectId: p.id, title: 'Zwei', harness: 'claude-code', status: 'running' })
    collectInterruptedAtStartup()
    expect(interruptedNotice()!.threads).toHaveLength(2)
    repo.updateThread(t1.id, { status: 'done' })
    expect(interruptedNotice()!.threads.map((t) => t.threadId)).toEqual([t2.id])
    dismissInterrupted()
    expect(interruptedNotice()).toBeNull()
    collectInterruptedAtStartup()
    expect(interruptedNotice()).toBeNull()
  })

  it('no hint without interrupted threads; foreign IDs are ignored on resume', async () => {
    collectInterruptedAtStartup()
    expect(interruptedNotice()).toBeNull()
    expect(await resumeInterrupted(['thr_fremd'])).toEqual({ resumed: 0, failed: [] })
  })
})
