// Chat/Thread löschen: Daten weg, Artefakt bleibt, Chat-Ordner in den Papierkorb, Sperren, kein Wiederauferstehen per Abgleich.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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
import { deleteBlocker, deleteThread } from '../src/main/threads/delete-thread'
import { ensureInbox, scratchDir } from '../src/main/threads/inbox'
import { prepareWorkdir } from '../src/main/threads/worktree'

const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH || tmpdir()
mkdirSync(SCRATCH, { recursive: true })
const tmp = (p: string) => mkdtempSync(join(SCRATCH, p))

beforeEach(() => {
  initContext({ dataDir: tmp('td-data-'), deviceName: 'test' })
})

describe('Thread löschen', () => {
  it('Chat ohne Projekt: Nachrichten, Karten, Ereignisse weg; Artefakt bleibt; Ordner geht in den Papierkorb', async () => {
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
    // Andere Chats bleiben unberührt
    expect(repo.getThread(other.id)).not.toBeNull()
    expect(repo.listMessages(inbox.id, other.id).map((m) => m.content)).toEqual(['Andere'])
  })

  it('leerer Chat-Ordner zählt nicht als Dateien im Papierkorb; ohne trash bleibt der Ordner liegen', async () => {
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

  it('gesperrt, solange der Chat läuft, auf einem anderen Gerät liegt oder einen eigenen Worktree hat', async () => {
    const repo = getRepo()
    const inbox = ensureInbox()
    const running = repo.createThread({ projectId: inbox.id, title: 'Läuft', harness: 'claude-code', status: 'running' })
    expect(deleteBlocker(running.id)).toMatch(/arbeitet gerade/)
    await expect(deleteThread(running.id)).rejects.toThrow(/arbeitet gerade/)
    expect(repo.getThread(running.id)).not.toBeNull()

    const away = repo.createThread({ projectId: inbox.id, title: 'Weg', harness: 'claude-code', status: 'review' })
    repo.db.prepare('UPDATE threads SET locked_by_device = ? WHERE id = ?').run('MacBook', away.id)
    expect(deleteBlocker(away.id)).toMatch(/MacBook/)

    const dir = tmp('td-repo-')
    const g = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })
    g('init', '-q', '-b', 'main')
    g('-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'init')
    const p = repo.createProject({ name: 'P', path: dir })
    const wt = repo.createThread({ projectId: p.id, title: 'Mit Worktree', harness: 'claude-code', status: 'review' })
    const wd = await prepareWorkdir({ projectPath: dir, dataDir: getCtx().dataDir, projectId: p.id, threadId: wt.id, title: 'Mit Worktree', location: 'local' })
    expect(wd.kind).toBe('worktree')
    expect(deleteBlocker(wt.id)).toMatch(/Worktree/)
    // Projekt-Thread ohne eigenen Worktree lässt sich löschen
    const plain = repo.createThread({ projectId: p.id, title: 'Ohne', harness: 'claude-code', status: 'done' })
    expect(deleteBlocker(plain.id)).toBeNull()
  })

  it('Abgleich legt einen gelöschten Thread und seine Nachrichten nicht neu an', async () => {
    const repo = getRepo()
    const inbox = ensureInbox()
    const t = repo.createThread({ projectId: inbox.id, title: 'Weg damit', harness: 'claude-code', status: 'review' })
    repo.addMessage({ projectId: inbox.id, threadId: t.id, role: 'user', content: 'Geheim' })
    // Fassung, wie sie ein anderes Gerät noch im Log hat
    const recs = collectProject(repo, inbox.id).filter((r) => r.t !== 'project')
    expect(recs.length).toBe(2)
    await deleteThread(t.id)
    for (const r of recs) expect(applyRecord(repo, getCtx().dataDir, r)).toMatchObject({ changed: false })
    expect(repo.getThread(t.id)).toBeNull()
    expect(repo.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE thread_id = ?').get(t.id)).toEqual({ n: 0 })
  })

  it('eigene Nachricht löschen: nur role user, andere bleiben, Abgleich legt sie nicht neu an', () => {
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
    // Auf einem anderen Gerät: gesperrt
    const other = repo.addMessage({ projectId: inbox.id, threadId: t.id, role: 'user', content: 'Zwei' })
    repo.db.prepare('UPDATE threads SET locked_by_device = ? WHERE id = ?').run('MacBook', t.id)
    expect(() => deleteUserMessage(other.id)).toThrow()
    expect(repo.getMessage(other.id)).not.toBeNull()
  })

  it('eigene Nachricht bearbeiten: nur der Text ändert sich, Anhänge und Aufträge bleiben, Hinweis geht einmal mit', () => {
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
    expect(hints).toEqual([expect.stringContaining('„Alter Text“ nachträglich geändert in „Neuer Text“')])
    expect(takeReactionHints(inbox.id, t.id)).toEqual([])
  })
})
