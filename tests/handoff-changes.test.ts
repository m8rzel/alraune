// What a device handoff would replace at the target: notice only for real changes there, backup, second check before writing.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HandoffChangesError } from '../src/main/handoff/changes'
import { exportBundle } from '../src/main/handoff/bundle'
import { startPeerServer, type PeerServer, type PeerServerOptions } from '../src/main/handoff/peer-server'
import { performHandoff, type HandoffDeps, type HandoffOptions } from '../src/main/handoff/runner'
import { commitTransfer, PeerHttpError, peerUrl, requestReturn, sendBundle } from '../src/main/handoff/transfer'
import { INBOX_PROJECT_ID } from '../src/shared/types'
import { git, makeDevice, setupSource, tempRoot, threadStub, type Device } from './handoff-fixture'

const servers: PeerServer[] = []
afterEach(async () => {
  while (servers.length) await servers.pop()!.close()
})

async function serve(dev: Device, more: Partial<PeerServerOptions> = {}) {
  const s = await startPeerServer({ host: '127.0.0.1', port: 0, repo: dev.repo, dataDir: dev.dataDir, home: dev.home, deviceName: dev.name, verifier: async () => ({ loginName: 't', nodeId: 'n', nodeName: 'n' }), ...more })
  servers.push(s)
  return peerUrl('127.0.0.1', s.port)
}

const commit = (cwd: string, file: string, text: string) => {
  writeFileSync(join(cwd, file), text)
  git(cwd, 'add', file)
  git(cwd, 'commit', '-q', '-m', file)
}

/** Project handed from A to B and back, so it runs on A and both know the common state. */
async function setup() {
  const root = tempRoot()
  const A = makeDevice(root, 'MacBook')
  const B = makeDevice(root, 'Mac-mini')
  const src = setupSource(A)
  const urls = new Map([[A, await serve(A)], [B, await serve(B)]])
  const threads = threadStub()
  threads.setRunning([src.threadId])
  const move = (from: Device, to: Device, opts: HandoffOptions = {}, more: Partial<HandoffDeps> = {}) =>
    performHandoff({ repo: from.repo, dataDir: from.dataDir, home: from.home, deviceName: from.name, threads: threads.control, ...more }, src.projectId, { baseUrl: urls.get(to)!, name: to.name }, opts)
  await move(A, B)
  await move(B, A)
  threads.calls.stopped.length = 0
  const pathB = B.repo.getProject(src.projectId)!.path
  const state = (d: Device) => join(d.dataDir, 'handoff', 'state', `${src.projectId}.json`)
  return { A, B, src, move, threads, pathA: src.projectPath, pathB, state, urls }
}

const changesOf = async (p: Promise<unknown>) => {
  const err = await p.then(() => null, (e: unknown) => e)
  if (!(err instanceof HandoffChangesError)) throw err ?? new Error('went through without a question')
  return err.changes
}

describe('Changes at the target of a device handoff', () => {
  it('work on the source alone never triggers a notice, in both directions', async () => {
    const { A, B, src, move, pathA, pathB } = await setup()
    commit(pathA, 'neu.ts', 'a\n')
    git(pathA, 'branch', 'feature')
    writeFileSync(join(pathA, 'notes.txt'), 'auf A geändert\n')
    rmSync(join(pathA, 'run.sh'))
    commit(src.worktreePath, 'wt.ts', 'w\n')
    git(pathA, 'gc', '-q')
    // Git and build folders at the target change on their own
    git(pathB, 'status')
    git(pathB, 'gc', '-q')
    const out = await move(A, B)
    expect(out.commit.backupPath).toBeNull()
    commit(pathB, 'auf-b.ts', 'b\n')
    git(pathB, 'branch', '-D', 'feature')
    await move(B, A)
    expect(existsSync(join(pathA, 'auf-b.ts'))).toBe(true)
  })

  it('file only there, changed, deleted: asks before pausing; replacing keeps a copy', async () => {
    const { A, B, src, move, threads, pathB } = await setup()
    writeFileSync(join(pathB, 'nur-dort.txt'), 'wichtig\n')
    writeFileSync(join(pathB, 'notes.txt'), 'dort bearbeitet\n')
    rmSync(join(pathB, 'run.sh'))
    const c = await changesOf(move(A, B))
    expect(c).toMatchObject({ device: 'Mac-mini', total: 3, noBackup: false })
    expect(c.top).toEqual([{ name: 'notes.txt', kind: 'changed' }, { name: 'nur-dort.txt', kind: 'new' }, { name: 'run.sh', kind: 'deleted' }])
    // canceled: nothing paused, locked or replaced
    expect(threads.calls.stopped).toEqual([])
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBeNull()
    expect(readFileSync(join(pathB, 'nur-dort.txt'), 'utf8')).toBe('wichtig\n')

    const out = await move(A, B, { replace: c.states })
    const backup = out.commit.backupPath!
    expect(existsSync(join(pathB, 'nur-dort.txt'))).toBe(false)
    expect(readFileSync(join(backup, 'project', 'nur-dort.txt'), 'utf8')).toBe('wichtig\n')
    expect(readFileSync(join(backup, 'project', 'notes.txt'), 'utf8')).toBe('dort bearbeitet\n')
    expect(readdirSync(backup)).toEqual(['project'])

    // Only the last backup per project stays
    await move(B, A)
    writeFileSync(join(pathB, 'zweite.txt'), '2\n')
    const again = await changesOf(move(A, B))
    expect((await move(A, B, { replace: again.states })).commit.backupPath).toBe(backup)
    expect(readdirSync(join(backup, 'project'))).toEqual(['zweite.txt'])
  })

  it('own commit, detached commit, stash and branch there: kept as a repo in the backup', async () => {
    const { A, B, move, pathB } = await setup()
    commit(pathB, 'eigen.ts', 'eigen\n')
    const own = git(pathB, 'rev-parse', 'HEAD').trim()
    git(pathB, 'checkout', '-q', '--detach')
    commit(pathB, 'lose.ts', 'lose\n')
    const loose = git(pathB, 'rev-parse', 'HEAD').trim()
    git(pathB, 'stash')
    git(pathB, 'branch', 'idee', 'main~1')
    const c = await changesOf(move(A, B))
    expect(c.top.filter((x) => x.kind === 'commits').map((x) => x.name).sort()).toEqual(['HEAD', 'idee', 'main', 'stash'])
    const { commit: res } = await move(A, B, { replace: c.states })
    const repo = join(res.backupPath!, 'project')
    for (const sha of [own, loose]) expect(git(repo, 'cat-file', '-t', sha).trim()).toBe('commit')
    expect(git(repo, 'stash', 'list')).not.toBe('')
    expect(() => git(pathB, 'cat-file', '-e', own)).toThrow()
  })

  it('worktree of a thread: named with the title', async () => {
    const { A, B, src, move } = await setup()
    writeFileSync(join(B.repo.getThread(src.threadId)!.worktreePath!, 'dort.ts'), 'x\n')
    expect((await changesOf(move(A, B))).top).toEqual([{ name: 'Bug fixen: dort.ts', kind: 'new' }])
  })

  it('taking back: the answer names the changes here, a confirmation starts it', async () => {
    const { A, B, src, move, pathA } = await setup()
    await move(A, B)
    writeFileSync(join(pathA, 'hier.txt'), 'hier\n')
    let done: Promise<unknown> = Promise.resolve()
    const url = await serve(B, { onReturnRequested: (_id, _who, _ids, o) => (done = move(B, A, o).then(() => undefined)) as Promise<void> })
    const err = (await requestReturn(url, src.projectId).catch((e: unknown) => e)) as PeerHttpError
    expect(err.status).toBe(409)
    const changes = err.body.changes as { states: string[]; top: unknown }
    expect(changes.top).toEqual([{ name: 'hier.txt', kind: 'new' }])
    expect(B.repo.getProject(src.projectId)!.lockedByDevice).toBeNull()
    expect(existsSync(join(pathA, 'hier.txt'))).toBe(true)
    expect(await requestReturn(url, src.projectId, { replace: changes.states })).toEqual({ accepted: true })
    await done
    expect(existsSync(join(pathA, 'hier.txt'))).toBe(false)
    expect(readFileSync(join(A.dataDir, 'handoff', 'replaced', src.projectId, 'project', 'hier.txt'), 'utf8')).toBe('hier\n')
  })

  it('checks again right before writing: a change during the transfer stops it', async () => {
    const { A, B, src, move, threads, pathA, pathB } = await setup()
    writeFileSync(join(pathA, 'mehr.txt'), 'mehr\n')
    await expect(move(A, B, {}, { onSent: () => writeFileSync(join(pathB, 'gerade-eben.txt'), 'x\n') })).rejects.toThrow(/inzwischen etwas geändert/)
    expect(existsSync(join(pathB, 'gerade-eben.txt'))).toBe(true)
    expect(existsSync(join(pathB, 'mehr.txt'))).toBe(false)
    expect(threads.calls.resumed).toContain(src.threadId)
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBeNull()
  })

  it('without a remembered state (older handoffs): only what is younger than the lock', async () => {
    const { A, B, move, pathA, pathB, state } = await setup()
    rmSync(state(B))
    commit(pathA, 'neu.ts', 'a\n')
    writeFileSync(join(pathA, 'notes.txt'), 'auf A\n')
    await move(A, B)
    await move(B, A)
    rmSync(state(B))
    await new Promise((r) => setTimeout(r, 1100)) // commit times have full seconds
    writeFileSync(join(pathB, 'nur-dort.txt'), 'x\n')
    commit(pathB, 'eigen.ts', 'eigen\n')
    expect((await changesOf(move(A, B))).top).toEqual([{ name: 'main', kind: 'commits' }, { name: 'eigen.ts', kind: 'new' }, { name: 'nur-dort.txt', kind: 'new' }])
  })

  it('without a remembered state: a branch there with an old commit the source does not know', async () => {
    const { A, B, move, pathB, state } = await setup()
    process.env.GIT_COMMITTER_DATE = '2020-01-01T00:00:00Z'
    try {
      git(pathB, 'branch', 'geholt', git(pathB, 'commit-tree', 'HEAD^{tree}', '-m', 'alt').trim())
    } finally {
      delete process.env.GIT_COMMITTER_DATE
    }
    rmSync(state(B))
    expect((await changesOf(move(A, B))).top).toEqual([{ name: 'geholt', kind: 'commits' }])
  })

  it('a repo Git cannot read there counts as a change, sockets do not stop the backup', async () => {
    const { A, B, move, pathA, pathB } = await setup()
    writeFileSync(join(pathB, '.git', 'refs', 'heads', 'kaputt'), `${'1'.repeat(40)}\n`)
    execFileSync('mkfifo', [join(pathB, '.git', 'pipe')])
    const c = await changesOf(move(A, B))
    expect(c.top).toEqual([{ name: 'HEAD', kind: 'commits' }])
    const { commit: res } = await move(A, B, { replace: c.states })
    expect(existsSync(join(res.backupPath!, 'project', '.git', 'refs', 'heads', 'kaputt'))).toBe(true)
    // Broken on both sides now: quiet as long as nothing happens there, but an own commit still counts
    await move(B, A)
    writeFileSync(join(pathA, '.git', 'refs', 'heads', 'kaputt'), `${'1'.repeat(40)}\n`)
    await move(A, B)
    await move(B, A)
    commit(pathB, 'eigen.ts', 'x\n')
    expect((await changesOf(move(A, B))).top[0]).toEqual({ name: 'HEAD', kind: 'commits' })
  })

  it('a repo inside the project whose HEAD is broken there is not mistaken for the outer one', async () => {
    const { A, B, move, pathA, pathB } = await setup()
    mkdirSync(join(pathA, 'lib'))
    git(join(pathA, 'lib'), 'init', '-q', '-b', 'main')
    commit(join(pathA, 'lib'), 'l.ts', 'l\n')
    await move(A, B)
    await move(B, A)
    commit(join(pathB, 'lib'), 'l.ts', 'dort\n')
    writeFileSync(join(pathB, 'lib', '.git', 'HEAD'), '')
    expect((await changesOf(move(A, B))).top[0]).toEqual({ name: 'lib: HEAD', kind: 'commits' })
  })

  it('a state that cannot be saved does not break the handoff', async () => {
    const { A, B, src, move } = await setup()
    for (const d of [A, B]) {
      rmSync(join(d.dataDir, 'handoff', 'state'), { recursive: true })
      writeFileSync(join(d.dataDir, 'handoff', 'state'), '')
    }
    await move(A, B)
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBe('Mac-mini')
  })

  it('too little space for the backup: says so beforehand', async () => {
    const { A, B, move, pathB } = await setup()
    writeFileSync(join(pathB, 'nur-dort.txt'), 'x\n')
    process.env.LEITSTAND_HANDOFF_FREE_BYTES = String(256 * 1024 * 1024)
    try {
      expect(await changesOf(move(A, B))).toMatchObject({ noBackup: true, neededBytes: 2 })
    } finally {
      delete process.env.LEITSTAND_HANDOFF_FREE_BYTES
    }
  })

  it('a failed import keeps its backup inside the one of the next attempt', async () => {
    const { A, B, src, move, pathB } = await setup()
    writeFileSync(join(pathB, 'nur-dort.txt'), 'wichtig\n')
    const c = await changesOf(move(A, B))
    const tx = B.repo.db.transaction.bind(B.repo.db)
    B.repo.db.transaction = (() => {
      throw new Error('kaputt')
    }) as never
    await expect(move(A, B, { replace: c.states })).rejects.toThrow('kaputt')
    B.repo.db.transaction = tx as never
    writeFileSync(join(pathB, 'noch-eine.txt'), 'x\n')
    const again = await changesOf(move(A, B))
    const { commit: res } = await move(A, B, { replace: again.states })
    expect(readFileSync(join(res.backupPath!, 'earlier-attempt', 'project', 'nur-dort.txt'), 'utf8')).toBe('wichtig\n')
    expect(existsSync(join(res.backupPath!, 'project', 'noch-eine.txt'))).toBe(true)
    expect(B.repo.getProject(src.projectId)!.lockedByDevice).toBeNull()
  })

  it('older source that does not ask: refused only if something would be lost', async () => {
    const { A, B, src, pathB, urls } = await setup()
    const old = async (transferId: string) => {
      const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: A.name })
      await sendBundle({ baseUrl: urls.get(B)!, bundle, transferId })
      return commitTransfer(urls.get(B)!, src.projectId, transferId)
    }
    writeFileSync(join(pathB, 'nur-dort.txt'), 'x\n')
    await expect(old('t1')).rejects.toThrow(/MacBook hat eine ältere Version/)
    expect(existsSync(join(pathB, 'nur-dort.txt'))).toBe(true)
    rmSync(join(pathB, 'nur-dort.txt'))
    expect((await old('t2')).ok).toBe(true)
  })

  it('older target: says that it cannot check, goes ahead only when confirmed', async () => {
    const { A, B, src, threads, urls } = await setup()
    const real = globalThis.fetch
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      const res = await real(url, init)
      if (!String(url).endsWith('/leitstand/hello')) return res
      const { checksChanges: _, ...hello } = (await res.json()) as Record<string, unknown>
      return new Response(JSON.stringify(hello))
    }) as never
    const go = (opts: HandoffOptions = {}) =>
      performHandoff({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threads.control }, src.projectId, { baseUrl: urls.get(B)!, name: 'Mac mini' }, opts)
    try {
      const c = await changesOf(go())
      expect(c).toMatchObject({ unchecked: true, device: 'Mac mini' })
      expect(threads.calls.stopped).toEqual([])
      await go({ replace: c.states })
    } finally {
      globalThis.fetch = real
    }
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBe('Mac mini')
  })

  it('chat without a project: its folder is checked too', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    mkdirSync(join(A.dataDir, 'scratch'), { recursive: true })
    A.repo.createProject({ id: INBOX_PROJECT_ID, name: 'Ohne Projekt', path: join(A.dataDir, 'scratch') })
    const th = A.repo.createThread({ projectId: INBOX_PROJECT_ID, title: 'Rezept', harness: 'claude-code', status: 'stopped' })
    const dir = (d: Device) => join(d.dataDir, 'scratch', th.id)
    mkdirSync(dir(A))
    writeFileSync(join(dir(A), 'a.txt'), 'a\n')
    A.repo.updateThread(th.id, { worktreePath: dir(A) })
    const urls = new Map([[A, await serve(A)], [B, await serve(B)]])
    const move = (from: Device, to: Device, opts: HandoffOptions = {}) =>
      performHandoff({ repo: from.repo, dataDir: from.dataDir, home: from.home, deviceName: from.name, threads: threadStub().control }, INBOX_PROJECT_ID, { baseUrl: urls.get(to)!, name: to.name }, { ...opts, threadIds: [th.id] })
    await move(A, B)
    writeFileSync(join(dir(B), 'a.txt'), 'b\n')
    await move(B, A)
    writeFileSync(join(dir(B), 'dort.txt'), 'x\n')
    const c = await changesOf(move(A, B))
    expect(c.top).toEqual([{ name: 'Rezept: dort.txt', kind: 'new' }])
    const { commit: res } = await move(A, B, { replace: c.states })
    expect(existsSync(join(res.backupPath!, `wt-${th.id}`, 'dort.txt'))).toBe(true)
  })
})
