// Connectors per project: all projects (with per-project disabling) or only specific ones; "Ohne Projekt" counts too.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { connectorsForProject, getActiveConnectors, getConnector, saveConnector, setConnectorEnabled, setConnectorInProject, setConnectorScope } from '../src/main/hub/connectors'
import { ensureInbox } from '../src/main/threads/inbox'

const names = (projectId: string) => getActiveConnectors(projectId).map((c) => c.name)

beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-scope-')), deviceName: 'Test' })
})

describe('Connector scope', () => {
  it('existing connectors apply everywhere; project-X-only does not appear in Y nor without a project', () => {
    const repo = getRepo()
    const x = repo.createProject({ name: 'X', path: '/tmp' })
    const y = repo.createProject({ name: 'Y', path: '/tmp' })
    const inbox = ensureInbox()
    const all = saveConnector({ name: 'alle', transport: 'http', url: 'https://a.example/mcp' })
    const only = saveConnector({ name: 'nurx', transport: 'http', url: 'https://b.example/mcp' })
    expect(all.scope).toBe('all')
    setConnectorScope(only.id, 'only', [x.id])
    expect(names(x.id)).toEqual(['alle', 'nurx'])
    expect(names(y.id)).toEqual(['alle'])
    expect(names(inbox.id)).toEqual(['alle'])
    // global, disabled in X
    setConnectorInProject(all.id, x.id, false)
    expect(names(x.id)).toEqual(['nurx'])
    expect(names(y.id)).toEqual(['alle'])
    expect(getConnector(all.id).offIn).toEqual([x.id])
    // enable chats without a project
    setConnectorInProject(only.id, inbox.id, true)
    expect(names(inbox.id)).toEqual(['alle', 'nurx'])
    expect(connectorsForProject(y.id).map((c) => [c.connector.name, c.inProject])).toEqual([
      ['alle', true],
      ['nurx', false]
    ])
    // global switch "off" always wins
    setConnectorEnabled(only.id, false)
    expect(names(x.id)).toEqual([])
    // back to "all": only-assignments gone, disablings stay
    setConnectorEnabled(only.id, true)
    setConnectorScope(only.id, 'all')
    expect(getConnector(only.id)).toMatchObject({ scope: 'all', onlyIn: [] })
    expect(names(y.id)).toEqual(['alle', 'nurx'])
  })

  it('assignments disappear with the project; unknown projects are rejected', () => {
    const repo = getRepo()
    const x = repo.createProject({ name: 'X', path: '/tmp' })
    const c = saveConnector({ name: 'nurx', transport: 'http', url: 'https://b.example/mcp' })
    setConnectorScope(c.id, 'only', [x.id])
    repo.db.prepare('DELETE FROM projects WHERE id = ?').run(x.id)
    expect(getConnector(c.id).onlyIn).toEqual([])
    expect(() => setConnectorScope(c.id, 'only', ['prj_gibtsnicht'])).toThrow(/Projekt nicht gefunden/)
    expect(() => setConnectorInProject(c.id, 'prj_gibtsnicht', true)).toThrow(/Projekt nicht gefunden/)
  })
})
