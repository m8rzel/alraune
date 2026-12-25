import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../src/main/db/db'
import { Repo } from '../src/main/db/repo'

function freshRepo(): Repo {
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-test-'))
  return new Repo(openDatabase(join(dir, 'test.db')))
}

describe('data model', () => {
  it('creates a project with goal and memory', () => {
    const repo = freshRepo()
    const p = repo.createProject({ name: 'Demo', path: '/tmp' })
    const docs = repo.listDocs(p.id)
    expect(docs.map((d) => d.kind).sort()).toEqual(['goal', 'memory'])
    expect(repo.listProjects()).toHaveLength(1)
  })

  it('versions memory documents', () => {
    const repo = freshRepo()
    const p = repo.createProject({ name: 'Demo', path: '/tmp' })
    const goal = repo.getDocBySlug(p.id, 'zielbild')!
    repo.saveDoc(goal.id, '# Neu', 'user')
    repo.saveDoc(goal.id, '# Neu', 'user') // unchanged → no new version
    repo.saveDoc(goal.id, '# Neuer', 'coordinator')
    expect(repo.getDoc(goal.id)!.version).toBe(3)
    expect(repo.listVersions(goal.id).map((v) => v.version)).toEqual([3, 2, 1])
  })

  it('threads, messages, checklist, decisions', () => {
    const repo = freshRepo()
    const p = repo.createProject({ name: 'Demo', path: '/tmp' })
    const t = repo.createThread({ projectId: p.id, title: 'Bug fixen', harness: 'claude-code' })
    expect(t.status).toBe('queued')
    repo.updateThread(t.id, { status: 'running', sessionId: 'abc', unread: true })
    expect(repo.getThread(t.id)).toMatchObject({ status: 'running', sessionId: 'abc', unread: true })
    repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', content: 'hallo', meta: { a: 1 } })
    repo.addMessage({ projectId: p.id, role: 'user', content: 'chat' })
    expect(repo.listMessages(p.id, t.id)).toHaveLength(1)
    expect(repo.listMessages(p.id, null)[0].content).toBe('chat')
    repo.setChecklist(t.id, [{ text: 'a', state: 'done' }, { text: 'b', state: 'doing' }])
    repo.setChecklist(t.id, [{ text: 'a', state: 'done' }, { text: 'b', state: 'done' }, { text: 'c', state: 'todo' }])
    expect(repo.getChecklist(t.id).map((c) => c.text)).toEqual(['a', 'b', 'c'])
    const d = repo.createDecision({ projectId: p.id, threadId: t.id, question: 'Welche DB?', options: [{ id: 'pg', label: 'Postgres', recommended: true }] })
    expect(repo.listDecisions(p.id, true)).toHaveLength(1)
    repo.answerDecision(d.id, 'pg')
    expect(repo.listDecisions(p.id, true)).toHaveLength(0)
  })

  it('a long history keeps its newest messages', () => {
    const repo = freshRepo()
    const p = repo.createProject({ name: 'Demo', path: '/tmp' })
    const t = repo.createThread({ projectId: p.id, title: 'Lang', harness: 'claude-code' })
    for (let i = 1; i <= 510; i++) for (const threadId of [null, t.id]) repo.addMessage({ projectId: p.id, threadId, role: 'user', content: `n${i}` })
    for (const threadId of [null, t.id]) {
      const list = repo.listMessages(p.id, threadId).map((m) => m.content)
      expect(list).toHaveLength(500)
      expect([list[0], list.at(-1)]).toEqual(['n11', 'n510'])
    }
  })

  it('routing rules with counters and validity', () => {
    const repo = freshRepo()
    const p = repo.createProject({ name: 'Demo', path: '/tmp' })
    const g = repo.saveRule({ taskKind: 'research', harness: 'gemini', fallback: ['claude-code'] })
    const r = repo.saveRule({ projectId: p.id, taskKind: 'code', harness: 'codex', source: 'detected' })
    expect(r.confidence).toBeCloseTo(0.7)
    expect(g.projectId).toBeNull()
    repo.bumpRuleApplied(g.id)
    repo.bumpRuleOverridden(r.id, -0.2)
    expect(repo.getRule(g.id)!.appliedCount).toBe(1)
    expect(repo.getRule(r.id)!.confidence).toBeCloseTo(0.5)
    expect(repo.listRules(p.id)).toHaveLength(2)
    expect(repo.listRules(null)).toHaveLength(1)
    const upd = repo.saveRule({ ...g, harness: 'claude-code' })
    expect(upd.harness).toBe('claude-code')
    expect(upd.fallback).toEqual(['claude-code'])
  })

  it('devices table', () => {
    const repo = freshRepo()
    repo.upsertDevice({ id: 'n1', name: 'Mac mini', hostname: 'mac-mini', tailscaleIp: '100.1.1.1', os: 'macOS', isSelf: false, online: true, leitstandRunning: false })
    repo.upsertDevice({ id: 'n1', name: 'Mac mini', hostname: 'mac-mini', tailscaleIp: '100.1.1.1', os: 'macOS', isSelf: false, online: false, leitstandRunning: false })
    expect(repo.listDevices()).toHaveLength(1)
    expect(repo.listDevices()[0].online).toBe(false)
  })
})

describe('reminders', () => {
  it('fires due reminders', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { initContext } = await import('../src/main/context')
    const { fireDueReminders } = await import('../src/main/threads/reminders')
    const ctx = initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-rem-')), deviceName: 'test' })
    const p = ctx.repo.createProject({ name: 'R', path: '/tmp' })
    const a = ctx.repo.createThread({ projectId: p.id, title: 'fällig', harness: 'claude-code' })
    const b = ctx.repo.createThread({ projectId: p.id, title: 'später', harness: 'claude-code' })
    ctx.repo.updateThread(a.id, { status: 'reminder', reminderAt: '2026-01-01T00:00:00Z' })
    ctx.repo.updateThread(b.id, { status: 'reminder', reminderAt: '2099-01-01T00:00:00Z' })
    const fired = fireDueReminders(new Date('2026-06-01T00:00:00Z'))
    expect(fired.map((t) => t.id)).toEqual([a.id])
    expect(ctx.repo.getThread(a.id)).toMatchObject({ status: 'needs_you', reminderAt: null, unread: true })
    expect(ctx.repo.getThread(b.id)!.status).toBe('reminder')
  })
})

describe('order "recent" = last real activity', () => {
  it('opening, renaming, pinning do not reorder; a new message and run status do', async () => {
    const repo = freshRepo()
    const p = repo.createProject({ name: 'Demo', path: '/tmp' })
    const q = repo.createProject({ name: 'Zweites', path: '/tmp' })
    const a = repo.createThread({ projectId: p.id, title: 'A', harness: 'claude-code' })
    await new Promise((r) => setTimeout(r, 5))
    const b = repo.createThread({ projectId: p.id, title: 'B', harness: 'claude-code' })
    const order = () => repo.listThreads(p.id).map((t) => t.title)
    expect(order()).toEqual(['B', 'A'])
    await new Promise((r) => setTimeout(r, 5))
    // Open chat (read), rename, reminder, model: stays
    repo.updateThread(a.id, { unread: false })
    repo.updateThread(a.id, { title: 'A2', reminderAt: null, model: 'haiku' })
    expect(order()).toEqual(['B', 'A2'])
    // same status is not activity
    repo.updateThread(a.id, { status: a.status })
    expect(order()).toEqual(['B', 'A2'])
    // new message: to the top
    repo.addMessage({ projectId: p.id, threadId: a.id, role: 'user', content: 'Neu' })
    expect(order()).toEqual(['A2', 'B'])
    await new Promise((r) => setTimeout(r, 5))
    // run status: to the top
    repo.updateThread(b.id, { status: 'running' })
    expect(order()).toEqual(['B', 'A2'])
    // Projects: pinning/renaming changes nothing, a message does
    const projOrder = () => repo.listProjects().map((x) => x.name)
    await new Promise((r) => setTimeout(r, 5))
    repo.addMessage({ projectId: q.id, threadId: null, role: 'user', content: 'hallo' })
    const before = projOrder()
    repo.updateProject(p.id, { name: 'Demo umbenannt' })
    expect(projOrder()).toEqual(before.map((n) => (n === 'Demo' ? 'Demo umbenannt' : n)))
    const updated = repo.getProject(p.id)!.updatedAt
    repo.updateProject(p.id, { pinned: true })
    repo.updateProject(p.id, { pinned: false })
    expect(repo.getProject(p.id)!.updatedAt).toBe(updated)
  })
})
