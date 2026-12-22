// Threads like on claude.ai: line "Passed on to thread …" / "New thread … started" under the user message in the
// project chat, marking "from the coordinator" including user words in the thread, and summary of direct thread messages
// in the context of the next coordinator turn. The coordinator is a stand-in adapter that calls the real coordinator tools
// (thread_start, thread_message) – no real model.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { UiEvent } from '@shared/types'
import { addRoutedThread, directThreadNote, firstSentence, routedLabel, routedThreadsOf, userWordsOf, withoutRoutedThreadCards } from '@shared/thread-routing'
import { addUiSink } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { onCoordinatorNote, peekCoordinatorNotes, takeCoordinatorNotes } from '../src/main/coordinator/chat'
import { sendChat, waitForCoordinatorIdle } from '../src/main/coordinator/coordinator'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { beginTurnOrigin, endTurnOrigin, noteRoutedThread, queueTurnOrigin } from '../src/main/coordinator/turn-origin'
import { setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessAdapter, HarnessEvent, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { cleanMeta, applyRecord, collectProject } from '../src/main/sync/records'
import { sendToThread, startThread, waitForThreadIdle } from '../src/main/threads/manager'

type ToolCall = { name: string; args: Record<string, unknown> }

/** Stand-in harness: as coordinator it calls the given tools per turn, as a thread it only answers. */
class FakeHarness implements HarnessAdapter {
  readonly id = 'claude-code' as const
  coordinatorInputs: HarnessRunInput[] = []
  /** Tool calls per coordinator turn; the function receives the project ID (for thread_id from the list) */
  turns: Array<(projectId: string) => ToolCall[]> = []
  async detect() {
    return { id: this.id, label: 'Ersatz', installed: true, binaryPath: null, version: '1', loggedIn: true, plan: null, status: 'connected' as const, detail: null, models: [] }
  }
  start(input: HarnessRunInput) {
    const q = new AsyncQueue<HarnessEvent>()
    const coordinator = input.role === 'coordinator'
    if (coordinator) this.coordinatorInputs.push(input)
    const calls = coordinator ? (this.turns.shift()?.(input.projectId) ?? []) : []
    void (async () => {
      await new Promise((r) => setTimeout(r, 1))
      for (const c of calls) {
        const def = coordinatorToolDefs(input.projectId).find((d) => d.name === c.name)!
        const res = await def.handler(c.args as never, {})
        if (res.isError) throw new Error(String((res.content[0] as { text: string }).text))
        q.push({ type: 'tool_use', id: `t-${c.name}`, name: `mcp__leitstand__${c.name}`, input: c.args, summary: c.name })
      }
      const text = coordinator ? 'Erledigt.' : 'ok'
      q.push({ type: 'text', text })
      q.push({ type: 'result', text })
      q.push({ type: 'exit', code: 0 })
      q.close()
    })()
    return { events: q, stop: async () => q.close() }
  }
}

let fake: FakeHarness
let ui: UiEvent[]
let offUi: () => void

beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-route-')), deviceName: 'Test' })
  fake = new FakeHarness()
  setAdapterForTests('claude-code', fake)
  setMcpEndpointResolver((s) => ({ url: `http://127.0.0.1:1/mcp?project=${s.projectId}&role=${s.role ?? ''}`, token: 't' }))
  ui = []
  offUi?.()
  offUi = addUiSink((e) => ui.push(e))
})
afterAll(() => {
  offUi?.()
  setAdapterForTests('claude-code', null)
  setMcpEndpointResolver(null)
})

const project = () => getRepo().createProject({ name: 'Demo', path: mkdtempSync(join(tmpdir(), 'leitstand-route-p-')) })
const userMessages = (projectId: string) => getRepo().listMessages(projectId, null).filter((m) => m.role === 'user')

describe('logic: passing-on lines', () => {
  it('reads only valid entries, one line per thread, "started" stays started', () => {
    expect(routedThreadsOf({ routedThreads: [{ threadId: 'thr_1', title: 'A', action: 'started' }, { threadId: 2 }, null, { threadId: 'x', action: 'gelöscht' }] })).toEqual([
      { threadId: 'thr_1', title: 'A', action: 'started' }
    ])
    expect(routedThreadsOf({})).toEqual([])
    let list = addRoutedThread([], { threadId: 'thr_1', title: 'Login', action: 'started' })
    list = addRoutedThread(list, { threadId: 'thr_1', title: 'Login', action: 'messaged' })
    list = addRoutedThread(list, { threadId: 'thr_2', title: 'Doku', action: 'messaged' })
    expect(list).toEqual([
      { threadId: 'thr_1', title: 'Login', action: 'started' },
      { threadId: 'thr_2', title: 'Doku', action: 'messaged' }
    ])
    expect(routedLabel({ action: 'started', title: '**Login** prüfen' })).toBe('Neuer Thread „Login prüfen“ gestartet')
    expect(routedLabel({ action: 'messaged', title: 'Doku' })).toBe('An Thread „Doku“ weitergegeben')
    expect(userWordsOf({ userWords: '  ' })).toBeNull()
    expect(userWordsOf({ userWords: 'mach das' })).toBe('mach das')
  })

  it('summary of direct messages: who, which thread, one sentence', () => {
    expect(firstSentence('Bitte die Tests reparieren. Danach den Build prüfen und alles committen.')).toBe('Bitte die Tests reparieren.')
    expect(firstSentence('x'.repeat(500))).toHaveLength(200)
    expect(directThreadNote({ title: 'Login', threadId: 'thr_9', text: 'Nimm OAuth.\nUnd dann …' })).toBe('The user wrote directly in the thread: “Login” (thr_9) – Nimm OAuth.')
    expect(directThreadNote({ title: 'Neu', threadId: 'thr_8', text: 'Bau X', started: true })).toBe('The user started a thread directly: “Neu” (thr_8) – Bau X')
  })

  it('origin: note on the latest user message of the running turn, nothing without a turn', () => {
    const p = project()
    const repo = getRepo()
    const a = repo.addMessage({ projectId: p.id, role: 'user', content: 'eins' })
    const b = repo.addMessage({ projectId: p.id, role: 'user', content: 'zwei' })
    expect(noteRoutedThread(p.id, { threadId: 'thr_x', title: 'X', action: 'started' })).toBe(false)
    queueTurnOrigin(p.id, a.id)
    queueTurnOrigin(p.id, b.id)
    expect(beginTurnOrigin(p.id)).toEqual([a.id, b.id])
    expect(noteRoutedThread(p.id, { threadId: 'thr_x', title: 'X', action: 'started' })).toBe(true)
    endTurnOrigin(p.id)
    expect(noteRoutedThread(p.id, { threadId: 'thr_y', title: 'Y', action: 'messaged' })).toBe(false)
    expect(routedThreadsOf(repo.getMessage(a.id)!.meta)).toEqual([])
    expect(routedThreadsOf(repo.getMessage(b.id)!.meta)).toEqual([{ threadId: 'thr_x', title: 'X', action: 'started' }])
    // The UI gets the changed message (replaces it in the list)
    expect(ui.some((e) => e.type === 'message.created' && e.message.id === b.id && Array.isArray(e.message.meta.routedThreads))).toBe(true)
  })
})

describe('flow with stand-in harness as coordinator', () => {
  it('one message, two topics: new thread and existing thread – lines at the trigger, marking in the thread', async () => {
    const p = project()
    const repo = getRepo()
    // Turn 1: starts "Login prüfen"
    fake.turns.push(() => [{ name: 'thread_start', args: { title: 'Login prüfen', prompt: 'Prüfe den Login-Ablauf.', user_words: 'Schau dir den Login an' } }])
    sendChat(p.id, 'Schau dir den Login an')
    await waitForCoordinatorIdle(p.id)
    const login = repo.listThreads(p.id).find((t) => t.title === 'Login prüfen')!
    await waitForThreadIdle(login.id)

    // Turn 2: follow-up task to "Login prüfen" and in parallel new thread "Doku"
    fake.turns.push((pid) => {
      const tid = getRepo().listThreads(pid).find((t) => t.title === 'Login prüfen')!.id
      return [
        { name: 'thread_message', args: { thread_id: tid, text: 'Bitte auch den Logout prüfen.', user_words: 'Logout auch' } },
        { name: 'thread_start', args: { title: 'Doku schreiben', prompt: 'Schreibe die Doku zum Login.' } }
      ]
    })
    sendChat(p.id, 'Logout auch, und schreib bitte die Doku')
    await waitForCoordinatorIdle(p.id)
    const doku = repo.listThreads(p.id).find((t) => t.title === 'Doku schreiben')!
    await waitForThreadIdle(login.id)
    await waitForThreadIdle(doku.id)

    const [first, second] = userMessages(p.id)
    expect(routedThreadsOf(first.meta)).toEqual([{ threadId: login.id, title: 'Login prüfen', action: 'started' }])
    expect(routedThreadsOf(second.meta)).toEqual([
      { threadId: login.id, title: 'Login prüfen', action: 'messaged' },
      { threadId: doku.id, title: 'Doku schreiben', action: 'started' }
    ])

    // In the thread: coordinator messages with role coordinator; user words only where it passed them along
    const loginMsgs = repo.listMessages(p.id, login.id).filter((m) => m.kind === 'text' && m.role === 'coordinator')
    expect(loginMsgs.map((m) => [m.content, userWordsOf(m.meta)])).toEqual([
      ['Prüfe den Login-Ablauf.', 'Schau dir den Login an'],
      ['Bitte auch den Logout prüfen.', 'Logout auch']
    ])
    const dokuStart = repo.listMessages(p.id, doku.id).find((m) => m.kind === 'text' && m.role === 'coordinator')!
    expect(userWordsOf(dokuStart.meta)).toBeNull()
    // The coordinator never writes into the thread as the user
    expect(repo.listMessages(p.id, login.id).some((m) => m.role === 'user')).toBe(false)
  })

  it('turn without passing on: no line; two queued messages: line at the last one', async () => {
    const p = project()
    fake.turns.push(() => [])
    sendChat(p.id, 'Nur eine Frage')
    await waitForCoordinatorIdle(p.id)
    expect(routedThreadsOf(userMessages(p.id)[0].meta)).toEqual([])

    // Two messages while the coordinator is already working → one turn for both
    fake.turns.push(() => [])
    fake.turns.push(() => [{ name: 'thread_start', args: { title: 'Sammelauftrag', prompt: 'Mach A und B.' } }])
    sendChat(p.id, 'Hallo')
    sendChat(p.id, 'A')
    sendChat(p.id, 'B')
    await waitForCoordinatorIdle(p.id)
    const t = getRepo().listThreads(p.id).find((x) => x.title === 'Sammelauftrag')!
    await waitForThreadIdle(t.id)
    const msgs = userMessages(p.id)
    const routed = msgs.filter((m) => routedThreadsOf(m.meta).length)
    expect(routed.map((m) => m.content)).toEqual(['B'])
  })

  it('thread_start outside a turn (no trigger): thread starts, no line, no error', async () => {
    const p = project()
    const def = coordinatorToolDefs(p.id).find((d) => d.name === 'thread_start')!
    const res = await def.handler({ title: 'Ohne Zug', prompt: 'x' } as never, {})
    expect(res.isError).toBeFalsy()
    const t = getRepo().listThreads(p.id)[0]
    await waitForThreadIdle(t.id)
    expect(userMessages(p.id)).toEqual([])
  })
})

describe('written directly in the thread → coordinator knows it on the next turn', () => {
  it('one sentence with thread and title in the <hinweise> block, not the history; coordinator messages report nothing', async () => {
    const p = project()
    const wakes: boolean[] = []
    onCoordinatorNote((pid, o) => pid === p.id && wakes.push(o.wake))
    const t = await startThread({ projectId: p.id, title: 'Export bauen', prompt: 'Baue den CSV-Export.', startedBy: 'user' })
    await waitForThreadIdle(t.id)
    expect(peekCoordinatorNotes(p.id)).toEqual([`The user started a thread directly: “Export bauen” (${t.id}) – Baue den CSV-Export.`])
    takeCoordinatorNotes(p.id)

    const long = 'Nimm Semikolon als Trenner. ' + 'Geheimes Detail aus dem Verlauf. '.repeat(40)
    await sendToThread(t.id, long, { from: 'user' })
    await waitForThreadIdle(t.id)
    // From the coordinator: no hint to itself
    await sendToThread(t.id, 'Und Kopfzeile dazu.', { from: 'coordinator' })
    await waitForThreadIdle(t.id)
    expect(peekCoordinatorNotes(p.id)).toEqual([`The user wrote directly in the thread: “Export bauen” (${t.id}) – Nimm Semikolon als Trenner.`])
    // Pure context: does not trigger its own turn
    expect(wakes).toEqual([false, false])

    fake.turns.push(() => [])
    sendChat(p.id, 'Wie ist der Stand?')
    await waitForCoordinatorIdle(p.id)
    const prompt = fake.coordinatorInputs.at(-1)!.prompt
    expect(prompt).toMatch(new RegExp(`<notes>\\n- The user wrote directly in the thread: “Export bauen” \\(${t.id}\\) – Nimm Semikolon als Trenner\\.\\n</notes>`))
    expect(prompt).not.toContain('Geheimes Detail')
    expect(prompt).not.toContain('Baue den CSV-Export') // already picked up in the previous turn (taken out of the test here)
    expect(peekCoordinatorNotes(p.id)).toEqual([])
  })

  it('attachment block and paths do not go into the hint', async () => {
    const p = project()
    const t = await startThread({ projectId: p.id, title: 'Bilder', prompt: 'x', startedBy: 'coordinator' })
    await waitForThreadIdle(t.id)
    expect(peekCoordinatorNotes(p.id)).toEqual([])
    await sendToThread(t.id, 'Schau dir das an\n\nAnhänge (lokale Pfade):\n- /Users/test/geheim/bild.png', { from: 'user' })
    await waitForThreadIdle(t.id)
    const notes = peekCoordinatorNotes(p.id)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toBe(`The user wrote directly in the thread: “Bilder” (${t.id}) – Schau dir das an`)
  })
})

describe('sync: passing-on lines and user words deliberately stay local', () => {
  it('do not go into the record, a received update does not delete them', () => {
    const p = project()
    const repo = getRepo()
    const m = repo.addMessage({ projectId: p.id, role: 'user', content: 'hallo', meta: { routedThreads: [{ threadId: 'thr_1', title: 'A', action: 'started' }], userWords: 'w' } })
    expect(JSON.parse(cleanMeta(JSON.stringify(m.meta)))).toEqual({})
    const rec = collectProject(repo, p.id).find((r) => r.t === 'message' && r.v.id === m.id)!
    expect(rec.v).toMatchObject({ meta: '{}' })
    if (rec.t !== 'message') throw new Error('Nachricht erwartet')
    applyRecord(repo, '/tmp', { t: 'message', v: { ...rec.v, content: 'hallo (bearbeitet)' } })
    expect(routedThreadsOf(repo.getMessage(m.id)!.meta)).toHaveLength(1)
  })
})

describe('withoutRoutedThreadCards', () => {
  it('hides the thread card when the thread is already shown under the user message', () => {
    const msgs = [
      { id: 'u', kind: 'text', meta: { routedThreads: [{ threadId: 't1', title: 'A', action: 'started' }] } },
      { id: 'c1', kind: 'thread_card', meta: { threadId: 't1' } },
      { id: 'c2', kind: 'thread_card', meta: { threadId: 't2' } },
      { id: 'x', kind: 'text', meta: {} }
    ]
    expect(withoutRoutedThreadCards(msgs).map((m) => m.id)).toEqual(['u', 'c2', 'x'])
  })
  it('keeps the card when the thread was only passed on, not started here', () => {
    const msgs = [
      { id: 'c', kind: 'thread_card', meta: { threadId: 't1' } },
      { id: 'u', kind: 'text', meta: { routedThreads: [{ threadId: 't1', title: 'A', action: 'messaged' }] } }
    ]
    expect(withoutRoutedThreadCards(msgs).map((m) => m.id)).toEqual(['c', 'u'])
  })
  it('leaves histories without passing-on lines unchanged', () => {
    const msgs = [{ id: 'c', kind: 'thread_card', meta: { threadId: 't1' } }]
    expect(withoutRoutedThreadCards(msgs)).toBe(msgs)
  })
})
