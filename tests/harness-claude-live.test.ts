// Echter Kurztest gegen die installierte Claude-Code-CLI. Läuft nur mit LEITSTAND_LIVE=1 und LEITSTAND_ALLOW_REAL_HARNESS=1:
//   LEITSTAND_LIVE=1 LEITSTAND_ALLOW_REAL_HARNESS=1 npm test -- tests/harness-claude-live.test.ts
// Legt ein Temp-Git-Repo an, lässt Claude hallo.txt schreiben und gibt alle Events aus.
// Ohne MCP-Server, deshalb --permission-mode acceptEdits für die Schreibrechte.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ClaudeCodeAdapter } from '../src/main/harness/claude-code'
import type { HarnessEvent } from '../src/main/harness/types'
import { getRepo, initContext } from '../src/main/context'
import { startThread, waitForThreadIdle } from '../src/main/threads/manager'

describe.skipIf(!process.env.LEITSTAND_LIVE || process.env.LEITSTAND_ALLOW_REAL_HARNESS !== '1')('Claude Code live', () => {
  it('legt hallo.txt an und antwortet mit fertig', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-live-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    writeFileSync(join(dir, 'README.md'), '# Test\n')
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir })

    const adapter = new ClaudeCodeAdapter({ extraArgs: ['--permission-mode', 'acceptEdits'] })
    const info = await adapter.detect()
    console.log('[live] detect:', JSON.stringify(info))
    const run = adapter.start({
      threadId: 'thr_live',
      projectId: 'prj_live',
      location: { kind: 'local', cwd: dir },
      prompt: 'Lege die Datei hallo.txt mit dem Inhalt Hallo an und antworte mit fertig',
      systemContext: 'Du bist ein Test-Thread im Leitstand. Antworte knapp auf Deutsch.',
      mcp: { url: '', token: '' },
      model: process.env.LEITSTAND_LIVE_MODEL || 'haiku'
    })
    const events: HarnessEvent[] = []
    let partials = 0
    for await (const e of run.events) {
      events.push(e)
      if (e.type === 'text' && e.partial) {
        partials++
        continue
      }
      console.log('[live] event:', JSON.stringify(e).slice(0, 300))
    }
    console.log(`[live] ${partials} Teil-Text-Events`)
    const file = join(dir, 'hallo.txt')
    console.log('[live] hallo.txt:', existsSync(file) ? JSON.stringify(readFileSync(file, 'utf8')) : 'fehlt')
    expect(events.some((e) => e.type === 'session')).toBe(true)
    expect(events.some((e) => e.type === 'result' && !e.isError)).toBe(true)
    expect(existsSync(file)).toBe(true)
  }, 180000)

  it('ganzer Thread über den ThreadManager (Worktree, Nachrichten, Status)', async () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'leitstand-live-mgr-'))
    execFileSync('git', ['init', '-q'], { cwd: repoDir })
    writeFileSync(join(repoDir, 'README.md'), '# Test\n')
    execFileSync('git', ['add', '.'], { cwd: repoDir })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: repoDir })
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-live-data-')), deviceName: 'test' })
    const repo = getRepo()
    const p = repo.createProject({ name: 'Live', path: repoDir })
    const t = await startThread({ projectId: p.id, title: 'Hallo-Datei', prompt: 'Lege die Datei hallo.txt mit dem Inhalt Hallo an und antworte mit fertig', model: process.env.LEITSTAND_LIVE_MODEL || 'haiku' })
    await waitForThreadIdle(t.id)
    const done = repo.getThread(t.id)!
    console.log('[live-mgr] thread:', JSON.stringify({ status: done.status, branch: done.branch, worktree: done.worktreePath, sessionId: done.sessionId, stepText: done.stepText }))
    for (const m of repo.listMessages(p.id, t.id)) console.log(`[live-mgr] ${m.role}/${m.kind}: ${m.content.slice(0, 160).replace(/\n/g, ' ')}`)
    for (const m of repo.listMessages(p.id, null)) console.log(`[live-mgr] Projekt-Chat ${m.role}/${m.kind}: ${m.content.slice(0, 160).replace(/\n/g, ' ')}`)
    expect(done.status).toBe('review')
    expect(existsSync(join(done.worktreePath!, 'hallo.txt'))).toBe(true)
  }, 180000)
})
