// What goes along when syncing a project and how it arrives (without network).
import { existsSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { applyRecord, cleanMeta, collectProject, recordKey } from '../src/main/sync/records'
import { makeDevice, tempRoot } from './handoff-fixture'

describe('sync records', () => {
  test('only what is released goes along, without paths', () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const p = a.repo.createProject({ name: 'Projekt S', path: root + '/geheim/ordner' })
    const t = a.repo.createThread({ projectId: p.id, title: 'Thread S', harness: 'claude-code' })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Hallo', meta: { harness: 'claude-code', cwd: '/Users/x/geheim' } })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', kind: 'result_files', content: '', meta: { root: '/Users/x' } })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', kind: 'tool_use', content: 'Bash', meta: { name: 'Bash', input: '{"command":"cat /Users/x/.ssh/id"}' } })
    const recs = collectProject(a.repo, p.id)
    const text = JSON.stringify(recs)
    expect(text).not.toContain('/geheim')
    expect(text).not.toContain('.ssh')
    expect(recs.filter((r) => r.t === 'message').map((r) => r.v.kind)).toEqual(['text', 'tool_use'])
    expect(recs.find((r) => r.t === 'project')).toBeTruthy()
    expect(cleanMeta('{"harness":"x","cwd":"/a"}')).toBe('{"harness":"x"}')
    expect(cleanMeta('kaputt')).toBe('{}')
  })

  test('arrives at the other device, without duplicates, a change arrives', () => {
    const root = tempRoot()
    const a = makeDevice(root, 'a')
    const b = makeDevice(root, 'b')
    const p = a.repo.createProject({ name: 'Projekt S', path: root + '/a-ordner' })
    const t = a.repo.createThread({ projectId: p.id, title: 'Thread S', harness: 'claude-code' })
    a.repo.addMessage({ projectId: p.id, threadId: t.id, role: 'user', content: 'Eins' })
    const recs = collectProject(a.repo, p.id)
    for (const r of recs) applyRecord(b.repo, b.dataDir, r)
    for (const r of recs) expect(applyRecord(b.repo, b.dataDir, r).changed).toBe(r.t === 'message' ? false : false)
    const bp = b.repo.db.prepare('SELECT name, path FROM projects WHERE id = ?').get(p.id) as { name: string; path: string }
    expect(bp.name).toBe('Projekt S')
    expect(bp.path.startsWith(b.dataDir)).toBe(true)
    expect(existsSync(bp.path)).toBe(true)
    expect(b.repo.db.prepare('SELECT COUNT(*) c FROM messages WHERE project_id = ?').get(p.id)).toEqual({ c: 1 })
    // Older state overwrites nothing
    const proj = recs.find((r) => r.t === 'project')!
    if (proj.t !== 'project') throw new Error()
    expect(applyRecord(b.repo, b.dataDir, proj).changed).toBe(false)
    expect(applyRecord(b.repo, b.dataDir, { t: 'project', v: { ...proj.v, name: 'Neu' } }).changed).toBe(true)
    expect((b.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(p.id) as { name: string }).name).toBe('Neu')
    // Message for an unknown thread is not created
    expect(applyRecord(b.repo, b.dataDir, { t: 'message', v: { id: 'm_x', project_id: p.id, thread_id: 'thr_fehlt', role: 'user', kind: 'text', content: 'x', meta: '{}', created_at: 'z' } }).changed).toBe(false)
    expect(recordKey(proj)).toContain(p.id)
  })
})
