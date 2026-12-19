// ThreadManager-Ablauf mit einem Fake-Adapter: Events → Nachrichten, Status, Checkliste, Warteschlange, Wechsel, Stopp.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HarnessId, HarnessInfo, UiEvent } from '@shared/types'
import { clearHarnessLimit, setHarnessInfoProvider } from '../src/main/routing/availability'
import { addUiSink, internal } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { answerDecision, createDecision, waitForDecision } from '../src/main/services/decisions'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { bridgeCwd } from '../src/main/hub/connector-proxy'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { onThreadAttention, type ThreadAttention } from '../src/main/threads/events'
import { reservedMcpThreadProject, setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { ensureInbox } from '../src/main/threads/inbox'
import { setOnlineProbe } from '../src/main/net/online'
import {
  prewarmNewChat,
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
  /** Queue des letzten Laufs: Tests können Events von außen nachschieben */
  queue: AsyncQueue<HarnessEvent> | null = null
  constructor(readonly id: HarnessAdapter['id']) {}
  async detect() {
    return { id: this.id, label: 'Fake', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected' as const, detail: null, models: [] }
  }
  start(input: HarnessRunInput): HarnessRun {
    this.inputs.push(input)
    const script = this.scripts.shift() ?? [{ type: 'result', text: 'ok' }, { type: 'exit', code: 0 }]
    const q = new AsyncQueue<HarnessEvent>()
    this.queue = q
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
    // Was das Write-Ereignis der Attrappe beschreibt, liegt auch wirklich im Worktree (sonst wäre es „nichts geändert“)
    writeFileSync(join(t.worktreePath!, 'hallo.txt'), 'Hallo')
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
    // abgeschlossene Stream-Nachricht gilt nicht mehr als „streaming“ (sonst bleibt der Schreib-Cursor stehen)
    expect(msgs.find((m) => m.content === 'Ich fange an.')?.meta).toMatchObject({ streaming: false, harness: 'claude-code' })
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
    // origin: direkt in der Oberfläche gestartet (keine eigene Rückmeldung des Koordinators)
    expect(finished).toEqual([{ projectId: p.id, threadId: t.id, status: 'review', summary: 'fertig', origin: 'user' }])
    expect(repo.listMessages(p.id, null)[0].meta).toMatchObject({ threadId: t.id, harness: 'claude-code' })
    // System-Kontext enthält Projekt und Thread-Regeln
    expect(claude.inputs[0].systemContext).toContain('# Projekt: Demo')
    expect(claude.inputs[0].systemContext).toContain('Regeln für diesen Thread')
    expect(claude.inputs[0].location.cwd).toBe(t.worktreePath)
    expect(claude.inputs[0].resumeSessionId).toBeNull()
  })

  it('nur gelesen (keine Änderung, kein Commit) → gleich „Erledigt“ statt „Review bereit“', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Nur lesen', path: gitProject() })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-r' }, { type: 'text', text: 'Zwei Funktionen.' }, { type: 'result', text: 'Zwei Funktionen.' }, { type: 'exit', code: 0 }])
    const t = await startThread({ projectId: p.id, title: 'Zählen', prompt: 'Wie viele Funktionen? Nichts ändern.', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    expect(repo.getThread(t.id)).toMatchObject({ status: 'done', stepText: 'Fertig – nichts geändert' })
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
    const t = await startThread({ projectId: p.id, title: 'F', prompt: 'mach was', model: 'haiku' })
    await waitForThreadIdle(t.id)
    expect(repo.getThread(t.id)!.status).toBe('failed')
    expect(repo.getThread(t.id)!.model).toBe('haiku')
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
    expect(after.model).toBeNull() // Codex: kein Claude-Modell übernehmen

    // Rückwechsel: Claude-Sitzung fortsetzen und das dort genutzte Modell wiederherstellen (nicht still Standard)
    claude.scripts.push([{ type: 'text', text: 'zurück' }, { type: 'result', text: 'zurück' }, { type: 'exit', code: 0 }])
    await sendToThread(t.id, 'und wieder du', { harness: 'claude-code', switchMode: 'once' })
    await waitForThreadIdle(t.id)
    expect(repo.getThread(t.id)).toMatchObject({ harness: 'claude-code', model: 'haiku', sessionId: 'sess-x' })
    expect(claude.inputs.at(-1)).toMatchObject({ model: 'haiku', resumeSessionId: 'sess-x' })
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
    const half = repo.addMessage({ projectId: p.id, threadId: crashed.id, role: 'thread', kind: 'text', content: 'Ich schrei', meta: { streaming: true } })
    const empty = repo.addMessage({ projectId: p.id, threadId: crashed.id, role: 'thread', kind: 'text', content: '', meta: { streaming: true } })
    expect(recoverCrashedThreads()).toBe(1)
    expect(repo.getThread(crashed.id)!.status).toBe('stopped')
    const after = repo.listMessages(p.id, crashed.id)
    expect(after.find((m) => m.id === half.id)).toMatchObject({ content: 'Ich schrei', meta: { streaming: false, interrupted: true } })
    expect(after.find((m) => m.id === empty.id)!.content).toContain('verloren')
  })

  it('Limit ohne Ausweich: nur eine Limit-Meldung, das Fehlerergebnis der CLI nicht zusätzlich', async () => {
    const repo = getRepo()
    // Nur Claude Code verfügbar: kein Ausweich (und nie eine echte CLI aus der Erkennung)
    const info = (id: HarnessId, status: HarnessInfo['status']): HarnessInfo => ({ id, label: id, installed: status !== 'not_installed', binaryPath: null, version: '1', loggedIn: status === 'connected', plan: null, status, detail: null, models: [] })
    setHarnessInfoProvider(() => [info('claude-code', 'connected'), info('codex', 'not_installed'), info('gemini', 'not_installed'), info('opencode', 'not_installed'), info('grok', 'not_installed')])
    offs.push(() => {
      setHarnessInfoProvider(null)
      clearHarnessLimit()
    })
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([
      { type: 'session', sessionId: 'sess-l' },
      { type: 'limit', message: 'Nutzungslimit von Claude Code erreicht', resetsAt: new Date(Date.now() + 3600_000).toISOString() },
      { type: 'limit', message: 'Claude AI usage limit reached' },
      { type: 'result', text: 'Claude AI usage limit reached', isError: true },
      { type: 'exit', code: 1 }
    ])
    const t = await startThread({ projectId: p.id, title: 'L', prompt: 'x', harness: 'claude-code' })
    await waitForThreadIdle(t.id)
    const errs = repo.listMessages(p.id, t.id).filter((m) => m.kind === 'error')
    expect(errs.map((m) => m.content)).toEqual(['Limit erreicht: Nutzungslimit von Claude Code erreicht'])
    expect(repo.getThread(t.id)!.stepText).toBe('Limit erreicht')
  })

  it('kein Netz: Wiederholungen als Schritt-Text, einmal erklärt; Fehler nur einmal', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([
      { type: 'session', sessionId: 'sess-n' },
      { type: 'retry', attempt: 1, maxRetries: 10 },
      { type: 'retry', attempt: 2, maxRetries: 10 },
      { type: 'error', message: 'API Error: Connection refused' },
      { type: 'result', text: 'API Error: Connection refused', isError: true },
      { type: 'exit', code: 1 }
    ])
    const t = await startThread({ projectId: p.id, title: 'N', prompt: 'x' })
    await waitForThreadIdle(t.id)
    const msgs = repo.listMessages(p.id, t.id)
    expect(msgs.filter((m) => m.meta.retry === true)).toHaveLength(1)
    expect(msgs.filter((m) => m.content === 'API Error: Connection refused')).toHaveLength(1)
    expect(ui.some((e) => e.type === 'thread.updated')).toBe(true)
    expect(repo.getThread(t.id)!.status).toBe('failed')
  })

  it('Rechner offline: Fehler nennt die Ursache vorn, Schritt-Text sagt „Keine Internetverbindung“', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([
      { type: 'session', sessionId: 'sess-o' },
      { type: 'retry', attempt: 1, maxRetries: 3 },
      { type: 'error', message: 'API Error: getaddrinfo ENOTFOUND' },
      { type: 'exit', code: 1 }
    ])
    setOnlineProbe(() => false)
    try {
      const t = await startThread({ projectId: p.id, title: 'O', prompt: 'x' })
      await waitForThreadIdle(t.id)
      const msgs = repo.listMessages(p.id, t.id)
      expect(msgs.find((m) => m.meta.retry === true)?.content).toMatch(/^Keine Internetverbindung/)
      const err = msgs.find((m) => m.kind === 'error')!
      expect(err.content).toMatch(/^Keine Internetverbindung – Claude Code erreicht seinen Anbieter nicht/)
      expect(err.content).toContain('API Error: getaddrinfo ENOTFOUND')
      expect(err.meta.offline).toBe(true)
    } finally {
      setOnlineProbe(null)
    }
  })

  it('offene Karten werden abgebrochen, wenn kein Lauf mehr auf sie wartet (Stopp, Absturz)', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-k' }, { type: 'text', text: 'warte …', partial: true }]) // bleibt offen
    const t = await startThread({ projectId: p.id, title: 'K', prompt: 'Aufgabe' })
    await new Promise((r) => setTimeout(r, 30))
    const d = createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Darf ich?', options: [{ id: 'o1', label: 'Erlauben' }] })
    const waiting = waitForDecision(d.id)
    await stopThread(t.id)
    expect(repo.getDecision(d.id)!.status).toBe('cancelled')
    await expect(waiting).resolves.toBe('') // Wartende hängen nicht
    expect(repo.getThread(t.id)!.status).toBe('stopped')

    // Absturz: needs_you mit offener Karte → gestoppt; needs_you ohne Karte (Frage im Text) bleibt
    const withCard = repo.createThread({ projectId: p.id, title: 'W', harness: 'claude-code', status: 'running' })
    const d2 = createDecision({ projectId: p.id, threadId: withCard.id, kind: 'permission', question: 'Darf ich?', options: [{ id: 'o1', label: 'Erlauben' }] })
    const asked = repo.createThread({ projectId: p.id, title: 'F', harness: 'claude-code', status: 'needs_you' })
    expect(repo.getThread(withCard.id)!.status).toBe('needs_you')
    expect(recoverCrashedThreads()).toBe(1)
    expect(repo.getThread(withCard.id)!.status).toBe('stopped')
    expect(repo.getDecision(d2.id)!.status).toBe('cancelled')
    expect(repo.getThread(asked.id)!.status).toBe('needs_you')
    // verwaiste Karte an einem schon gestoppten Thread (z. B. aus einem älteren Stand) wird beim Start ebenfalls geschlossen
    const old = createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Alt?', options: [{ id: 'o1', label: 'Erlauben' }] })
    repo.updateThread(t.id, { status: 'stopped' })
    expect(recoverCrashedThreads()).toBe(0)
    expect(repo.getDecision(old.id)!.status).toBe('cancelled')
    expect(repo.getThread(t.id)!.status).toBe('stopped')
  })

  it('abgebrochene Karte lässt sich nicht nachträglich beantworten', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-c' }])
    const t = await startThread({ projectId: p.id, title: 'C', prompt: 'x' })
    await new Promise((r) => setTimeout(r, 20))
    const d = createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Darf ich?', options: [{ id: 'o1', label: 'Erlauben' }] })
    await stopThread(t.id)
    const after = answerDecision(d.id, 'o1')
    expect(after.status).toBe('cancelled')
    expect(repo.getDecision(d.id)).toMatchObject({ status: 'cancelled', answer: '' })
    expect(repo.listEvents({ type: 'decision.answered', limit: 10 })).toHaveLength(0)
    expect(repo.getThread(t.id)!.status).toBe('stopped')
  })

  it('Lauf endet mit offener Karte → Karte zu, Thread nicht mehr auf „wartet auf dich“', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-o' }])
    const t = await startThread({ projectId: p.id, title: 'O', prompt: 'x' })
    await new Promise((r) => setTimeout(r, 20))
    const d = createDecision({ projectId: p.id, threadId: t.id, kind: 'permission', question: 'Darf ich?', options: [{ id: 'o1', label: 'Erlauben' }] })
    const waiting = waitForDecision(d.id)
    expect(repo.getThread(t.id)!.status).toBe('needs_you')
    claude.queue!.push({ type: 'result', text: 'fertig ohne Antwort' })
    claude.queue!.push({ type: 'exit', code: 0 })
    claude.queue!.close()
    await waitForThreadIdle(t.id)
    await expect(waiting).resolves.toBe('')
    await new Promise((r) => setTimeout(r, 10)) // Wartende (z. B. MCP-Rückfrage) laufen nach
    expect(repo.getDecision(d.id)!.status).toBe('cancelled')
    expect(repo.getThread(t.id)).toMatchObject({ status: 'review', stepText: 'Lauf endete, während eine Frage offen war – schreib einfach weiter, um fortzusetzen' })
  })

  it('Retry: „Keine Verbindung“ verschwindet, sobald es weitergeht; Teiltext wird periodisch gesichert', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-plain-')) })
    claude.scripts.push([{ type: 'session', sessionId: 'sess-r' }, { type: 'retry', attempt: 1, maxRetries: 10 }])
    const t = await startThread({ projectId: p.id, title: 'R', prompt: 'x' })
    await new Promise((r) => setTimeout(r, 30))
    expect(repo.getThread(t.id)!.stepText).toBe('Keine Verbindung – Versuch 1 von 10')
    claude.queue!.push({ type: 'text', text: 'Hallo ', partial: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(repo.getThread(t.id)!.stepText).not.toMatch(/Keine Verbindung/)
    const msg = () => repo.listMessages(p.id, t.id).find((m) => m.meta.streaming === true)
    expect(msg()!.content).toBe('') // erster Teil noch nicht gesichert
    await new Promise((r) => setTimeout(r, 1050))
    claude.queue!.push({ type: 'text', text: 'Welt', partial: true })
    await new Promise((r) => setTimeout(r, 20))
    expect(msg()!.content).toBe('Hallo Welt') // nach STREAM_SAVE_MS gesichert, noch während des Laufs
    claude.queue!.push({ type: 'exit', code: 0 })
    claude.queue!.close()
    await waitForThreadIdle(t.id)
  })

  it('thread_start meldet dem Koordinator Branch und Worktree', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Demo', path: gitProject() })
    const def = coordinatorToolDefs(p.id, () => undefined).find((x) => x.name === 'thread_start')!
    const res = (await def.handler({ title: 'Login fixen', prompt: 'Behebe den Login', harness: 'claude-code' } as never, {})) as { content: Array<{ text: string }> }
    expect(res.content[0].text).toMatch(/^Thread gestartet: thr_\w+ „Login fixen“ mit Claude Code\./)
    expect(res.content[0].text).toMatch(/Arbeitet in eigenem Git-Worktree auf Branch leitstand\/login-fixen-\w+ – getrennt von anderen Threads/)
    const t = repo.listThreads(p.id).find((x) => x.title === 'Login fixen')!
    await waitForThreadIdle(t.id)
  })
})

describe('Kosten je Lauf (Block 4)', () => {
  it('thread.run trägt gemeldete Token und Kosten; ohne Kostenangabe bleibt der Preis unbekannt', async () => {
    const repo = getRepo()
    const p = repo.createProject({ name: 'Kosten', path: gitProject() })
    codex.scripts.push([
      { type: 'text', text: 'fertig' },
      { type: 'result', text: 'fertig', inputTokens: 1200, outputTokens: 80 },
      { type: 'exit', code: 0 }
    ])
    const t = await startThread({ projectId: p.id, title: 'Token', prompt: 'x', harness: 'codex', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    const runs = repo.listEvents({ projectId: p.id, type: 'thread.run' })
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ threadId: t.id, payload: { inputTokens: 1200, outputTokens: 80, harness: 'codex' } })
    expect(runs[0].payload.costUsd).toBeUndefined()
    const { threadCosts } = await import('../src/main/review/costs')
    expect(threadCosts(t.id)).toEqual({ runs: 1, costUsd: null, inputTokens: 1200, outputTokens: 80 })
  })
})

describe('Neuen Chat vorwärmen', () => {
  it('Chat ohne Projekt mit fester Harness: Start übernimmt die vorgemerkte ID mit gleichen Eingaben; anderes Modell verwirft sie', async () => {
    const warmed: HarnessRunInput[] = []
    const discarded: string[] = []
    Object.assign(claude, {
      prewarm: (i: HarnessRunInput) => void warmed.push(i),
      discardWarm: async (id?: string) => void discarded.push(id ?? '*'),
      warmCount: () => warmed.length - discarded.length,
      isWarm: (id: string) => warmed.some((w) => w.threadId === id) && !discarded.includes(id)
    })
    setMcpEndpointResolver((scope) => ({ url: `http://127.0.0.1:1/mcp?thread=${scope.threadId}`, token: 'x' }))
    try {
      const inbox = ensureInbox()
      await prewarmNewChat({ projectId: inbox.id, harness: 'claude-code' })
      expect(warmed).toHaveLength(1)
      const id = warmed[0].threadId
      expect(reservedMcpThreadProject(id)).toBe(inbox.id)
      const t = await startThread({ projectId: inbox.id, title: '', prompt: 'Hallo, was geht?', harness: 'claude-code' })
      expect(t.id).toBe(id)
      await waitForThreadIdle(t.id)
      const { prompt: _a, ...run } = claude.inputs.at(-1)!
      const { prompt: _b, ...warm } = warmed[0]
      expect(run).toEqual(warm)
      expect(reservedMcpThreadProject(id)).toBeNull()

      // Vorgemerkt mit Standardmodell, gesendet mit anderem → neue ID, vorgewärmter Prozess verworfen
      await prewarmNewChat({ projectId: inbox.id, harness: 'claude-code' })
      const id2 = warmed.at(-1)!.threadId
      const t2 = await startThread({ projectId: inbox.id, title: '', prompt: 'Noch was', harness: 'claude-code', model: 'haiku' })
      expect(t2.id).not.toBe(id2)
      expect(discarded).toContain(id2)
      expect(reservedMcpThreadProject(id2)).toBeNull()
      await waitForThreadIdle(t2.id)
    } finally {
      setMcpEndpointResolver(null)
    }
  })

  it('Projekt-Thread: Worktree mit vorläufigem Branch, beim Absenden umbenannt; gleiche Eingaben; verworfener Worktree verschwindet', async () => {
    const warmed: HarnessRunInput[] = []
    const discarded: string[] = []
    Object.assign(claude, {
      prewarm: (i: HarnessRunInput) => void warmed.push(i),
      discardWarm: async (id?: string) => void discarded.push(id ?? '*'),
      warmCount: () => warmed.length - discarded.length,
      isWarm: (id: string) => warmed.some((w) => w.threadId === id) && !discarded.includes(id)
    })
    setMcpEndpointResolver((scope) => ({ url: `http://127.0.0.1:1/mcp?thread=${scope.threadId}`, token: 'x' }))
    const repoDir = gitProject()
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repoDir }).toString().trim()
    try {
      const p = getRepo().createProject({ name: 'Repo', path: repoDir })
      await prewarmNewChat({ projectId: p.id, harness: 'claude-code' })
      expect(warmed).toHaveLength(1)
      const w = warmed[0]
      const id = w.threadId
      // Worktree existiert schon, Kontext ohne Titel und Branch-Namen
      expect(git('worktree', 'list')).toContain(id)
      expect(w.systemContext).not.toMatch(/Thread: /)
      expect(w.systemContext).toContain('git branch --show-current')
      // stdio-Connectors über die Brücke starten schon beim Vorwärmen im Worktree, nicht im Haupt-Checkout
      expect(bridgeCwd(p.id, id)).toBe(w.location.cwd)
      expect(w.location.cwd).not.toBe(repoDir)
      const t = await startThread({ projectId: p.id, title: '', prompt: 'Login-Seite bauen', harness: 'claude-code' })
      expect(t.id).toBe(id)
      await waitForThreadIdle(t.id)
      const { prompt: _a, ...run } = claude.inputs.at(-1)!
      const { prompt: _b, ...warm } = w
      expect(run).toEqual(warm)
      // Branch trägt jetzt den Titel, der vorläufige ist weg
      const now = getRepo().getThread(id)!
      expect(now.branch).toMatch(/^leitstand\/login-seite-bauen-/)
      expect(git('branch', '--list', now.branch!)).toContain(now.branch!)
      expect(git('branch', '--list', 'leitstand/thread-*')).toBe('')

      // Vorgewärmt, dann andere Harness gesendet → Worktree und vorläufiger Branch werden weggeräumt
      await prewarmNewChat({ projectId: p.id, harness: 'claude-code' })
      const id2 = warmed.at(-1)!.threadId
      expect(git('worktree', 'list')).toContain(id2)
      const t2 = await startThread({ projectId: p.id, title: '', prompt: 'Etwas anderes', harness: 'codex' })
      expect(t2.id).not.toBe(id2)
      await waitForThreadIdle(t2.id)
      for (let i = 0; i < 50 && git('worktree', 'list').includes(id2); i++) await new Promise((r) => setTimeout(r, 20))
      expect(git('worktree', 'list')).not.toContain(id2)
      expect(git('branch', '--list', 'leitstand/thread-*')).toBe('')
    } finally {
      setMcpEndpointResolver(null)
    }
  })
})
