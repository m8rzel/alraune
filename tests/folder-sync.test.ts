// Project folder stays up to date: throwaway repos with a local bare remote. Never touches real projects.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ThreadStatus } from '@shared/types'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { FETCH_GAP_MS, holdFolder, syncFolder, syncProject } from '../src/main/projects/folder-sync'
import { followPush, notePullRequestStates, settlePushed, takeOverApplied } from '../src/main/review/arrived'
import { threadDiff } from '../src/main/review/diff'
import { mergePreview, mergeThread, unappliedFiles } from '../src/main/review/merge'
import { discardPreparedWorkdir, prepareWorkdir, refreshPreparedWorkdir } from '../src/main/threads/worktree'

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const head = (cwd: string, ref = 'HEAD') => g(cwd, 'rev-parse', ref)

function commit(cwd: string, file: string, text: string, msg = file): string {
  writeFileSync(join(cwd, file), text)
  g(cwd, 'add', '-A')
  g(cwd, 'commit', '-qm', msg)
  return head(cwd)
}

/** Bare remote, the user's project folder and another computer. */
function setup() {
  const root = tmp('folder-sync-')
  const remote = join(root, 'remote.git')
  g(root, 'init', '-q', '--bare', '-b', 'main', remote)
  const folder = join(root, 'folder')
  g(root, 'clone', '-q', remote, folder)
  g(folder, 'checkout', '-q', '-b', 'main')
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false']]) g(folder, 'config', k, v)
  commit(folder, 'a.txt', 'a\n')
  g(folder, 'push', '-q', '-u', 'origin', 'main')
  const other = join(root, 'other')
  g(root, 'clone', '-q', remote, other)
  const elsewhere = (file = 'b.txt', text = 'b\n'): string => {
    g(other, 'pull', '-q', '--ff-only')
    const c = commit(other, file, text)
    g(other, 'push', '-q')
    return c
  }
  return { root, remote, folder, other, elsewhere, project: getRepo().createProject({ name: 'Test', path: folder }) }
}
type Setup = ReturnType<typeof setup>

async function startThread(s: Setup, title = 'Aufgabe', status: ThreadStatus = 'review') {
  const repo = getRepo()
  const th = repo.createThread({ projectId: s.project.id, title, harness: 'claude-code', status })
  const wd = await prepareWorkdir({ projectPath: s.folder, dataDir: getCtx().dataDir, projectId: s.project.id, threadId: th.id, title, location: 'local' })
  repo.updateThread(th.id, { worktreePath: wd.path, branch: wd.branch })
  return { id: th.id, wt: wd.path, branch: wd.branch!, wd }
}
const now = { minGapMs: 0 }
const chat = (s: Setup) => getRepo().listMessages(s.project.id, null).map((m) => m.content)

beforeEach(() => {
  initContext({ dataDir: tmp('folder-sync-data-'), deviceName: 'test' })
})

describe('project folder', () => {
  it('only behind: moves forward by itself', async () => {
    const s = setup()
    const c = s.elsewhere()
    expect(await syncProject(s.project.id, now)).toBeNull()
    expect(head(s.folder)).toBe(c)
    expect(readFileSync(join(s.folder, 'b.txt'), 'utf8')).toBe('b\n')
    expect(g(s.folder, 'status', '--porcelain')).toBe('')
    expect(g(s.folder, 'stash', 'list')).toBe('')
  })

  it('fetches at most once per interval, immediately with gap 0', async () => {
    const s = setup()
    await syncFolder(s.folder)
    const before = head(s.folder)
    const c = s.elsewhere()
    await syncFolder(s.folder, { minGapMs: FETCH_GAP_MS })
    expect(head(s.folder)).toBe(before)
    await syncFolder(s.folder, now)
    expect(head(s.folder)).toBe(c)
  })

  it('uncommitted changes elsewhere: untouched, updates on click and keeps them', async () => {
    const s = setup()
    const c = s.elsewhere()
    writeFileSync(join(s.folder, 'a.txt'), 'mine\n')
    const before = head(s.folder)
    expect(await syncProject(s.project.id, now)).toEqual({ branch: 'main', behind: 1, blocker: 'changes', files: 0 })
    expect(head(s.folder)).toBe(before)
    expect(await syncProject(s.project.id, { ...now, byUser: true })).toBeNull()
    expect(head(s.folder)).toBe(c)
    expect(readFileSync(join(s.folder, 'a.txt'), 'utf8')).toBe('mine\n')
    expect(g(s.folder, 'stash', 'list')).toBe('')
  })

  it('uncommitted changes in the same file: refused on click too', async () => {
    const s = setup()
    s.elsewhere('a.txt', 'theirs\n')
    writeFileSync(join(s.folder, 'a.txt'), 'mine\n')
    const before = head(s.folder)
    expect(await syncProject(s.project.id, now)).toMatchObject({ blocker: 'overlap', files: 1 })
    await expect(syncProject(s.project.id, { ...now, byUser: true })).rejects.toThrow('selbst geändert')
    expect(head(s.folder)).toBe(before)
    expect(readFileSync(join(s.folder, 'a.txt'), 'utf8')).toBe('mine\n')
  })

  it('an ignored file is never overwritten', async () => {
    const s = setup()
    writeFileSync(join(s.folder, '.git', 'info', 'exclude'), 'secret.txt\n')
    writeFileSync(join(s.folder, 'secret.txt'), 'mine\n')
    s.elsewhere('secret.txt', 'theirs\n')
    expect(await syncProject(s.project.id, now)).toMatchObject({ behind: 1, blocker: null })
    expect(readFileSync(join(s.folder, 'secret.txt'), 'utf8')).toBe('mine\n')
  })

  it('diverged: nothing changes, no merge commit, reason instead of a click', async () => {
    const s = setup()
    s.elsewhere()
    const own = commit(s.folder, 'own.txt', 'x\n')
    expect(await syncProject(s.project.id, now)).toMatchObject({ behind: 1, blocker: 'diverged' })
    await expect(syncProject(s.project.id, { ...now, byUser: true })).rejects.toThrow('eigene Commits')
    expect(head(s.folder)).toBe(own)
  })

  it('unfinished merge: hands off', async () => {
    const s = setup()
    s.elsewhere()
    writeFileSync(join(s.folder, '.git', 'MERGE_HEAD'), `${head(s.folder)}\n`)
    const before = head(s.folder)
    expect(await syncProject(s.project.id, now)).toMatchObject({ blocker: 'operation' })
    expect(head(s.folder)).toBe(before)
  })

  it('offline: quiet, quick, nothing changes', async () => {
    const s = setup()
    s.elsewhere()
    renameSync(s.remote, `${s.remote}.gone`)
    const before = head(s.folder)
    expect(await syncProject(s.project.id, now)).toBeNull()
    expect(head(s.folder)).toBe(before)
    expect((await startThread(s)).wd.kind).toBe('worktree')
  })

  it('a remote that never answers does not hold up a thread start', async () => {
    const s = setup()
    g(s.folder, 'config', 'core.sshCommand', 'sleep 12; false')
    g(s.folder, 'remote', 'set-url', 'origin', 'ssh://example.invalid/x.git')
    const t0 = Date.now()
    expect((await startThread(s)).wd.kind).toBe('worktree')
    expect(Date.now() - t0).toBeLessThan(6000)
  })

  it('without upstream, with a detached HEAD, without git: nothing', async () => {
    const s = setup()
    s.elsewhere()
    g(s.folder, 'checkout', '-q', '-b', 'local-only')
    expect(await syncProject(s.project.id, now)).toBeNull()
    g(s.folder, 'checkout', '-q', '--detach')
    expect(await syncProject(s.project.id, now)).toBeNull()
    expect(existsSync(join(s.folder, 'b.txt'))).toBe(false)
    expect(await syncFolder(tmp('plain-'), now)).toBeNull()
  })

  it('a thread works directly in the folder: waits until it is done', async () => {
    const s = setup()
    const c = s.elsewhere()
    const th = getRepo().createThread({ projectId: s.project.id, title: 'Direkt', harness: 'claude-code', status: 'running' })
    getRepo().updateThread(th.id, { worktreePath: s.folder })
    expect(await syncProject(s.project.id, now)).toMatchObject({ blocker: 'thread' })
    expect(head(s.folder)).not.toBe(c)
    getRepo().updateThread(th.id, { status: 'done' })
    expect(await syncProject(s.project.id, now)).toBeNull()
    expect(head(s.folder)).toBe(c)
  })

  it('device handoff: stays as it is while it runs, and if the project was locked during the fetch', async () => {
    const s = setup()
    const before = head(s.folder)
    const c = s.elsewhere()
    const release = await holdFolder(s.project.id)
    await syncProject(s.project.id, now)
    expect([head(s.folder), head(s.folder, 'origin/main')]).toEqual([before, before])
    await expect(syncProject(s.project.id, { ...now, byUser: true })).rejects.toThrow('Gerätewechsel')
    release()
    const running = syncProject(s.project.id, now)
    getRepo().updateProject(s.project.id, { lockedByDevice: 'Mac mini' })
    await running
    expect(head(s.folder)).toBe(before)
    getRepo().updateProject(s.project.id, { lockedByDevice: null })
    await syncProject(s.project.id, now)
    expect(head(s.folder)).toBe(c)
  })

  it('locked by another computer: hands off', async () => {
    const s = setup()
    s.elsewhere()
    getRepo().updateProject(s.project.id, { lockedByDevice: 'mini' } as never)
    const before = head(s.folder)
    expect(await syncProject(s.project.id, now)).toBeNull()
    expect(head(s.folder)).toBe(before)
  })
})

describe('new worktrees', () => {
  it('start from the newest state, the folder comes along', async () => {
    const s = setup()
    const c = s.elsewhere()
    const th = await startThread(s)
    expect(head(th.wt)).toBe(c)
    expect(head(s.folder)).toBe(c)
  })

  it('contain local commits that are not pushed yet', async () => {
    const s = setup()
    const own = commit(s.folder, 'own.txt', 'x\n')
    expect(head((await startThread(s)).wt)).toBe(own)
    s.elsewhere()
    await syncFolder(s.folder, now)
    expect(head((await startThread(s, 'Zwei')).wt)).toBe(own) // diverged: the user's commits come first
  })

  it('folder cannot follow: start from the remote state, whose commits do not count as the thread’s changes', async () => {
    const s = setup()
    const c = s.elsewhere()
    writeFileSync(join(s.folder, 'a.txt'), 'mine\n')
    const th = await startThread(s)
    expect(head(th.wt)).toBe(c)
    expect(() => g(th.wt, 'rev-parse', '@{upstream}')).toThrow()
    expect((await threadDiff(th.id)).files).toEqual([])
    commit(th.wt, 'c.txt', 'c\n')
    expect((await threadDiff(th.id)).files.map((f) => f.path)).toEqual(['c.txt'])
    // Also after the folder got commits of its own
    g(s.folder, 'commit', '-qam', 'mine')
    expect((await threadDiff(th.id)).files.map((f) => f.path)).toEqual(['c.txt'])
  })

  it('prepared in advance: refreshed on use, removed without a trace otherwise', async () => {
    const s = setup()
    const th = await startThread(s)
    const own = commit(s.folder, 'own.txt', 'x\n')
    await refreshPreparedWorkdir(s.folder, th.wd)
    expect(head(th.wt)).toBe(own)
    g(s.folder, 'push', '-q')
    s.elsewhere()
    writeFileSync(join(s.folder, 'a.txt'), 'mine\n')
    await syncFolder(s.folder, now)
    const next = await startThread(s, 'Zwei')
    await discardPreparedWorkdir({ projectPath: s.folder, dataDir: getCtx().dataDir, projectId: s.project.id, threadId: next.id, wd: next.wd })
    expect(g(s.folder, 'branch', '--list', next.branch)).toBe('')
  })
})

describe('released changes reach the project folder', () => {
  it('way 1: merged, then pushed from the thread: folder and remote are the same', async () => {
    for (const mode of ['squash', 'merge'] as const) {
      const s = setup()
      const th = await startThread(s)
      commit(th.wt, 'c.txt', 'c\n')
      expect((await mergeThread(th.id, mode)).ok).toBe(true)
      await takeOverApplied(th.id)
      g(th.wt, 'push', '-q', 'origin', 'HEAD:main')
      await followPush(th.id, { pushed: true })
      expect(head(s.folder)).toBe(head(s.remote, 'main'))
      expect(readFileSync(join(s.folder, 'c.txt'), 'utf8')).toBe('c\n')
      expect(g(s.folder, 'status', '--porcelain')).toBe('')
    }
  })

  it('way 1: merged while the remote is newer: builds on it, also with other uncommitted files', async () => {
    const s = setup()
    const th = await startThread(s)
    commit(th.wt, 'c.txt', 'c\n')
    const c = s.elsewhere()
    await syncFolder(s.folder, now)
    writeFileSync(join(s.folder, 'a.txt'), 'mine\n')
    const newer = s.elsewhere('d.txt')
    await syncFolder(s.folder, now)
    expect(head(s.folder)).toBe(c)
    expect((await mergePreview(th.id)).files.map((f) => f.path)).toEqual(['c.txt'])
    expect((await mergeThread(th.id, 'squash')).ok).toBe(true)
    expect(head(s.folder, 'HEAD^')).toBe(newer)
    expect(readFileSync(join(s.folder, 'a.txt'), 'utf8')).toBe('mine\n')
    g(s.folder, 'push', '-q') // plain push works
  })

  it('merging never overwrites an ignored file that newer pushed commits bring along', async () => {
    const s = setup()
    const th = await startThread(s)
    commit(th.wt, 'c.txt', 'c\n')
    writeFileSync(join(s.folder, '.git', 'info', 'exclude'), 'secret.txt\n')
    writeFileSync(join(s.folder, 'secret.txt'), 'mine\n')
    s.elsewhere('secret.txt', 'theirs\n')
    await syncFolder(s.folder, now) // refused as well, but the newer state is known now
    const before = head(s.folder)
    expect((await mergeThread(th.id, 'squash')).ok).toBe(false)
    expect(head(s.folder)).toBe(before)
    expect(readFileSync(join(s.folder, 'secret.txt'), 'utf8')).toBe('mine\n')
    expect(getRepo().getThread(th.id)!.status).toBe('review')
  })

  it('own commits in the folder, thread builds on newer pushed ones: a merge commit only if the user chose it', async () => {
    const s = setup()
    s.elsewhere()
    const th = await startThread(s)
    g(s.folder, 'reset', '-q', '--hard', 'HEAD^')
    const own = commit(s.folder, 'own.txt', 'x\n')
    commit(th.wt, 'c.txt', 'c\n')
    const res = await mergeThread(th.id, 'squash')
    expect(res).toMatchObject({ ok: false, message: expect.stringContaining('Merge') })
    expect(head(s.folder)).toBe(own)
    expect((await mergeThread(th.id, 'merge')).ok).toBe(true)
    expect(head(s.folder, 'HEAD^1')).toBe(own)
  })

  it('way 2: pushed straight to the checked-out branch: the folder follows at once', async () => {
    const s = setup()
    await syncFolder(s.folder)
    const th = await startThread(s, 'Aufgabe', 'running')
    const c = commit(th.wt, 'c.txt', 'c\n')
    g(th.wt, 'push', '-q', 'origin', 'HEAD:main')
    expect(await followPush(th.id, { pushed: true })).toBe('arrived')
    expect(head(s.folder)).toBe(c)
    expect(await settlePushed(th.id, { pushed: true })).toEqual({ state: 'arrived', target: 'main' })
    expect((await threadDiff(th.id)).outcome).toMatchObject({ kind: 'merged', detail: 'main' })
    expect(chat(s).at(-1)).toContain('jetzt im Projektordner')
    // Known already: not reported again
    expect(await settlePushed(th.id, { pushed: false })).toBeNull()
  })

  it('way 2 blocked: nothing changes, the user hears why once, the thread stays open until the folder has it', async () => {
    const s = setup()
    const th = await startThread(s)
    const c = commit(th.wt, 'a.txt', 'thread\n')
    writeFileSync(join(s.folder, 'a.txt'), 'mine\n')
    const before = head(s.folder)
    g(th.wt, 'push', '-q', 'origin', 'HEAD:main')
    expect(await followPush(th.id, { pushed: true })).toBe('blocked')
    expect(await settlePushed(th.id, { pushed: true })).toEqual({ state: 'blocked', target: 'main' })
    expect(head(s.folder)).toBe(before)
    expect(readFileSync(join(s.folder, 'a.txt'), 'utf8')).toBe('mine\n')
    expect(chat(s).filter((x) => x.includes('noch nicht im Projektordner'))).toHaveLength(1)
    expect(getRepo().listMessages(s.project.id, th.id).filter((m) => m.content.startsWith('Gepusht, aber'))).toHaveLength(1)
    const d = await threadDiff(th.id)
    expect(d.outcome).toBeNull()
    expect(d.files.map((f) => f.path)).toEqual(['a.txt'])
    expect(await unappliedFiles(th.id)).toBe(1)
    expect((await mergeThread(th.id, 'squash')).ok).toBe(false)
    // The user cleans up: the folder follows, the thread is done, no second commit
    g(s.folder, 'checkout', '-q', '--', 'a.txt')
    await syncProject(s.project.id, now)
    expect(head(s.folder)).toBe(c)
    expect(getRepo().getThread(th.id)!.status).toBe('done')
    expect((await threadDiff(th.id)).outcome?.kind).toBe('merged')
  })

  it('way 2 blocked by other files: "Merge" moves the folder forward without a second commit', async () => {
    const s = setup()
    const th = await startThread(s)
    const c = commit(th.wt, 'c.txt', 'c\n')
    writeFileSync(join(s.folder, 'a.txt'), 'mine\n')
    g(th.wt, 'push', '-q', 'origin', 'HEAD:main')
    expect(await followPush(th.id, { pushed: true })).toBe('blocked')
    expect(await mergeThread(th.id, 'squash')).toMatchObject({ ok: true, commit: c })
    expect(head(s.folder)).toBe(c)
    expect(readFileSync(join(s.folder, 'a.txt'), 'utf8')).toBe('mine\n')
  })

  it.each(['--rebase', '--no-rebase'])('way 2 blocked, more work on top (pull %s): review shows the pushed and the new changes, but nothing of others', async (how) => {
    const s = setup()
    const th = await startThread(s)
    writeFileSync(join(s.folder, 'a.txt'), 'mine\n')
    s.elsewhere('foreign.txt')
    commit(th.wt, 'c.txt', 'c\n')
    g(th.wt, 'pull', '-q', how, '--no-edit', 'origin', 'main')
    g(th.wt, 'push', '-q', 'origin', 'HEAD:main')
    expect(await settlePushed(th.id, { pushed: true })).toMatchObject({ state: 'blocked' })
    expect((await threadDiff(th.id)).files.map((f) => f.path)).toEqual(['c.txt'])
    commit(th.wt, 'e.txt', 'e\n')
    expect((await threadDiff(th.id)).files.map((f) => f.path)).toEqual(['c.txt', 'e.txt'])
  })

  it('way 2 blocked, then combined by the user in the terminal: the thread is done without a further step', async () => {
    const s = setup()
    const th = await startThread(s)
    commit(th.wt, 'c.txt', 'c\n')
    commit(s.folder, 'own.txt', 'x\n')
    g(th.wt, 'push', '-q', 'origin', 'HEAD:main')
    expect(await settlePushed(th.id, { pushed: true })).toMatchObject({ state: 'blocked' })
    expect(getRepo().getThread(th.id)!.status).toBe('review')
    g(s.folder, 'pull', '-q', '--no-rebase', '--no-edit')
    await syncProject(s.project.id, now)
    expect(getRepo().getThread(th.id)!.status).toBe('done')
    // Later it only pulls what others did: no second report
    const count = chat(s).length
    g(s.folder, 'push', '-q')
    s.elsewhere('later.txt')
    g(th.wt, 'pull', '-q', '--ff-only', 'origin', 'main')
    expect(await settlePushed(th.id, { pushed: false })).toBeNull()
    expect(chat(s).length).toBe(count)
  })

  it('way 2 blocked, folder has own commits: reason, nothing changed', async () => {
    const s = setup()
    const th = await startThread(s)
    commit(th.wt, 'c.txt', 'c\n')
    const own = commit(s.folder, 'own.txt', 'x\n')
    g(th.wt, 'push', '-q', 'origin', 'HEAD:main')
    expect(await followPush(th.id, { pushed: true })).toBe('blocked')
    expect(head(s.folder)).toBe(own)
    expect(chat(s).at(-1)).toContain('eigene Commits')
  })

  it('way 3: own branch pushed for a pull request: nothing before the merge, everything after it', async () => {
    for (const how of ['merge', 'squash']) {
      const s = setup()
      const th = await startThread(s)
      commit(th.wt, 'c.txt', 'c\n')
      const before = head(s.folder)
      g(th.wt, 'push', '-q', 'origin', `HEAD:${th.branch}`)
      expect(await settlePushed(th.id, { pushed: true })).toBeNull()
      expect(head(s.folder)).toBe(before)
      expect(getRepo().getThread(th.id)!.status).toBe('review')
      // Merged on GitHub
      g(s.other, 'fetch', '-q')
      g(s.other, 'merge', '-q', ...(how === 'squash' ? ['--squash'] : ['--no-ff', '-m', 'PR']), `origin/${th.branch}`)
      if (how === 'squash') g(s.other, 'commit', '-qm', 'PR')
      g(s.other, 'push', '-q')
      await syncProject(s.project.id, now)
      expect(head(s.folder)).toBe(head(s.remote, 'main'))
      expect(getRepo().getThread(th.id)!.status).toBe('done')
    }
  })

  it('way 3: a pull request seen as merged on screen updates the matching project without waiting', async () => {
    const s = setup()
    g(s.folder, 'config', 'remote.origin.url', 'https://github.com/demo/way-three.git')
    g(s.folder, 'config', `url.${s.remote}.insteadOf`, 'https://github.com/demo/way-three.git')
    await syncFolder(s.folder, now)
    const before = head(s.folder)
    const c = s.elsewhere()
    await notePullRequestStates({ 'demo/way-three#1': { state: 'open' } })
    await notePullRequestStates({ 'demo/other#1': { state: 'open' } })
    await notePullRequestStates({ 'demo/other#1': { state: 'merged' } })
    expect(head(s.folder)).toBe(before)
    await notePullRequestStates({ 'demo/way-three#1': { state: 'merged' } })
    expect(head(s.folder)).toBe(c)
  })

  it('a thread that only pulled is not reported as merged', async () => {
    const s = setup()
    const th = await startThread(s)
    s.elsewhere()
    g(th.wt, 'fetch', '-q')
    g(th.wt, 'merge', '-q', '--ff-only', 'origin/main')
    expect(await settlePushed(th.id, { pushed: false })).toBeNull()
    // Same after its work was applied and it only rebased onto what others pushed
    commit(th.wt, 'c.txt', 'c\n')
    expect((await mergeThread(th.id, 'merge')).ok).toBe(true)
    g(s.folder, 'push', '-q')
    s.elsewhere('later.txt')
    writeFileSync(join(s.folder, 'later.txt'), 'mine\n')
    g(th.wt, 'fetch', '-q')
    g(th.wt, 'rebase', '-q', 'origin/main')
    expect(await settlePushed(th.id, { pushed: false })).toBeNull()
  })
})
