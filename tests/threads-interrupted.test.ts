// Hinweis nach Neustart: beim Beenden laufende und beim Absturz liegengebliebene Threads, einmalig, fortsetzbar.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { collectInterruptedAtStartup, dismissInterrupted, interruptedNotice, rememberRunningAtQuit, resumeInterrupted } from '../src/main/threads/interrupted'
import { startThread, stopAllThreads, waitForThreadIdle } from '../src/main/threads/manager'

const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH || tmpdir()
mkdirSync(SCRATCH, { recursive: true })

/** Lauf bleibt offen, bis stop() kommt; der zweite Lauf (Fortsetzen) endet sofort. */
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

describe('Hinweis nach Neustart', () => {
  it('merkt laufende Threads beim Beenden, zeigt sie nach dem Start einmal und setzt alle fort', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Alpha', path: gitProject() })
    const a = await startThread({ projectId: p.id, title: 'A', prompt: 'A', harness: 'claude-code', startedBy: 'user' })
    const b = await startThread({ projectId: p.id, title: 'B', prompt: 'B', harness: 'claude-code', startedBy: 'user' })
    const idle = repo.createThread({ projectId: p.id, title: 'Schon gestoppt', harness: 'claude-code', status: 'stopped' })
    await new Promise((r) => setTimeout(r, 30))
    // Beenden: erst merken, dann anhalten (wie installQuitHook)
    rememberRunningAtQuit()
    await stopAllThreads()
    expect(repo.getThread(a.id)!.status).toBe('stopped')
    // Absturz-Rest: Thread steht noch auf running in der DB
    const crashed = repo.createThread({ projectId: p.id, title: 'Abgestürzt', harness: 'claude-code', status: 'running' })

    expect(collectInterruptedAtStartup()).toBe(1)
    const n = interruptedNotice()!
    expect(n.threads.map((t) => t.threadId).sort()).toEqual([a.id, b.id, crashed.id].sort())
    expect(n.threads.some((t) => t.threadId === idle.id)).toBe(false)
    expect(n.threads[0].projectName).toBe('Alpha')

    // Zweiter Start ohne neue Unterbrechung: Hinweis bleibt (noch nicht angesehen)
    collectInterruptedAtStartup()
    expect(interruptedNotice()!.threads).toHaveLength(3)

    const r = await resumeInterrupted()
    expect(r).toEqual({ resumed: 3, failed: [] })
    expect(interruptedNotice()).toBeNull()
    for (const id of [a.id, b.id, crashed.id]) await waitForThreadIdle(id)
  })

  it('einzelne Threads: manuell fortgesetzte fallen heraus, × blendet dauerhaft aus', () => {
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

  it('ohne unterbrochene Threads kein Hinweis; fremde IDs werden beim Fortsetzen ignoriert', async () => {
    collectInterruptedAtStartup()
    expect(interruptedNotice()).toBeNull()
    expect(await resumeInterrupted(['thr_fremd'])).toEqual({ resumed: 0, failed: [] })
  })
})
