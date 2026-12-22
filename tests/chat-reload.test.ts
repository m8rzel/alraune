// Project chat reloads only on events that concern it. Measurement: events from 20 design saves via the
// real UI path (changeDesignFromApp like 'hub.design.change') – how often would chat.list have reloaded?
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { UiEvent } from '@shared/types'
import { addUiSink } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { changeDesignFromApp, readDesign } from '../src/main/hub/design'
import { createDesignForTool } from '../src/main/mcp/tools'
import { reloadsProjectChat } from '../src/renderer/src/views/project/chatReload'

/** Previous condition (before the change): every project.updated of the project reloaded the chat */
const before = (pid: string, e: UiEvent): boolean =>
  (e.type === 'message.created' && e.projectId === pid && e.threadId === null) || (e.type === 'project.updated' && e.projectId === pid)

let projectId: string
beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-chat-reload-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'App', path: '/Users/test/app' }).id
  setDispatcherForTests({ sendToThread: async () => undefined, sendChat: async () => undefined, startThread: async () => { throw new Error('nicht erwartet') } })
})

describe('Project chat: reload only when it is affected', () => {
  it('20 design saves: previously one chat.list each, now none', () => {
    const a = createDesignForTool({ projectId, threadId: null }, { title: 'Entwurf', boards: [{ name: 'Start', html: '<!DOCTYPE html><html><body><h1>0</h1></body></html>' }] })
    const boardId = readDesign(a.id).manifest.boards[0].id
    const events: UiEvent[] = []
    const off = addUiSink((e) => void events.push(e))
    let version = readDesign(a.id).version
    for (let i = 1; i <= 20; i++) {
      const v = changeDesignFromApp(a.id, { setHtml: [{ id: boardId, html: `<!DOCTYPE html><html><body><h1>${i}</h1></body></html>` }], baseVersion: version }, `Board „Start“ bearbeitet`, 'Du')
      version = v.version
    }
    off()
    const old = events.filter((e) => before(projectId, e)).length
    const now = events.filter((e) => reloadsProjectChat(projectId, e)).length
    console.log(`[Messung] 20 Design-Speicherungen: ${events.length} Ereignisse, chat.list vorher ${old}×, jetzt ${now}×`)
    expect(old).toBeGreaterThanOrEqual(20)
    expect(now).toBe(0)
  })

  it('affected: new message in the project chat and sync (chat.changed); not: thread, other project', () => {
    const msg = getRepo().addMessage({ projectId, threadId: null, role: 'user', content: 'Hallo' })
    expect(reloadsProjectChat(projectId, { type: 'message.created', projectId, threadId: null, message: msg })).toBe(true)
    expect(reloadsProjectChat(projectId, { type: 'message.created', projectId, threadId: 'thr_x', message: msg })).toBe(false)
    expect(reloadsProjectChat(projectId, { type: 'chat.changed', projectId })).toBe(true)
    expect(reloadsProjectChat(projectId, { type: 'chat.changed', projectId: 'prj_other' })).toBe(false)
    expect(reloadsProjectChat(projectId, { type: 'project.updated', projectId })).toBe(false)
  })
})
