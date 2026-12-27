// Deleting a chat/thread: data gone, artifact stays, chat folder to the trash, locks, no resurrection via sync.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { applyRecord, collectProject } from '../src/main/sync/records'
import { deleteUserMessage } from '../src/main/messages/delete'
import { editUserMessage, visibleText } from '../src/main/messages/edit'
import { takeReactionHints } from '../src/main/messages/reactions'
import { joinAttachments } from '../src/shared/attachments'
import { joinTags } from '../src/shared/tags'
import { deleteBlocker, deletePreview, deleteThread } from '../src/main/threads/delete-thread'
import { ensureInbox, scratchDir } from '../src/main/threads/inbox'
import { prepareWorkdir } from '../src/main/threads/worktree'

const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH || tmpdir()
mkdirSync(SCRATCH, { recursive: true })
const tmp = (p: string) => mkdtempSync(join(SCRATCH, p))

beforeEach(() => {
  initContext({ dataDir: tmp('td-data-'), deviceName: 'test' })
})

describe('deleting a thread', () => {
  it('chat without project: messages, cards, events gone; artifact stays; folder goes to the trash', async () => {
    const repo = getRepo()
    const inbox = ensureInbox()
    const t = repo.createThread({ projectId: inbox.id, title: 'Einkaufsliste', harness: 'claude-code', status: 'review' })
    const other = repo.createThread({ projectId: inbox.id, title: 'Bleibt', harness: 'claude-code', status: 'review' })
    repo.addMessage({ projectId: inbox.id, threadId: t.id, role: 'user', content: 'Hallo' })
    repo.addMessage({ projectId: inbox.id, threadId: other.id, role: 'user', content: 'Andere' })
    repo.setChecklist(t.id, [{ text: 'Schritt', state: 'done' }])
    repo.createDecision({ projectId: inbox.id, threadId: t.id, question: 'Ja?', options: [{ id: 'ja', label: 'Ja' }, { id: 'nein', label: 'Nein' }] })
    repo.addEvent('thread.run', { costUsd: 0.2 }, inbox.id, t.id)
    const art = repo.addArtifact({ projectId: inbox.id, threadId: t.id, title: 'Liste', kind: 'markdown', path: `${inbox.id}/x/index.md` })
    const dir = scratchDir(t.id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'liste.txt'), 'Milch\n')

    const trashed: string[] = []
    const res = await deleteThread(t.id, { trash: async (p) => void trashed.push(p) })

    expect(res.trashedFolder).toBe(dir)
    expect(trashed).toEqual([dir])
    expect(repo.getThread(t.id)).toBeNull()
    expect(repo.listMessages(inbox.id, t.id)).toEqual([])
    expect(repo.listThreadDecisions(t.id)).toEqual([])
    expect(repo.db.prepare('SELECT COUNT(*) AS n FROM events WHERE thread_id = ?').get(t.id)).toEqual({ n: 0 })
    expect(repo.db.prepare('SELECT COUNT(*) AS n FROM checklist_items WHERE thread_id = ?').get(t.id)).toEqual({ n: 0 })
    expect(repo.db.prepare('SELECT thread_id FROM artifacts WHERE id = ?').get(art.id)).toEqual({ thread_id: null })
    // Other chats stay untouched
    expect(repo.getThread(other.id)).not.toBeNull()
    expect(repo.listMessages(inbox.id, other.id).map((m) => m.content)).toEqual(['Andere'])
  })

  it('empty chat folder does not count as files in the trash; without trash the folder stays', async () => {
    const repo = getRepo()
    const inbox = ensureInbox()
    const a = repo.createThread({ projectId: inbox.id, title: 'A', harness: 'claude-code', status: 'review' })
    mkdirSync(scratchDir(a.id), { recursive: true })
    expect((await deleteThread(a.id, { trash: async () => undefined })).trashedFolder).toBeNull()
    const b = repo.createThread({ projectId: inbox.id, title: 'B', harness: 'claude-code', status: 'review' })
    mkdirSync(scratchDir(b.id), { recursive: true })
    writeFileSync(join(scratchDir(b.id), 'x.txt'), 'x')
    expect((await deleteThread(b.id)).trashedFolder).toBeNull()
    expect(existsSync(join(scratchDir(b.id), 'x.txt'))).toBe(true)
  })

  it('locked while the chat lives on another device; a running one only goes when stopping was confirmed', async () => {
    const repo = getRepo()
    const inbox = ensureInbox()
    const running = repo.createThread({ projectId: inbox.id, title: 'Läuft', harness: 'claude-code', status: 'running' })
    expect(await deletePreview(running.id)).toEqual({ running: true, unappliedFiles: 0 })
    await expect(deleteThread(running.id)).rejects.toThrow(/arbeitet gerade/)
    expect(repo.getThread(running.id)).not.toBeNull()
    await deleteThread(running.id, { stop: true })
    expect(repo.getThread(running.id)).toBeNull()

    const away = repo.createThread({ projectId: inbox.id, title: 'Weg', harness: 'claude-code', status: 'review' })
    repo.db.prepare('UPDATE threads SET locked_by_device = ? WHERE id = ?').run('MacBook', away.id)
    expect(deleteBlocker(away.id)).toMatch(/MacBook/)
    await expect(deletePreview(away.id)).rejects.toThrow(/MacBook/)
    await expect(deleteThread(away.id, { stop: true, discardChanges: true })).rejects.toThrow(/MacBook/)
  })

  it('own worktree: open changes only go when that was confirmed, applied ones without it; the project folder stays as it is', async () => {
    const repo = getRepo()
    const dir = tmp('td-repo-')
    const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
    g(dir, 'init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'a.txt'), 'alt\n')
    g(dir, 'add', '-A')
    g(dir, 'commit', '-q', '-m', 'init')
    const p = repo.createProject({ name: 'P', path: dir })
    const make = async (title: string) => {
      const th = repo.createThread({ projectId: p.id, title, harness: 'claude-code', status: 'review' })
      const wd = await prepareWorkdir({ projectPath: dir, dataDir: getCtx().dataDir, projectId: p.id, threadId: th.id, title, location: 'local' })
      expect(wd.kind).toBe('worktree')
      repo.updateThread(th.id, { worktreePath: wd.path, branch: wd.branch })
      return { id: th.id, path: wd.path, branch: wd.branch! }
    }

    const open = await make('Offen')
    writeFileSync(join(open.path, 'a.txt'), 'neu\n')
    writeFileSync(join(open.path, 'b.txt'), 'dazu\n')
    expect(await deletePreview(open.id)).toEqual({ running: false, unappliedFiles: 2 })
    await expect(deleteThread(open.id)).rejects.toThrow(/noch nicht im Projekt/)
    expect(readFileSync(join(open.path, 'a.txt'), 'utf8')).toBe('neu\n')
    const messages = repo.listMessages(p.id, null).length
    await deleteThread(open.id, { discardChanges: true })
    expect(repo.getThread(open.id)).toBeNull()
    expect(existsSync(open.path)).toBe(false)
    expect(g(dir, 'branch', '--list', open.branch).trim()).toBe('')
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('alt\n')
    // No status line about a thread that no longer exists
    expect(repo.listMessages(p.id, null).length).toBe(messages)

    // Applied as a squash: nothing left to lose
    const applied = await make('Übernommen')
    writeFileSync(join(applied.path, 'a.txt'), 'neu\n')
    g(applied.path, 'commit', '-q', '-am', 'Thread')
    writeFileSync(join(dir, 'a.txt'), 'neu\n')
    g(dir, 'commit', '-q', '-am', 'Squash')
    expect(await deletePreview(applied.id)).toEqual({ running: false, unappliedFiles: 0 })
    await deleteThread(applied.id)
    expect(existsSync(applied.path)).toBe(false)

    // Project folder gone: unknown, so only with confirmation
    const orphan = await make('Verwaist')
    repo.db.prepare('UPDATE projects SET path = ? WHERE id = ?').run(join(dir, 'weg'), p.id)
    expect(await deletePreview(orphan.id)).toEqual({ running: false, unappliedFiles: null })
    await expect(deleteThread(orphan.id)).rejects.toThrow()
    await deleteThread(orphan.id, { discardChanges: true })
    expect(repo.getThread(orphan.id)).toBeNull()
  })

  it('sync does not recreate a deleted thread and its messages', async () => {
    const repo = getRepo()
    const inbox = ensureInbox()
    const t = repo.createThread({ projectId: inbox.id, title: 'Weg damit', harness: 'claude-code', status: 'review' })
    repo.addMessage({ projectId: inbox.id, threadId: t.id, role: 'user', content: 'Geheim' })
    // Version as another device still has it in its log
    const recs = collectProject(repo, inbox.id).filter((r) => r.t !== 'project')
    expect(recs.length).toBe(2)
    await deleteThread(t.id)
    for (const r of recs) expect(applyRecord(repo, getCtx().dataDir, r)).toMatchObject({ changed: false })
    expect(repo.getThread(t.id)).toBeNull()
    expect(repo.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE thread_id = ?').get(t.id)).toEqual({ n: 0 })
  })

  it('deleting an own message: only role user, others stay, sync does not recreate it', () => {
    const repo = getRepo()
    const inbox = ensureInbox()
    const t = repo.createThread({ projectId: inbox.id, title: 'Chat', harness: 'claude-code', status: 'review' })
    const mine = repo.addMessage({ projectId: inbox.id, threadId: t.id, role: 'user', content: 'Bitte löschen' })
    const answer = repo.addMessage({ projectId: inbox.id, threadId: t.id, role: 'thread', content: 'Antwort' })
    const recs = collectProject(repo, inbox.id).filter((r) => r.t === 'message')
    expect(() => deleteUserMessage(answer.id)).toThrow(/eigenen Nachrichten/)
    deleteUserMessage(mine.id)
    expect(repo.getMessage(mine.id)).toBeNull()
    expect(repo.listMessages(inbox.id, t.id).map((m) => m.content)).toEqual(['Antwort'])
    for (const r of recs) applyRecord(repo, getCtx().dataDir, r)
    expect(repo.getMessage(mine.id)).toBeNull()
    // On another device: locked
    const other = repo.addMessage({ projectId: inbox.id, threadId: t.id, role: 'user', content: 'Zwei' })
    repo.db.prepare('UPDATE threads SET locked_by_device = ? WHERE id = ?').run('MacBook', t.id)
    expect(() => deleteUserMessage(other.id)).toThrow()
    expect(repo.getMessage(other.id)).not.toBeNull()
  })

  it('editing an own message: only the text changes, attachments and tasks stay, hint goes along once', () => {
    const repo = getRepo()
    const inbox = ensureInbox()
    const t = repo.createThread({ projectId: inbox.id, title: 'Chat', harness: 'claude-code', status: 'review' })
    const content = joinAttachments(joinTags('Alter Text', [{ kind: 'create', label: 'Design', id: 'd1', instruction: 'Mach ein Design' }]), [{ kind: 'image', path: '/tmp/bild.png' }])
    const m = repo.addMessage({ projectId: inbox.id, threadId: t.id, role: 'user', content })
    const answer = repo.addMessage({ projectId: inbox.id, threadId: t.id, role: 'thread', content: 'Antwort' })
    expect(() => editUserMessage(answer.id, 'x')).toThrow(/eigenen Nachrichten/)
    expect(() => editUserMessage(m.id, '   ')).toThrow(/leer/)
    editUserMessage(m.id, 'Zwischenstand')
    const next = editUserMessage(m.id, 'Neuer Text')
    expect(visibleText(next.content)).toBe('Neuer Text')
    expect(next.content).toContain('/tmp/bild.png')
    expect(next.content).toContain('Mach ein Design')
    const hints = takeReactionHints(inbox.id, t.id)
    expect(hints).toEqual([expect.stringContaining('"Alter Text" to "Neuer Text"')])
    expect(takeReactionHints(inbox.id, t.id)).toEqual([])
  })
})
