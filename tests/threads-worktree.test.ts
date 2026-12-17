import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { branchNameFor, prepareWorkdir } from '../src/main/threads/worktree'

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

describe('Worktree je Thread', () => {
  it('legt Worktree mit Branch leitstand/<slug>-<kurz> an', async () => {
    const repo = gitRepo(true)
    const data = dataDir()
    const wd = await prepareWorkdir({ projectPath: repo, dataDir: data, projectId: 'prj_a', threadId: 'thr_abcdef123456', title: 'Login-Bug fixen' })
    expect(wd.kind).toBe('worktree')
    expect(wd.branch).toBe('leitstand/login-bug-fixen-123456')
    expect(wd.path).toBe(join(data, 'worktrees', 'prj_a', 'thr_abcdef123456'))
    expect(existsSync(join(wd.path, 'app', 'README.md'))).toBe(true)
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: wd.path }).toString().trim()
    expect(branch).toBe(wd.branch)
    // Zweiter Aufruf nutzt den vorhandenen Worktree
    const again = await prepareWorkdir({ projectPath: repo, dataDir: data, projectId: 'prj_a', threadId: 'thr_abcdef123456', title: 'Login-Bug fixen' })
    expect(again).toMatchObject({ kind: 'worktree', path: wd.path, branch: wd.branch })
    // Ablage .leitstand/ wird nie mit committet (einmal in info/exclude, auch beim zweiten Aufruf nicht doppelt)
    mkdirSync(join(wd.path, '.leitstand', 'artifacts'), { recursive: true })
    writeFileSync(join(wd.path, '.leitstand', 'artifacts', 'a.html'), 'x')
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: wd.path }).toString()).not.toContain('.leitstand')
    const exclude = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: wd.path }).toString().trim()
    expect(readFileSync(join(exclude, 'info', 'exclude'), 'utf8').match(/^\.leitstand\/$/gm)).toHaveLength(1)
  })

  it('Projektordner als Unterordner des Repos → gleicher Unterordner im Worktree', async () => {
    const repo = gitRepo(true)
    const data = dataDir()
    const wd = await prepareWorkdir({ projectPath: join(repo, 'app'), dataDir: data, projectId: 'p', threadId: 'thr_000000000001', title: 'X' })
    expect(wd.path).toBe(join(data, 'worktrees', 'p', 'thr_000000000001', 'app'))
    expect(existsSync(join(wd.path, 'README.md'))).toBe(true)
  })

  it('ohne Commit oder ohne Git: Projektordner direkt', async () => {
    const empty = gitRepo(false)
    const a = await prepareWorkdir({ projectPath: empty, dataDir: dataDir(), projectId: 'p', threadId: 'thr_1', title: 'X' })
    expect(a).toMatchObject({ kind: 'project', path: empty, branch: null })
    expect(a.note).toContain('keinen Commit')
    const plain = mkdtempSync(join(tmpdir(), 'leitstand-plain-'))
    const b = await prepareWorkdir({ projectPath: plain, dataDir: dataDir(), projectId: 'p', threadId: 'thr_2', title: 'X' })
    expect(b).toMatchObject({ kind: 'project', path: plain })
    expect(b.note).toContain('kein Git-Repo')
  })

  it('Branch-Namen', () => {
    expect(branchNameFor('Straße & Größe!', 'thr_k3j9a8b7c6d5')).toBe('leitstand/strasse-grosse-b7c6d5')
  })
})
