// Status-Reaktionen wie bei Claude: Gibt der Koordinator eine Nachricht an Threads weiter, steht 👀 daran; sind alle ihre
// Threads fertig, wird daraus ✅. Scheitert einer, fällt 👀 am Ende weg. Dazu message_unreact für Koordinator und Harness.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { reactionsOf } from '@shared/reactions'
import { getRepo, initContext } from '../src/main/context'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { beginTurnOrigin, endTurnOrigin, noteRoutedThread, queueTurnOrigin } from '../src/main/coordinator/turn-origin'
import { addAgentReaction, clearThreadWorking, removeAgentReaction, settleRoutedReactions, toggleUserReaction } from '../src/main/messages/reactions'

let projectId: string
beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-reakt-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp/demo' }).id
})

const emojis = (id: string) => reactionsOf(getRepo().getMessage(id)!).map((r) => `${r.emoji}:${r.by}`)

/** Nutzer-Nachricht, die im laufenden Zug an die genannten Threads weitergegeben wird. */
function routed(...threadIds: string[]) {
  const m = getRepo().addMessage({ projectId, role: 'user', content: 'Bau das bitte' })
  queueTurnOrigin(projectId, m.id)
  beginTurnOrigin(projectId)
  for (const id of threadIds) noteRoutedThread(projectId, { threadId: id, title: id, action: 'started' })
  endTurnOrigin(projectId)
  return m
}

const thread = (title: string) => getRepo().createThread({ projectId, title, harness: 'claude-code', status: 'running' })

describe('Status-Reaktionen im Projekt-Chat', () => {
  it('Weitergabe setzt 👀 (einmal), fertig wird ✅, Nutzer-Reaktionen bleiben', () => {
    const t = thread('A')
    const m = routed(t.id)
    noteRoutedThread(projectId, { threadId: t.id, title: 'A', action: 'messaged' }) // ohne Zug: nichts
    expect(emojis(m.id)).toEqual(['👀:agent'])
    toggleUserReaction(m.id, '🎉')
    settleRoutedReactions(projectId, t.id, 'needs_you')
    expect(emojis(m.id)).toEqual(['👀:agent', '🎉:user'])
    getRepo().updateThread(t.id, { status: 'review' })
    settleRoutedReactions(projectId, t.id, 'review')
    expect(emojis(m.id)).toEqual(['🎉:user', '✅:agent'])
  })

  it('zwei Threads: ✅ erst, wenn beide fertig sind; einer gescheitert → 👀 fällt nur weg', () => {
    const a = thread('A')
    const b = thread('B')
    const m = routed(a.id, b.id)
    getRepo().updateThread(a.id, { status: 'done' })
    settleRoutedReactions(projectId, a.id, 'done')
    expect(emojis(m.id)).toEqual(['👀:agent'])
    getRepo().updateThread(b.id, { status: 'done' })
    settleRoutedReactions(projectId, b.id, 'done')
    expect(emojis(m.id)).toEqual(['✅:agent'])

    const c = thread('C')
    const d = thread('D')
    const n = routed(c.id, d.id)
    getRepo().updateThread(c.id, { status: 'failed' })
    settleRoutedReactions(projectId, c.id, 'failed')
    expect(emojis(n.id)).toEqual(['👀:agent'])
    getRepo().updateThread(d.id, { status: 'review' })
    settleRoutedReactions(projectId, d.id, 'review')
    expect(emojis(n.id)).toEqual([])
  })

  it('neue Weitergabe nach ✅ macht wieder 👀 daraus', () => {
    const t = thread('A')
    const m = routed(t.id)
    settleRoutedReactions(projectId, t.id, 'done')
    expect(emojis(m.id)).toEqual(['✅:agent'])
    queueTurnOrigin(projectId, m.id)
    beginTurnOrigin(projectId)
    noteRoutedThread(projectId, { threadId: t.id, title: 'A', action: 'messaged' })
    endTurnOrigin(projectId)
    expect(emojis(m.id)).toEqual(['👀:agent'])
  })
})

describe('Reaktion zurücknehmen', () => {
  it('Koordinator: message_unreact nimmt nur die eigene zurück', async () => {
    const m = getRepo().addMessage({ projectId, role: 'user', content: 'Danke!' })
    toggleUserReaction(m.id, '👍')
    const call = async (name: string, args: Record<string, unknown>) =>
      (await coordinatorToolDefs(projectId, () => undefined).find((t) => t.name === name)!.handler(args as never, {})) as { content: Array<{ text: string }>; isError?: boolean }
    await call('message_react', { emoji: '👍' })
    expect(emojis(m.id)).toEqual(['👍:user', '👍:agent'])
    const res = await call('message_unreact', { emoji: '👍' })
    expect(res.content[0].text).toContain('entfernt')
    expect(emojis(m.id)).toEqual(['👍:user'])
    expect((await call('message_unreact', { emoji: '👍' })).content[0].text).toContain('Keine Reaktion')
    expect((await call('message_unreact', { emoji: 'weg' })).isError).toBe(true)
  })

  it('Thread-Ende räumt vergessenes 👀 der Harness weg', () => {
    const t = thread('A')
    const m = getRepo().addMessage({ projectId, threadId: t.id, role: 'user', content: 'Prüf mal' })
    addAgentReaction({ projectId, threadId: t.id }, '👀', 'Claude Code')
    addAgentReaction({ projectId, threadId: t.id }, '👍', 'Claude Code')
    expect(removeAgentReaction({ projectId, threadId: t.id }, '🎉', 'Claude Code')).toBeNull()
    clearThreadWorking(projectId, t.id)
    expect(emojis(m.id)).toEqual(['👍:agent'])
  })
})
