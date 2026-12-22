// Block 4: Diff-Parsing, Änderungen je Thread, Übernehmen (sauber/Konflikt/dreckiger Projektordner), Verwerfen,
// gh-Erkennung (mit Attrappe) und Kostenaggregation. Test-Repos nur in einem eigenen Ordner
// (LEITSTAND_TEST_SCRATCH, sonst das System-Temp-Verzeichnis).
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppEventRecord } from '@shared/types'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { aggregateCosts, projectCosts, threadCosts } from '../src/main/review/costs'
import { parseNameStatusZ, parseNumstatZ, parseUnifiedDiff, threadDiff, threadFileDiff } from '../src/main/review/diff'
import { createPr, isGithubUrl, prStatus, resetGhCacheForTests } from '../src/main/review/gh'
import { parsePorcelainZ } from '../src/main/review/git'
import { discardThread, mergePreview, mergeThread, parseMergeTree } from '../src/main/review/merge'
import { prepareWorkdir } from '../src/main/threads/worktree'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { beginTurnOrigin, endTurnOrigin, queueTurnOrigin } from '../src/main/coordinator/turn-origin'

const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH || tmpdir()
mkdirSync(SCRATCH, { recursive: true })
const tmp = (p: string) => mkdtempSync(join(SCRATCH, p))

const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

function gitRepo(): string {
  const dir = tmp('rv-repo-')
  g(dir, 'init', '-q', '-b', 'main')
  g(dir, 'config', 'user.name', 'Test')
  g(dir, 'config', 'user.email', 'test@example.invalid')
  g(dir, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'README.md'), '# Test\n\nZeile 2\n')
  writeFileSync(join(dir, 'app.txt'), 'eins\nzwei\ndrei\n')
  writeFileSync(join(dir, 'alt.txt'), 'wird gelöscht\n')
  g(dir, 'add', '.')
  g(dir, 'commit', '-qm', 'init')
  return dir
}

async function threadWithWorktree(title = 'Login-Bug fixen') {
  const repoDir = gitRepo()
  const repo = getRepo()
  const project = repo.createProject({ name: 'Test', path: repoDir })
  const thread = repo.createThread({ projectId: project.id, title, harness: 'claude-code', status: 'review' })
  const wd = await prepareWorkdir({ projectPath: repoDir, dataDir: getCtx().dataDir, projectId: project.id, threadId: thread.id, title, location: 'local' })
  expect(wd.kind).toBe('worktree')
  repo.updateThread(thread.id, { worktreePath: wd.path, branch: wd.branch })
  g(wd.path, 'config', 'user.name', 'Test')
  g(wd.path, 'config', 'user.email', 'test@example.invalid')
  return { repoDir, project, thread: repo.getThread(thread.id)!, wt: wd.path, branch: wd.branch! }
}

beforeEach(() => {
  initContext({ dataDir: tmp('rv-data-'), deviceName: 'test' })
})

describe('Parser', () => {
  it('numstat -z mit Umbenennung und Binärdatei', () => {
    const out = '3\t1\tsrc/a.ts\0-\t-\tbild.png\0' + '2\t0\t\0alt/x.ts\0neu/x.ts\0'
    const m = parseNumstatZ(out)
    expect(m.get('src/a.ts')).toEqual({ additions: 3, deletions: 1 })
    expect(m.get('bild.png')).toEqual({ additions: null, deletions: null })
    expect(m.get('neu/x.ts')).toEqual({ additions: 2, deletions: 0 })
  })

  it('name-status -z', () => {
    const out = 'M\0src/a.ts\0A\0neu.txt\0D\0weg.txt\0R087\0alt/x.ts\0neu/x.ts\0'
    expect(parseNameStatusZ(out)).toEqual([
      { path: 'src/a.ts', oldPath: null, status: 'modified' },
      { path: 'neu.txt', oldPath: null, status: 'added' },
      { path: 'weg.txt', oldPath: null, status: 'deleted' },
      { path: 'neu/x.ts', oldPath: 'alt/x.ts', status: 'renamed' }
    ])
  })

  it('Unified-Diff mit Zeilennummern, Kürzung und Binärhinweis', () => {
    const text = [
      'diff --git a/a.txt b/a.txt',
      'index 1..2 100644',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,3 +1,3 @@ kopf',
      ' eins',
      '-zwei',
      '+ZWEI',
      ' drei',
      '\\ No newline at end of file',
      ''
    ].join('\n')
    const p = parseUnifiedDiff(text)
    expect(p.binary).toBe(false)
    expect(p.totalLines).toBe(6)
    expect(p.lines[0]).toMatchObject({ kind: 'hunk' })
    expect(p.lines[1]).toEqual({ kind: 'context', text: 'eins', oldNo: 1, newNo: 1 })
    expect(p.lines[2]).toEqual({ kind: 'del', text: 'zwei', oldNo: 2, newNo: null })
    expect(p.lines[3]).toEqual({ kind: 'add', text: 'ZWEI', oldNo: null, newNo: 2 })
    expect(p.lines[4]).toEqual({ kind: 'context', text: 'drei', oldNo: 3, newNo: 3 })
    expect(p.lines[5].kind).toBe('meta')
    const short = parseUnifiedDiff(text, 2)
    expect(short.lines).toHaveLength(2)
    expect(short.totalLines).toBe(6)
    expect(parseUnifiedDiff('diff --git a/b.png b/b.png\nBinary files a/b.png and b/b.png differ\n').binary).toBe(true)
  })

  it('porcelain -z und merge-tree', () => {
    expect(parsePorcelainZ(' M a.txt\0?? neu.txt\0R  neu.ts\0alt.ts\0')).toEqual(['a.txt', 'neu.txt', 'neu.ts'])
    const oid = 'a'.repeat(40)
    expect(parseMergeTree(`${oid}\n`, 0)).toEqual({ tree: oid, conflicts: [] })
    expect(parseMergeTree(`${oid}\napp.txt\nREADME.md\n\nAuto-merging app.txt\n`, 1)).toEqual({ tree: oid, conflicts: ['app.txt', 'README.md'] })
  })
})

describe('Änderungen je Thread', () => {
  it('zeigt Commits und uncommittete Änderungen (inkl. neuer und binärer Dateien)', async () => {
    const { thread, wt, branch } = await threadWithWorktree()
    writeFileSync(join(wt, 'app.txt'), 'eins\nZWEI\ndrei\nvier\n')
    g(wt, 'commit', '-qam', 'app geändert')
    writeFileSync(join(wt, 'neu.txt'), 'hallo\n') // untracked
    writeFileSync(join(wt, 'bild.bin'), Buffer.from([0, 1, 2, 3, 0, 255]))
    g(wt, 'rm', '-q', 'alt.txt')
    const d = await threadDiff(thread.id)
    expect(d.available).toBe(true)
    expect(d.branch).toBe(branch)
    expect(d.targetBranch).toBe('main')
    expect(d.commits).toBe(1)
    expect(d.uncommitted).toBe(3)
    const by = Object.fromEntries(d.files.map((f) => [f.path, f]))
    expect(by['app.txt']).toMatchObject({ status: 'modified', additions: 2, deletions: 1 })
    expect(by['neu.txt']).toMatchObject({ status: 'added', additions: 1, deletions: 0 })
    expect(by['alt.txt']).toMatchObject({ status: 'deleted' })
    expect(by['bild.bin']).toMatchObject({ status: 'added', binary: true })
    // Der echte Index des Worktrees bleibt unberührt (neu.txt weiter untracked)
    expect(g(wt, 'status', '--porcelain')).toContain('?? neu.txt')

    const fd = await threadFileDiff(thread.id, 'app.txt')
    expect(fd.lines.filter((l) => l.kind === 'add').map((l) => l.text)).toEqual(['ZWEI', 'vier'])
    expect((await threadFileDiff(thread.id, 'bild.bin')).binary).toBe(true)
    await expect(threadFileDiff(thread.id, '../../etc/passwd')).rejects.toThrow(/gehört nicht/)
  })

  it('große Diffs werden gekürzt', async () => {
    const { thread, wt } = await threadWithWorktree()
    writeFileSync(join(wt, 'gross.txt'), Array.from({ length: 1200 }, (_, i) => `zeile ${i}`).join('\n') + '\n')
    const fd = await threadFileDiff(thread.id, 'gross.txt', 100)
    expect(fd.truncated).toBe(true)
    expect(fd.lines).toHaveLength(100)
    expect(fd.totalLines).toBe(1201)
  })

  it('ohne eigenen Worktree: nicht verfügbar mit Grund', async () => {
    const repoDir = gitRepo()
    const p = getRepo().createProject({ name: 'X', path: repoDir })
    const t = getRepo().createThread({ projectId: p.id, title: 'Ohne', harness: 'codex' })
    getRepo().updateThread(t.id, { worktreePath: repoDir, branch: null })
    const d = await threadDiff(t.id)
    expect(d.available).toBe(false)
    expect(d.reason).toMatch(/ohne eigenen Branch/)
  })
})

describe('Übernehmen', () => {
  it('sauber per Squash: ein Commit im Projekt-Branch, uncommittetes vorher im Thread-Branch festgehalten', async () => {
    const { repoDir, project, thread, wt, branch } = await threadWithWorktree()
    writeFileSync(join(wt, 'app.txt'), 'eins\nzwei\ndrei\nvier\n')
    g(wt, 'commit', '-qam', 'vier')
    writeFileSync(join(wt, 'neu.txt'), 'neu\n')
    const before = g(repoDir, 'rev-parse', 'HEAD')
    const pv = await mergePreview(thread.id)
    expect(pv).toMatchObject({ ok: true, blocker: null, targetBranch: 'main', conflicts: [], dirtyFiles: [], worktreeUncommitted: 1 })
    expect(pv.files.map((f) => f.path).sort()).toEqual(['app.txt', 'neu.txt'])
    // Vorschau ändert nichts
    expect(g(repoDir, 'rev-parse', 'HEAD')).toBe(before)
    expect(g(wt, 'status', '--porcelain')).toContain('?? neu.txt')

    const r = await mergeThread(thread.id, 'squash', 'Login-Bug behoben')
    expect(r.ok).toBe(true)
    expect(g(repoDir, 'rev-parse', 'HEAD')).toBe(r.commit)
    expect(g(repoDir, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(2) // ein Elternteil
    expect(g(repoDir, 'log', '-1', '--format=%s')).toBe('Login-Bug behoben')
    expect(readFileSync(join(repoDir, 'neu.txt'), 'utf8')).toBe('neu\n')
    expect(g(repoDir, 'status', '--porcelain')).toBe('')
    expect(g(repoDir, 'symbolic-ref', '--short', 'HEAD')).toBe('main')
    expect(g(wt, 'status', '--porcelain')).toBe('') // im Thread-Branch committet
    expect(g(wt, 'log', '-1', '--format=%s')).toMatch(/^Alraune: open changes/)
    // Thread erledigt, Ereignis im Projekt-Chat
    expect(getRepo().getThread(thread.id)!.status).toBe('done')
    const chat = getRepo().listMessages(project.id, null)
    expect(chat.some((m) => m.kind === 'status' && m.meta.event === 'thread.merged' && m.content.includes('main'))).toBe(true)
    expect((await threadDiff(thread.id)).outcome).toMatchObject({ kind: 'merged', detail: 'main' })
    expect(branch.startsWith('leitstand/')).toBe(true)
  })

  it('sauber per Merge: Merge-Commit mit zwei Eltern, auch wenn der Projekt-Branch weitergelaufen ist', async () => {
    const { repoDir, thread, wt } = await threadWithWorktree()
    writeFileSync(join(wt, 'app.txt'), 'eins\nzwei\ndrei\nvier\n')
    g(wt, 'commit', '-qam', 'vier')
    writeFileSync(join(repoDir, 'README.md'), '# Test geändert\n\nZeile 2\n')
    g(repoDir, 'commit', '-qam', 'readme')
    const r = await mergeThread(thread.id, 'merge')
    expect(r.ok).toBe(true)
    expect(g(repoDir, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3)
    expect(readFileSync(join(repoDir, 'app.txt'), 'utf8')).toBe('eins\nzwei\ndrei\nvier\n')
    expect(readFileSync(join(repoDir, 'README.md'), 'utf8')).toContain('geändert')
  })

  it('Konflikt: abbrechen, Projektordner unverändert, Konfliktdateien genannt', async () => {
    const { repoDir, thread, wt } = await threadWithWorktree()
    writeFileSync(join(wt, 'app.txt'), 'eins\nTHREAD\ndrei\n')
    g(wt, 'commit', '-qam', 'thread')
    writeFileSync(join(repoDir, 'app.txt'), 'eins\nPROJEKT\ndrei\n')
    g(repoDir, 'commit', '-qam', 'projekt')
    const head = g(repoDir, 'rev-parse', 'HEAD')
    const pv = await mergePreview(thread.id)
    expect(pv.ok).toBe(false)
    expect(pv.conflicts).toEqual(['app.txt'])
    expect(pv.blocker).toMatch(/Konflikt/)
    const r = await mergeThread(thread.id, 'squash')
    expect(r.ok).toBe(false)
    expect(r.conflicts).toEqual(['app.txt'])
    expect(g(repoDir, 'rev-parse', 'HEAD')).toBe(head)
    expect(g(repoDir, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(repoDir, 'app.txt'), 'utf8')).toBe('eins\nPROJEKT\ndrei\n')
    expect(getRepo().getThread(thread.id)!.status).toBe('review')
  })

  it('dreckiger Projektordner: kein Übernehmen, klare Meldung', async () => {
    const { repoDir, thread, wt } = await threadWithWorktree()
    writeFileSync(join(wt, 'neu.txt'), 'x\n')
    writeFileSync(join(repoDir, 'README.md'), 'lokal geändert\n')
    writeFileSync(join(repoDir, 'notiz.txt'), 'untracked\n')
    const head = g(repoDir, 'rev-parse', 'HEAD')
    const pv = await mergePreview(thread.id)
    expect(pv.ok).toBe(false)
    expect(pv.blocker).toMatch(/uncommittete Änderungen/)
    expect(pv.dirtyFiles.sort()).toEqual(['README.md', 'notiz.txt'])
    const r = await mergeThread(thread.id, 'squash')
    expect(r.ok).toBe(false)
    expect(g(repoDir, 'rev-parse', 'HEAD')).toBe(head)
    expect(readFileSync(join(repoDir, 'README.md'), 'utf8')).toBe('lokal geändert\n')
    // Thread-Worktree wurde nicht angefasst
    expect(g(wt, 'status', '--porcelain')).toContain('?? neu.txt')
  })

  it('läuft der Thread noch: kein Übernehmen', async () => {
    const { thread, wt } = await threadWithWorktree()
    writeFileSync(join(wt, 'neu.txt'), 'x\n')
    getRepo().updateThread(thread.id, { status: 'running' })
    expect((await mergePreview(thread.id)).blocker).toMatch(/arbeitet noch/)
  })
})

describe('Verwerfen', () => {
  it('entfernt Worktree und nur den eigenen leitstand/*-Branch; Projekt bleibt unberührt', async () => {
    const { repoDir, project, thread, wt, branch } = await threadWithWorktree()
    g(repoDir, 'branch', 'feature/anderer')
    g(repoDir, 'branch', 'leitstand/fremder-thread-abc123')
    writeFileSync(join(wt, 'neu.txt'), 'x\n')
    const head = g(repoDir, 'rev-parse', 'HEAD')
    await discardThread(thread.id)
    expect(existsSync(wt)).toBe(false)
    const branches = g(repoDir, 'branch', '--format=%(refname:short)').split('\n').sort()
    expect(branches).toEqual(['feature/anderer', 'leitstand/fremder-thread-abc123', 'main'])
    expect(branches).not.toContain(branch)
    expect(g(repoDir, 'rev-parse', 'HEAD')).toBe(head)
    expect(existsSync(join(repoDir, 'README.md'))).toBe(true)
    const t = getRepo().getThread(thread.id)!
    expect(t.status).toBe('done')
    expect(t.stepText).toBe('Verworfen')
    expect(getRepo().listMessages(project.id, null).some((m) => m.meta.event === 'thread.discarded')).toBe(true)
    expect((await threadDiff(thread.id)).outcome?.kind).toBe('discarded')
  })

  it('ohne eigenen Worktree: Projektordner wird nie entfernt', async () => {
    const repoDir = gitRepo()
    const p = getRepo().createProject({ name: 'X', path: repoDir })
    const t = getRepo().createThread({ projectId: p.id, title: 'Direkt', harness: 'codex', status: 'review' })
    getRepo().updateThread(t.id, { worktreePath: repoDir, branch: null })
    await discardThread(t.id)
    expect(existsSync(join(repoDir, '.git'))).toBe(true)
    expect(getRepo().getThread(t.id)!.status).toBe('done')
  })

  it('läuft der Thread: Verwerfen abgelehnt', async () => {
    const { thread, wt } = await threadWithWorktree()
    getRepo().updateThread(thread.id, { status: 'running' })
    await expect(discardThread(thread.id)).rejects.toThrow(/arbeitet noch/)
    expect(existsSync(wt)).toBe(true)
  })
})

describe('gh-Erkennung und Pull Request (Attrappe)', () => {
  let stubDir: string
  let log: string
  const prevBin = process.env.LEITSTAND_GH_BIN

  function stub(authOk: boolean): string {
    const p = join(stubDir, authOk ? 'gh-ok' : 'gh-aus')
    writeFileSync(
      p,
      `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
if [ "$1" = "auth" ]; then ${authOk ? 'echo "Logged in to github.com"; exit 0' : 'echo "You are not logged into any GitHub hosts." >&2; exit 1'}; fi
if [ "$1" = "pr" ] && [ "$2" = "create" ]; then echo "https://github.com/beispiel/test/pull/7"; exit 0; fi
exit 2
`
    )
    chmodSync(p, 0o755)
    return p
  }

  beforeEach(() => {
    stubDir = tmp('rv-gh-')
    log = join(stubDir, 'aufrufe.log')
    resetGhCacheForTests()
  })
  afterEach(() => {
    if (prevBin === undefined) delete process.env.LEITSTAND_GH_BIN
    else process.env.LEITSTAND_GH_BIN = prevBin
    resetGhCacheForTests()
  })

  it('erkennt GitHub-Adressen', () => {
    expect(isGithubUrl('https://github.com/a/b.git')).toBe(true)
    expect(isGithubUrl('git@github.com:a/b.git')).toBe(true)
    expect(isGithubUrl('ssh://git@github.com/a/b')).toBe(true)
    expect(isGithubUrl('https://gitea.example.com/a/b.git')).toBe(false)
    expect(isGithubUrl('/pfad/zu/bare.git')).toBe(false)
  })

  it('kein GitHub-Remote → nicht verfügbar', async () => {
    process.env.LEITSTAND_GH_BIN = stub(true)
    const { thread } = await threadWithWorktree()
    const st = await prStatus(thread.id)
    expect(st.available).toBe(false)
    expect(st.reason).toMatch(/kein GitHub-Remote/)
  })

  it('gh nicht angemeldet → Hinweis mit Befehl, kein Login-Versuch', async () => {
    process.env.LEITSTAND_GH_BIN = stub(false)
    const { thread, repoDir } = await threadWithWorktree()
    g(repoDir, 'remote', 'add', 'origin', 'https://github.com/beispiel/test.git')
    const st = await prStatus(thread.id)
    expect(st).toMatchObject({ available: false, ghInstalled: true, loggedIn: false, loginCommand: 'gh auth login', remote: 'origin' })
    expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['auth status'])
  })

  it('angemeldet: pusht nur den Thread-Branch (ohne force) und ruft gh pr create', async () => {
    process.env.LEITSTAND_GH_BIN = stub(true)
    const { thread, repoDir, wt, branch, project } = await threadWithWorktree()
    const bare = tmp('rv-bare-')
    g(bare, 'init', '-q', '--bare')
    g(repoDir, 'remote', 'add', 'origin', 'https://github.com/beispiel/test.git')
    g(repoDir, 'config', 'remote.origin.pushurl', bare) // Push landet lokal, nie bei GitHub
    writeFileSync(join(wt, 'neu.txt'), 'x\n')
    const st = await prStatus(thread.id)
    expect(st).toMatchObject({ available: true, loggedIn: true, remote: 'origin', defaultBase: 'main' })
    expect(st.bases).toEqual(['main'])
    const r = await createPr(thread.id, { title: 'Mein PR', body: 'Text', base: 'main' })
    expect(r.url).toBe('https://github.com/beispiel/test/pull/7')
    expect(g(bare, 'branch', '--format=%(refname:short)')).toBe(branch) // nur der Thread-Branch
    const calls = readFileSync(log, 'utf8').trim().split('\n')
    expect(calls.at(-1)).toBe(`pr create --head ${branch} --base main --title Mein PR --body Text`)
    expect(calls.some((c) => c.startsWith('auth login'))).toBe(false)
    expect(getRepo().listMessages(project.id, null).some((m) => m.meta.event === 'thread.pr')).toBe(true)
    await expect(createPr(thread.id, { title: 'x', body: '', base: '--force' })).rejects.toThrow(/Ungültiger Ziel-Branch/)
  })
})

describe('Kosten', () => {
  const ev = (threadId: string | null, payload: Record<string, unknown>, type = 'thread.run'): AppEventRecord => ({ id: Math.random().toString(36), projectId: 'p', threadId, type, payload, createdAt: new Date().toISOString() })

  it('summiert nur gemeldete Werte, sonst unbekannt', () => {
    const c = aggregateCosts([
      ev('a', { costUsd: 0.1, inputTokens: 1000, outputTokens: 200, harness: 'claude-code' }),
      ev('a', { costUsd: 0.05, durationMs: 10 }),
      ev('b', { inputTokens: 500, outputTokens: 50, harness: 'codex' }),
      ev('c', { durationMs: 3000, harness: 'gemini' }),
      ev('a', { inputTokens: 9 }, 'harness.usage'),
      ev(null, { costUsd: 99 })
    ])
    expect(c.byThread.a).toEqual({ runs: 2, costUsd: 0.15, inputTokens: 1000, outputTokens: 200 })
    expect(c.byThread.b).toEqual({ runs: 1, costUsd: null, inputTokens: 500, outputTokens: 50 })
    expect(c.byThread.c).toEqual({ runs: 1, costUsd: null, inputTokens: null, outputTokens: null })
    expect(c.total).toEqual({ runs: 4, costUsd: 0.15, inputTokens: 1500, outputTokens: 250 })
  })

  it('eigene Rückmeldung des Koordinators (coordinator.auto) zählt ins Projekt-Gesamt, nicht zu einem Thread', () => {
    const c = aggregateCosts([ev('a', { costUsd: 0.1, inputTokens: 100, outputTokens: 10 }), ev(null, { costUsd: 0.002, inputTokens: 300, outputTokens: 40 }, 'coordinator.auto'), ev(null, { costUsd: 5 }, 'coordinator.turn')])
    expect(c.total).toEqual({ runs: 2, costUsd: 0.102, inputTokens: 400, outputTokens: 50 })
    expect(Object.keys(c.byThread)).toEqual(['a'])
    const repo = getRepo()
    const p = repo.createProject({ name: 'K2', path: tmp('rv-k2-') })
    repo.addEvent('coordinator.auto', { costUsd: 0.003, inputTokens: 200, outputTokens: 20 }, p.id)
    expect(projectCosts(p.id).total).toEqual({ runs: 1, costUsd: 0.003, inputTokens: 200, outputTokens: 20 })
  })

  it('je Thread und Projekt aus der DB', () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'K', path: tmp('rv-k-') })
    const t1 = repo.createThread({ projectId: p.id, title: 'A', harness: 'claude-code' })
    const t2 = repo.createThread({ projectId: p.id, title: 'B', harness: 'codex' })
    repo.addEvent('thread.run', { costUsd: 0.2, inputTokens: 100, outputTokens: 10 }, p.id, t1.id)
    repo.addEvent('thread.run', { inputTokens: 50, outputTokens: 5 }, p.id, t2.id)
    expect(threadCosts(t1.id)).toEqual({ runs: 1, costUsd: 0.2, inputTokens: 100, outputTokens: 10 })
    expect(threadCosts(repo.createThread({ projectId: p.id, title: 'C', harness: 'gemini' }).id)).toEqual({ runs: 0, costUsd: null, inputTokens: null, outputTokens: null })
    expect(projectCosts(p.id).total).toEqual({ runs: 2, costUsd: 0.2, inputTokens: 150, outputTokens: 15 })
  })
})

describe('Übernehmen/Verwerfen aus dem Projekt-Chat', () => {
  const call = async (projectId: string, name: string, threadId: string) => {
    const def = coordinatorToolDefs(projectId).find((d) => d.name === name)!
    return (await def.handler({ thread_id: threadId } as never, {})) as { content: Array<{ text: string }>; isError?: boolean }
  }
  const userTurn = (projectId: string, content: string) => {
    queueTurnOrigin(projectId, getRepo().addMessage({ projectId, threadId: null, role: 'user', kind: 'text', content, meta: {} }).id)
    beginTurnOrigin(projectId)
  }

  it('thread_merge übernimmt nur in einem Zug des Nutzers und nur einmal', async () => {
    const { repoDir, project, thread, wt } = await threadWithWorktree()
    writeFileSync(join(wt, 'app.txt'), 'eins\nZWEI\ndrei\n')
    expect((await call(project.id, 'thread_merge', thread.id)).isError).toBe(true)
    expect(readFileSync(join(repoDir, 'app.txt'), 'utf8')).toContain('zwei')
    userTurn(project.id, 'ja')
    const r = await call(project.id, 'thread_merge', thread.id)
    expect(r.isError).toBeFalsy()
    expect(readFileSync(join(repoDir, 'app.txt'), 'utf8')).toContain('ZWEI')
    expect(getRepo().getThread(thread.id)!.status).toBe('done')
    expect((await call(project.id, 'thread_merge', thread.id)).isError).toBe(true)
    endTurnOrigin(project.id)
  })

  it('thread_merge nennt den Grund und ändert nichts, wenn der Projektordner offene Änderungen hat', async () => {
    const { repoDir, project, thread, wt } = await threadWithWorktree()
    writeFileSync(join(wt, 'app.txt'), 'eins\nZWEI\ndrei\n')
    writeFileSync(join(repoDir, 'README.md'), 'offen\n')
    userTurn(project.id, 'ja')
    const r = await call(project.id, 'thread_merge', thread.id)
    expect(r.isError).toBe(true)
    expect(r.content[0].text).toMatch(/Nothing applied/)
    expect(getRepo().getThread(thread.id)!.status).toBe('review')
    endTurnOrigin(project.id)
  })

  it('thread_discard löscht Worktree und Branch, aber nicht ohne Nachricht des Nutzers', async () => {
    const { project, thread, wt } = await threadWithWorktree()
    writeFileSync(join(wt, 'app.txt'), 'x\n')
    expect((await call(project.id, 'thread_discard', thread.id)).isError).toBe(true)
    expect(existsSync(wt)).toBe(true)
    userTurn(project.id, 'verwirf das')
    expect((await call(project.id, 'thread_discard', thread.id)).isError).toBeFalsy()
    expect(existsSync(wt)).toBe(false)
    endTurnOrigin(project.id)
  })
})
