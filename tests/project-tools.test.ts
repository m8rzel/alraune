// Projekt-Werkzeuge: Thread verschieben (gleiches Repo, anderes Repo, ohne Worktree, Sperren), angeheftete Dateien
// (realpath, Symlink-Ausbruch), Speicheranzeige und Aufräumen verwaister Worktrees, eigener CLI-Pfad.
// Test-Repos nur in LEITSTAND_TEST_SCRATCH (sonst System-Temp).
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { BINARY_NAMES, binaryStates, setCustomBinary, validateBinary } from '../src/main/harness/binaries'
import { findBinary } from '../src/main/harness/util'
import { moveTargets, moveThread } from '../src/main/projects/move-thread'
import { addPin, checkPinPath, listPins, pinnedContextSection, removePin } from '../src/main/projects/pins'
import { cleanWorktrees, projectStorage } from '../src/main/projects/storage'
import { resumeThread, saveThreadSession, sendToThread, setThreadMoving } from '../src/main/threads/manager'
import { buildProjectContext } from '../src/main/services/memory'
import { prepareWorkdir } from '../src/main/threads/worktree'
import { ensureInbox } from '../src/main/threads/inbox'

const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH || tmpdir()
mkdirSync(SCRATCH, { recursive: true })
const tmp = (p: string) => mkdtempSync(join(SCRATCH, p))
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

function gitRepo(): string {
  const dir = tmp('pt-repo-')
  g(dir, 'init', '-q', '-b', 'main')
  g(dir, 'config', 'user.name', 'Test')
  g(dir, 'config', 'user.email', 'test@example.invalid')
  g(dir, 'config', 'commit.gpgsign', 'false')
  mkdirSync(join(dir, 'docs'))
  writeFileSync(join(dir, 'README.md'), '# Test\n')
  writeFileSync(join(dir, 'docs', 'spec.md'), 'Spezifikation\n')
  g(dir, 'add', '.')
  g(dir, 'commit', '-qm', 'init')
  return dir
}

async function withWorktree(projectId: string, path: string, title = 'Aufgabe') {
  const repo = getRepo()
  const t = repo.createThread({ projectId, title, harness: 'claude-code', status: 'review' })
  const wd = await prepareWorkdir({ projectPath: path, dataDir: getCtx().dataDir, projectId, threadId: t.id, title, location: 'local' })
  expect(wd.kind).toBe('worktree')
  repo.updateThread(t.id, { worktreePath: wd.path, branch: wd.branch, sessionId: 'sess-1' })
  g(wd.path, 'config', 'user.name', 'Test')
  g(wd.path, 'config', 'user.email', 'test@example.invalid')
  return { thread: repo.getThread(t.id)!, wt: wd.path, branch: wd.branch! }
}

beforeEach(() => {
  initContext({ dataDir: tmp('pt-data-'), deviceName: 'test' })
})

describe('Thread verschieben', () => {
  it('gleiches Repo: Worktree wandert per git worktree move, Nachrichten/Ereignisse/Artefakte/Kosten mit, Sitzung neu', async () => {
    const repo = getRepo()
    const dir = gitRepo()
    const a = repo.createProject({ name: 'A', path: dir })
    const b = repo.createProject({ name: 'B', path: join(dir, 'docs') })
    const { thread, wt, branch } = await withWorktree(a.id, dir)
    writeFileSync(join(wt, 'neu.txt'), 'ungesichert\n') // uncommittet – geht beim gleichen Repo mit
    saveThreadSession(thread.id, 'claude-code', 'sess-1')
    repo.addMessage({ projectId: a.id, threadId: thread.id, role: 'thread', content: 'Hallo' })
    repo.addEvent('thread.run', { costUsd: 0.5 }, a.id, thread.id)
    const art = repo.addArtifact({ projectId: a.id, threadId: thread.id, title: 'Bericht', kind: 'markdown', path: `${a.id}/x/index.md` })

    const targets = await moveTargets(thread.id)
    expect(targets).toEqual([expect.objectContaining({ projectId: b.id, blocked: null, mode: 'same-repo' })])

    const res = await moveThread(thread.id, b.id)
    expect(res.mode).toBe('same-repo')
    const newRoot = join(getCtx().dataDir, 'worktrees', b.id, thread.id)
    expect(existsSync(join(newRoot, 'neu.txt'))).toBe(true)
    expect(existsSync(wt)).toBe(false)
    expect(res.thread.projectId).toBe(b.id)
    expect(res.thread.branch).toBe(branch)
    expect(res.thread.worktreePath).toBe(join(newRoot, 'docs')) // Zielprojekt ist der Unterordner docs/
    expect(res.thread.sessionId).toBeNull()
    expect(repo.db.prepare('SELECT COUNT(*) AS n FROM thread_sessions WHERE thread_id = ?').get(thread.id)).toEqual({ n: 0 })
    expect(repo.listMessages(b.id, thread.id).map((m) => m.content)).toContain('Hallo')
    expect(repo.listEvents({ projectId: b.id, type: 'thread.run' })).toHaveLength(1)
    expect(repo.getArtifact(art.id)?.projectId).toBe(b.id)
    expect(g(dir, 'worktree', 'list')).toContain(newRoot)
    // Statuszeilen in beiden Projekt-Chats
    expect(repo.listMessages(a.id, null).some((m) => m.content.includes('nach „B“ verschoben'))).toBe(true)
    expect(repo.listMessages(b.id, null).some((m) => m.content.includes('aus „A“ hierher verschoben'))).toBe(true)
  })

  it('anderes Repo: gesperrt bei ungesicherten Änderungen oder eigenen Commits, sonst erlaubt und Worktree bleibt liegen', async () => {
    const repo = getRepo()
    const a = repo.createProject({ name: 'A', path: gitRepo() })
    const b = repo.createProject({ name: 'B', path: gitRepo() })
    const { thread, wt } = await withWorktree(a.id, a.path)

    writeFileSync(join(wt, 'neu.txt'), 'x\n')
    await expect(moveThread(thread.id, b.id)).rejects.toThrow(/ungesicherte Änderung/)
    expect((await moveTargets(thread.id))[0].blocked).toMatch(/ungesicherte/)

    g(wt, 'add', '.')
    g(wt, 'commit', '-qm', 'Arbeit')
    await expect(moveThread(thread.id, b.id)).rejects.toThrow(/eigene Commit/)
    expect(repo.getThread(thread.id)?.projectId).toBe(a.id)

    g(wt, 'reset', '-q', '--hard', 'HEAD~1')
    const res = await moveThread(thread.id, b.id)
    expect(res.mode).toBe('other-repo')
    // Neuer eigener Worktree im Ziel – nie der Projektordner des Ziels
    expect(res.thread.worktreePath).toContain(join('worktrees', b.id))
    expect(res.thread.worktreePath).not.toBe(b.path)
    expect(res.thread.branch).toMatch(/^leitstand\//)
    expect(existsSync(res.thread.worktreePath!)).toBe(true)
    expect(existsSync(wt)).toBe(true) // nichts gelöscht
  })

  it('während des Verschiebens startet kein Lauf; Ziel ohne Commit gesperrt', async () => {
    const repo = getRepo()
    const a = repo.createProject({ name: 'A', path: gitRepo() })
    const t = repo.createThread({ projectId: a.id, title: 'Sperre', harness: 'codex', status: 'review' })
    setThreadMoving(t.id, true)
    try {
      await expect(sendToThread(t.id, 'weiter')).rejects.toThrow(/verschoben/)
      await expect(resumeThread(t.id)).rejects.toThrow(/verschoben/)
    } finally {
      setThreadMoving(t.id, false)
    }
    const empty = tmp('pt-empty-')
    execFileSync('git', ['init', '-q', empty])
    const e = repo.createProject({ name: 'Leer', path: empty })
    const targets = await moveTargets(t.id)
    expect(targets.find((x) => x.projectId === e.id)?.blocked).toMatch(/keinen Commit/)
  })

  it('ohne Worktree; gesperrt bei laufendem Thread, offener Karte und Ziel ohne Git', async () => {
    const repo = getRepo()
    const plainDir = tmp('pt-plain-')
    const a = repo.createProject({ name: 'A', path: plainDir })
    const b = repo.createProject({ name: 'B', path: gitRepo() })
    const c = repo.createProject({ name: 'C', path: tmp('pt-nogit-') })
    const t = repo.createThread({ projectId: a.id, title: 'Ohne Git', harness: 'codex', status: 'running' })
    await expect(moveThread(t.id, b.id)).rejects.toThrow(/arbeitet gerade/)
    repo.updateThread(t.id, { status: 'needs_you', worktreePath: plainDir })
    const d = repo.createDecision({ projectId: a.id, threadId: t.id, question: 'Weiter?', options: [] })
    await expect(moveThread(t.id, b.id)).rejects.toThrow(/Karte/)
    repo.answerDecision(d.id, 'ja')
    const targets = await moveTargets(t.id)
    expect(targets.find((x) => x.projectId === c.id)?.blocked).toMatch(/kein Git-Repo/)
    const res = await moveThread(t.id, b.id)
    expect(res.mode).toBe('plain')
    expect(res.thread.worktreePath).toContain(join('worktrees', b.id))
    expect(res.thread.worktreePath).not.toBe(b.path)
    expect(repo.getDecision(d.id)?.projectId).toBe(b.id)
  })

  it('Chat ohne Projekt: Inbox ist nie Ziel, beim Verschieben bleibt der Scratch-Ordner mit Hinweis liegen', async () => {
    const repo = getRepo()
    const inbox = ensureInbox()
    expect(ensureInbox().id).toBe(inbox.id) // nur einmal angelegt
    const b = repo.createProject({ name: 'B', path: gitRepo() })
    const t = repo.createThread({ projectId: inbox.id, title: 'Chat', harness: 'claude-code', status: 'review' })
    const wd = await prepareWorkdir({ projectPath: inbox.path, dataDir: getCtx().dataDir, projectId: inbox.id, threadId: t.id, title: 'Chat', location: 'local' })
    writeFileSync(join(wd.path, 'notiz.md'), 'x')
    repo.updateThread(t.id, { worktreePath: wd.path })
    const other = repo.createThread({ projectId: b.id, title: 'Anderer', harness: 'codex', status: 'review' })
    expect((await moveTargets(other.id)).some((x) => x.projectId === inbox.id)).toBe(false)
    await expect(moveThread(other.id, inbox.id)).rejects.toThrow(/Ohne Projekt/)
    const targets = await moveTargets(t.id)
    expect(targets.find((x) => x.projectId === b.id)?.note).toMatch(/1 Datei bleibt im Chat-Ordner/)
    const res = await moveThread(t.id, b.id)
    expect(res.thread.projectId).toBe(b.id)
    expect(existsSync(join(wd.path, 'notiz.md'))).toBe(true)
  })
})

describe('Angeheftete Dateien', () => {
  it('nur innerhalb des Projektordners (realpath), kein Symlink-Ausbruch, kein .git', () => {
    const repo = getRepo()
    const dir = gitRepo()
    const outside = tmp('pt-out-')
    writeFileSync(join(outside, 'geheim.txt'), 'x')
    symlinkSync(join(outside, 'geheim.txt'), join(dir, 'link-raus.txt'))
    symlinkSync(join(dir, 'docs', 'spec.md'), join(dir, 'link-rein.md'))
    const p = repo.createProject({ name: 'P', path: dir })

    expect(checkPinPath(dir, 'docs/spec.md')).toMatchObject({ ok: true, rel: 'docs/spec.md', isDir: false })
    expect(checkPinPath(dir, join(dir, 'docs'))).toMatchObject({ ok: true, rel: 'docs', isDir: true })
    expect(checkPinPath(dir, '../' + join(outside, 'geheim.txt'))).toMatchObject({ ok: false })
    expect(checkPinPath(dir, join(outside, 'geheim.txt'))).toMatchObject({ ok: false })
    expect(checkPinPath(dir, 'link-raus.txt')).toMatchObject({ ok: false, reason: expect.stringMatching(/außerhalb/) })
    expect(checkPinPath(dir, 'link-rein.md')).toMatchObject({ ok: true, rel: 'docs/spec.md' })
    expect(checkPinPath(dir, '.git/config')).toMatchObject({ ok: false })
    expect(checkPinPath(dir, dir)).toMatchObject({ ok: false })
    expect(checkPinPath(dir, 'fehlt.txt')).toMatchObject({ ok: false })

    expect(() => addPin(p.id, 'link-raus.txt')).toThrow(/außerhalb/)
    expect(addPin(p.id, 'README.md').map((x) => x.path)).toEqual(['README.md'])
    addPin(p.id, join(dir, 'docs'))
    expect(listPins(p.id).every((x) => x.ok)).toBe(true)
    expect(pinnedContextSection(p.id)).toContain('- docs/')
    expect(buildProjectContext(p.id)).toContain('## Angeheftete Dateien')
    expect(removePin(p.id, 'README.md').map((x) => x.path)).toEqual(['docs'])
  })
})

describe('Speicher und verwaiste Worktrees', () => {
  it('zählt Größen und räumt nur saubere, verwaiste, registrierte leitstand-Worktrees auf (Branch bleibt)', async () => {
    const repo = getRepo()
    const dir = gitRepo()
    const p = repo.createProject({ name: 'P', path: dir })
    const used = await withWorktree(p.id, dir, 'Genutzt')
    const orphan = await withWorktree(p.id, dir, 'Verwaist')
    const dirty = await withWorktree(p.id, dir, 'Dreckig')
    writeFileSync(join(dirty.wt, 'offen.txt'), 'x\n')
    // Threads „verlieren“ ihren Worktree (wie nach dem Verschieben in ein anderes Repo)
    repo.updateThread(orphan.thread.id, { worktreePath: null, branch: null })
    repo.updateThread(dirty.thread.id, { worktreePath: null, branch: null })
    const fremd = join(getCtx().dataDir, 'worktrees', p.id, 'fremder-ordner')
    mkdirSync(fremd)
    writeFileSync(join(fremd, 'datei.txt'), 'x')

    const s = await projectStorage(p.id)
    expect(s.entries.find((e) => e.key === 'worktrees')!.bytes).toBeGreaterThan(0)
    const byPath = new Map(s.worktrees.map((w) => [w.path, w]))
    expect(byPath.get(join(getCtx().dataDir, 'worktrees', p.id, used.thread.id))).toMatchObject({ inUse: true, removable: false })
    expect(byPath.get(join(getCtx().dataDir, 'worktrees', p.id, orphan.thread.id))).toMatchObject({ inUse: false, removable: true })
    expect(byPath.get(join(getCtx().dataDir, 'worktrees', p.id, dirty.thread.id))).toMatchObject({ removable: false, reason: expect.stringMatching(/ungesichert/) })
    expect(byPath.get(fremd)).toMatchObject({ removable: false, reason: expect.stringMatching(/Kein Git-Worktree/) })

    const res = await cleanWorktrees(p.id, [...byPath.keys(), dir, '/etc'])
    expect(res.removed).toEqual([join(getCtx().dataDir, 'worktrees', p.id, orphan.thread.id)])
    expect(existsSync(orphan.wt)).toBe(false)
    expect(existsSync(used.wt) && existsSync(dirty.wt) && existsSync(fremd)).toBe(true)
    expect(existsSync(join(dir, 'README.md'))).toBe(true)
    expect(g(dir, 'branch', '--list', orphan.branch)).toContain(orphan.branch) // Branch bleibt
    expect(res.skipped.map((x) => x.path)).toEqual(expect.arrayContaining([dir, '/etc']))
  })
})

describe('Eigener CLI-Pfad', () => {
  it('prüft Ausführbarkeit und wird von findBinary bevorzugt', () => {
    const bin = join(tmp('pt-bin-'), 'mein-claude')
    writeFileSync(bin, '#!/bin/sh\necho 1.0.0\n')
    expect(() => validateBinary(bin)).toThrow(/nicht ausführbar/)
    expect(() => validateBinary('relativ/claude')).toThrow(/absoluten/)
    chmodSync(bin, 0o755)
    setCustomBinary('claude-code', bin)
    expect(findBinary(BINARY_NAMES['claude-code'])).toBe(bin)
    expect(binaryStates().find((b) => b.harness === 'claude-code')?.custom).toBe(bin)
    setCustomBinary('claude-code', null)
    expect(findBinary(BINARY_NAMES['claude-code'])).not.toBe(bin)
  })
})
