// Connectors je Projekt: alle Projekte (mit Abschalten je Projekt) oder nur bestimmte; „Ohne Projekt“ zählt mit.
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

describe('Connector-Bereich', () => {
  it('bestehende Connectors gelten überall; nur-Projekt X erscheint nicht in Y und nicht ohne Projekt', () => {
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
    // global, in X abgeschaltet
    setConnectorInProject(all.id, x.id, false)
    expect(names(x.id)).toEqual(['nurx'])
    expect(names(y.id)).toEqual(['alle'])
    expect(getConnector(all.id).offIn).toEqual([x.id])
    // Chats ohne Projekt einschalten
    setConnectorInProject(only.id, inbox.id, true)
    expect(names(inbox.id)).toEqual(['alle', 'nurx'])
    expect(connectorsForProject(y.id).map((c) => [c.connector.name, c.inProject])).toEqual([
      ['alle', true],
      ['nurx', false]
    ])
    // globaler Schalter „aus“ gewinnt immer
    setConnectorEnabled(only.id, false)
    expect(names(x.id)).toEqual([])
    // zurück auf „alle“: nur-Zuordnungen weg, Abschaltungen bleiben
    setConnectorEnabled(only.id, true)
    setConnectorScope(only.id, 'all')
    expect(getConnector(only.id)).toMatchObject({ scope: 'all', onlyIn: [] })
    expect(names(y.id)).toEqual(['alle', 'nurx'])
  })

  it('Zuordnungen verschwinden mit dem Projekt; unbekannte Projekte werden abgelehnt', () => {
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
