import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { branchNameFor, prepareWorkdir, restoreWorkdir } from '../src/main/threads/worktree'

function gitRepo(withCommit: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-wt-repo-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  if (withCommit) {
    mkdirSync(join(dir, 'app'))
    writeFileSync(join(dir, 'app', 'README.md'), '# Test\n')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir })
  }
  return dir
}
const dataDir = () => mkdtempSync(join(tmpdir(), 'leitstand-wt-data-'))

describe('worktree per thread', () => {
  it('creates a worktree with branch leitstand/<slug>-<short>', async () => {
    const repo = gitRepo(true)
    const data = dataDir()
    const wd = await prepareWorkdir({ projectPath: repo, dataDir: data, projectId: 'prj_a', threadId: 'thr_abcdef123456', title: 'Login-Bug fixen' })
    expect(wd.kind).toBe('worktree')
    expect(wd.branch).toBe('leitstand/login-bug-fixen-123456')
    expect(wd.path).toBe(join(data, 'worktrees', 'prj_a', 'thr_abcdef123456'))
    expect(existsSync(join(wd.path, 'app', 'README.md'))).toBe(true)
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: wd.path }).toString().trim()
    expect(branch).toBe(wd.branch)
    // Second call uses the existing worktree
    const again = await prepareWorkdir({ projectPath: repo, dataDir: data, projectId: 'prj_a', threadId: 'thr_abcdef123456', title: 'Login-Bug fixen' })
    expect(again).toMatchObject({ kind: 'worktree', path: wd.path, branch: wd.branch })
    // Storage .leitstand/ is never committed along (once in info/exclude, not duplicated on the second call either)
    mkdirSync(join(wd.path, '.leitstand', 'artifacts'), { recursive: true })
    writeFileSync(join(wd.path, '.leitstand', 'artifacts', 'a.html'), 'x')
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: wd.path }).toString()).not.toContain('.leitstand')
    const exclude = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: wd.path }).toString().trim()
    expect(readFileSync(join(exclude, 'info', 'exclude'), 'utf8').match(/^\.leitstand\/$/gm)).toHaveLength(1)
  })

  it('project folder as a subfolder of the repo → same subfolder in the worktree', async () => {
    const repo = gitRepo(true)
    const data = dataDir()
    const wd = await prepareWorkdir({ projectPath: join(repo, 'app'), dataDir: data, projectId: 'p', threadId: 'thr_000000000001', title: 'X' })
    expect(wd.path).toBe(join(data, 'worktrees', 'p', 'thr_000000000001', 'app'))
    expect(existsSync(join(wd.path, 'README.md'))).toBe(true)
  })

  it('without commit or without git: project folder directly', async () => {
    const empty = gitRepo(false)
    const a = await prepareWorkdir({ projectPath: empty, dataDir: dataDir(), projectId: 'p', threadId: 'thr_1', title: 'X' })
    expect(a).toMatchObject({ kind: 'project', path: empty, branch: null })
    expect(a.note).toContain('keinen Commit')
    const plain = mkdtempSync(join(tmpdir(), 'leitstand-plain-'))
    const b = await prepareWorkdir({ projectPath: plain, dataDir: dataDir(), projectId: 'p', threadId: 'thr_2', title: 'X' })
    expect(b).toMatchObject({ kind: 'project', path: plain })
    expect(b.note).toContain('kein Git-Repo')
  })

  it('branch names', () => {
    expect(branchNameFor('Straße & Größe!', 'thr_k3j9a8b7c6d5')).toBe('leitstand/strasse-grosse-b7c6d5')
  })
})

describe('work folder is gone', () => {
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd }).toString().trim()
  async function thread() {
    const repo = gitRepo(true)
    const base = { projectPath: repo, dataDir: dataDir(), projectId: 'p', threadId: 'thr_abcdef123456', title: 'Alter Titel', location: 'local' }
    const wd = await prepareWorkdir(base)
    writeFileSync(join(wd.path, 'neu.txt'), 'committet')
    sh(wd.path, 'add', '.')
    sh(wd.path, 'commit', '-qm', 'Arbeit')
    // Renamed in the meantime: the branch keeps its old name
    return { repo, wd, opts: { ...base, title: 'Neuer Titel', worktreePath: wd.path, branch: wd.branch } }
  }

  it('folder still there: nothing happens', async () => {
    expect(await restoreWorkdir((await thread()).opts)).toBeNull()
  })

  it.each(['git worktree remove', 'folder deleted by hand'])('%s: same path, same branch, committed work is back', async (how) => {
    const { repo, wd, opts } = await thread()
    if (how.startsWith('git')) sh(repo, 'worktree', 'remove', wd.path)
    else rmSync(wd.path, { recursive: true })
    const r = await restoreWorkdir(opts)
    expect(r).toMatchObject({ kind: 'worktree', path: wd.path, branch: wd.branch })
    expect(r!.note).toContain(wd.branch!)
    expect(readFileSync(join(wd.path, 'neu.txt'), 'utf8')).toBe('committet')
  })

  it('branch gone too: new folder, and the note says so', async () => {
    const { repo, wd, opts } = await thread()
    sh(repo, 'worktree', 'remove', wd.path)
    sh(repo, 'branch', '-D', wd.branch!)
    const r = await restoreWorkdir(opts)
    expect(r!.note).toContain('Arbeitsordner und Branch')
    expect(existsSync(join(wd.path, 'neu.txt'))).toBe(false)
  })

  it('not restorable: error instead of silently working in the project folder', async () => {
    const { repo, wd, opts } = await thread()
    rmSync(wd.path, { recursive: true })
    sh(repo, 'worktree', 'prune')
    sh(repo, 'worktree', 'add', '-q', join(dataDir(), 'woanders'), wd.branch!)
    await expect(restoreWorkdir(opts)).rejects.toThrow('ließ sich nicht wiederherstellen')
    rmSync(repo, { recursive: true })
    await expect(restoreWorkdir(opts)).rejects.toThrow('fehlt')
  })
})

describe('chats without project', () => {
  it('every chat gets its own scratch folder, even if the inbox project points to a git repo', async () => {
    const data = dataDir()
    const repo = gitRepo(true)
    const a = await prepareWorkdir({ projectPath: repo, dataDir: data, projectId: 'prj_inbox', threadId: 'thr_chat_a', title: 'Hallo', location: 'local' })
    const b = await prepareWorkdir({ projectPath: repo, dataDir: data, projectId: 'prj_inbox', threadId: 'thr_chat_b', title: 'Hallo', location: 'local' })
    expect(a).toMatchObject({ kind: 'project', branch: null, path: join(data, 'scratch', 'thr_chat_a') })
    expect(b.path).toBe(join(data, 'scratch', 'thr_chat_b'))
    expect(existsSync(a.path) && existsSync(b.path)).toBe(true)
    expect(a.note).toContain('Chat ohne Projekt')
    // no worktree created in the repo
    expect(existsSync(join(data, 'worktrees'))).toBe(false)
  })
  it('thread ID with path characters cannot leave the scratch folder', async () => {
    const data = dataDir()
    const wd = await prepareWorkdir({ projectPath: data, dataDir: data, projectId: 'prj_inbox', threadId: '../../etc', title: 'x', location: 'local' })
    expect(wd.path).toBe(join(data, 'scratch', 'etc'))
  })
})
