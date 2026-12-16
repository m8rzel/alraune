// ThreadManager-Ablauf mit einem Fake-Adapter: Events → Nachrichten, Status, Checkliste, Warteschlange, Wechsel, Stopp.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { UiEvent } from '@shared/types'
import { addUiSink, internal } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { onThreadAttention, type ThreadAttention } from '../src/main/threads/events'
import {
  recoverCrashedThreads,
  resumeThread,
  runningThreadIds,
  sendToThread,
  startThread,
  stopThread,
  threadsPausedForHandoff,
  waitForThreadIdle
} from '../src/main/threads/manager'

/** Fake: spielt je Lauf ein Skript ab; ein Skript ohne 'exit' bleibt offen, bis stop() kommt. */
class FakeAdapter implements HarnessAdapter {
  inputs: HarnessRunInput[] = []
  scripts: HarnessEvent[][] = []
  constructor(readonly id: HarnessAdapter['id']) {}
  async detect() {
    return { id: this.id, label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected' as const, detail: null, models: [] }
  }
  start(input: HarnessRunInput): HarnessRun {
    this.inputs.push(input)
    const script = this.scripts.shift() ?? [{ type: 'result', text: 'ok' }, { type: 'exit', code: 0 }]
    const q = new AsyncQueue<HarnessEvent>()
    void (async () => {
      for (const e of script) {
        await new Promise((r) => setTimeout(r, 2))
        q.push(e)
      }
      if (script.some((e) => e.type === 'exit')) q.close()
    })()
    return {
      events: q,
      stop: async () => {
        q.push({ type: 'exit', code: null })
        q.close()
      }
    }
  }
}

function gitProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-mgr-repo-'))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  writeFileSync(join(dir, 'README.md'), '# Test\n')
  execFileSync('git', ['add', '.'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir })
  return dir
}

let claude: FakeAdapter
let codex: FakeAdapter
let ui: UiEvent[]
let attention: ThreadAttention[]
let offs: Array<() => void>
let finished: Array<{ projectId: string; threadId: string; status: string; summary?: string }>

beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-mgr-')), deviceName: 'test' })
  claude = new FakeAdapter('claude-code')
  codex = new FakeAdapter('codex')
  setAdapterForTests('claude-code', claude)
  setAdapterForTests('codex', codex)
  ui = []
  attention = []
  finished = []
  const onFin = (e: (typeof finished)[number]) => finished.push(e)
  internal.on('thread.finished', onFin)
  offs = [addUiSink((e) => ui.push(e)), onThreadAttention((a) => attention.push(a)), () => internal.off('thread.finished', onFin)]
})
afterEach(() => {
  offs.forEach((o) => o())
  setAdapterForTests('claude-code', null)
  setAdapterForTests('codex', null)
})

describe('ThreadManager', () => {
  it('startet: Routing-Statuszeile, Worktree, Events → Nachrichten, Checkliste, Status review, Zusammenfassung im Projekt-Chat', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: gitProject() })
    claude.scripts.push([
      { type: 'session', sessionId: 'sess-1' },
      { type: 'text', text: 'Ich ', partial: true },
      { type: 'text', text: 'fange an.', partial: true },
      { type: 'text', text: 'Ich fange an.' },
      { type: 'tool_use', id: 't1', name: 'TodoWrite', input: { todos: [{ content: 'Datei anlegen', status: 'in_progress' }, { content: 'Antworten', status: 'pending' }] }, summary: 'Checkliste' },
      { type: 'tool_result', id: 't1', output: 'ok' },
      { type: 'tool_use', id: 't2', name: 'Write', input: { file_path: 'hallo.txt', content: 'Hallo' }, summary: 'Schreibt hallo.txt' },
      { type: 'file_changed', path: 'hallo.txt' },
      { type: 'tool_result', id: 't2', output: 'File created' },
      { type: 'text', text: 'fertig' },
      { type: 'result', text: 'fertig', costUsd: 0.01 },
      { type: 'exit', code: 0 }
    ])
    const t = await startThread({ projectId: p.id, title: 'Hallo-Datei', prompt: 'Lege hallo.txt an', startedBy: 'user' })
    expect(t.harness).toBe('claude-code')
    expect(t.worktreePath).toContain(join('worktrees', p.id, t.id))
    expect(t.branch).toMatch(/^leitstand\/hallo-datei-/)
    await waitForThreadIdle(t.id)

    const done = repo.getThread(t.id)!
    expect(done).toMatchObject({ status: 'review', sessionId: 'sess-1', unread: true, stepText: 'Fertig – Review bereit' })
    const msgs = repo.listMessages(p.id, t.id)
    expect(msgs[0]).toMatchObject({ role: 'system', kind: 'status', meta: { routing: true } })
    expect(msgs[0].content).toMatch(/^Claude Code gewählt/)
    expect(msgs.find((m) => m.kind === 'text' && m.role === 'user')?.content).toBe('Lege hallo.txt an')
    expect(msgs.some((m) => m.kind === 'status' && m.content.includes('Eigener Worktree'))).toBe(true)
    const texts = msgs.filter((m) => m.role === 'thread' && m.kind === 'text').map((m) => m.content)
    expect(texts).toEqual(['Ich fange an.', 'fertig'])
    expect(msgs.filter((m) => m.kind === 'tool_use').map((m) => m.content)).toEqual(['Schreibt hallo.txt'])
    expect(msgs.filter((m) => m.kind === 'tool_result').map((m) => m.content)).toEqual(['File created'])
    expect(repo.getChecklist(t.id).map((c) => [c.text, c.state])).toEqual([
      ['Datei anlegen', 'doing'],
      ['Antworten', 'todo']
    ])
    // Live-Text: einmal created (leer), dann Deltas mit den neuen Stücken
    const deltas = ui.filter((e) => e.type === 'message.delta').map((e) => (e as any).text)
    expect(deltas).toEqual(['Ich ', 'fange an.'])
    expect(ui.some((e) => e.type === 'checklist.updated')).toBe(true)
    // Projekt-Chat: thread_card + Zusammenfassung
    const chat = repo.listMessages(p.id, null)
    expect(chat.map((m) => m.kind)).toEqual(['thread_card', 'text'])
    expect(chat[1]).toMatchObject({ role: 'thread', meta: { threadId: t.id, threadTitle: 'Hallo-Datei' } })
    expect(chat[1].content).toContain('fertig')
    expect(attention.map((a) => a.kind)).toEqual(['finished'])
    expect(finished).toEqual([{ projectId: p.id, threadId: t.id, status: 'review', summary: 'fertig' }])
    expect(repo.listMessages(p.id, null)[0].meta).toMatchObject({ threadId: t.id, harness: 'claude-code' })
    // System-Kontext enthält Projekt und Thread-Regeln
    expect(claude.inputs[0].systemContext).toContain('# Projekt: Demo')
    expect(claude.inputs[0].systemContext).toContain('Regeln für diesen Thread')
    expect(claude.inputs[0].location.cwd).toBe(t.worktreePath)
    expect(claude.inputs[0].resumeSessionId).toBeNull()
  })

  it('Folge-Nachricht setzt die Sitzung fort; während eines Laufs landet sie in der Warteschlange', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push(
      [{ type: 'session', sessionId: 'sess-a' }, { type: 'text', text: 'eins' }, { type: 'result', text: 'eins' }, { type: 'exit', code: 0 }],
      [{ type: 'text', text: 'zwei' }, { type: 'result', text: 'zwei' }, { type: 'exit', code: 0 }]
    )
    const t = await startThread({ projectId: p.id, title: 'Q', prompt: 'los', startedBy: 'coordinator' })
    expect(repo.getThread(t.id)!.worktreePath).toBe(p.path) // kein Git → Projektordner
    await sendToThread(t.id, 'und weiter') // läuft noch → Warteschlange
    await waitForThreadIdle(t.id)
    expect(claude.inputs).toHaveLength(2)
    expect(claude.inputs[1]).toMatchObject({ prompt: 'und weiter', resumeSessionId: 'sess-a' })
    expect(repo.getThread(t.id)!.status).toBe('review')
    // coordinator-Start: keine thread_card, aber Zusammenfassung
    expect(repo.listMessages(p.id, null).map((m) => m.kind)).toEqual(['text'])
    expect(repo.listMessages(p.id, t.id).find((m) => m.content === 'los')?.role).toBe('coordinator')
  })

  it('Fehler → failed; Harness-Wechsel startet neue Sitzung mit Verlauf', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-x' }, { type: 'error', message: 'kaputt' }, { type: 'exit', code: 1 }])
    const t = await startThread({ projectId: p.id, title: 'F', prompt: 'mach was' })
    await waitForThreadIdle(t.id)
    expect(repo.getThread(t.id)!.status).toBe('failed')
    expect(attention.at(-1)?.kind).toBe('failed')
    expect(repo.listMessages(p.id, t.id).some((m) => m.kind === 'error' && m.content === 'kaputt')).toBe(true)

    codex.scripts.push([{ type: 'session', sessionId: 'cx-1' }, { type: 'text', text: 'Codex hier' }, { type: 'result', text: 'Codex hier' }, { type: 'exit', code: 0 }])
    await sendToThread(t.id, 'versuch du es', { harness: 'codex', switchMode: 'once' })
    await waitForThreadIdle(t.id)
    const after = repo.getThread(t.id)!
    expect(after).toMatchObject({ harness: 'codex', sessionId: 'cx-1', status: 'review' })
    expect(codex.inputs[0].resumeSessionId).toBeNull()
    expect(codex.inputs[0].systemContext).toContain('Bisheriger Verlauf')
    expect(codex.inputs[0].systemContext).toContain('mach was')
    expect(repo.listMessages(p.id, t.id).some((m) => m.kind === 'status' && m.content.includes('Wechsel von Claude Code zu Codex'))).toBe(true)
  })

  it('Stopp für Gerätewechsel und Fortsetzen; Absturz-Aufräumen', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-h' }, { type: 'text', text: 'arbeite …', partial: true }]) // bleibt offen
    const t = await startThread({ projectId: p.id, title: 'H', prompt: 'lange Aufgabe' })
    await new Promise((r) => setTimeout(r, 30))
    expect(runningThreadIds(p.id)).toEqual([t.id])
    await stopThread(t.id, { forHandoff: true })
    expect(runningThreadIds(p.id)).toEqual([])
    expect(repo.getThread(t.id)).toMatchObject({ status: 'stopped', sessionId: 'sess-h' })
    expect(threadsPausedForHandoff(p.id)).toEqual([t.id])
    expect(attention).toHaveLength(0) // Stopp ist kein „fertig“
    expect(finished.map((f) => f.status)).toEqual(['stopped'])

    await resumeThread(t.id)
    await waitForThreadIdle(t.id)
    expect(claude.inputs[1]).toMatchObject({ resumeSessionId: 'sess-h', prompt: 'Mach dort weiter, wo du aufgehört hast.' })
    expect(threadsPausedForHandoff(p.id)).toEqual([])
    expect(repo.getThread(t.id)!.status).toBe('review')

    const crashed = repo.createThread({ projectId: p.id, title: 'C', harness: 'claude-code', status: 'running' })
    expect(recoverCrashedThreads()).toBe(1)
    expect(repo.getThread(crashed.id)!.status).toBe('stopped')
  })
})
