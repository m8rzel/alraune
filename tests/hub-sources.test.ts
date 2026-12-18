// Quellen: Repos mit nur Skills (skills/<name>/SKILL.md) oder nur einer Connector-Liste (.mcp.json).

import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { getActiveConnectors, listConnectors } from '../src/main/hub/connectors'
import { listMarketplaces, marketDir, marketplaceCatalog } from '../src/main/hub/plugins'
import { listSkills } from '../src/main/hub/skills'
import { sourceConnectors, sourceSkills } from '../src/main/hub/source-contents'
import { installSourceConnector, installSourceSkill, listSourceConnectors, listSourceSkills } from '../src/main/hub/sources'

const w = (p: string, s: string) => {
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, s)
}

beforeAll(() => {
  const dataDir = mkdtempSync(join(tmpdir(), 'leitstand-quellen-'))
  initContext({ dataDir, deviceName: 'Test' })
  const now = new Date().toISOString()
  const add = (name: string) =>
    getRepo().db.prepare('INSERT INTO hub_marketplaces (name, source, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(name, JSON.stringify({ source: 'github', repo: `x/${name}` }), 'hinzugefügt', now, now)
  // nur Skills
  const s = marketDir('nur-skills')
  w(join(s, 'skills', 'schreiben', 'SKILL.md'), '---\nname: schreiben\ndescription: Schreibt Texte\n---\nSCHREIB-1\n')
  w(join(s, 'skills', 'falsch', 'SKILL.md'), '---\nname: anders\ndescription: Name passt nicht zum Ordner\n---\n')
  w(join(s, 'skills', 'schreiben', 'vorlage.md'), 'Vorlage')
  const outside = mkdtempSync(join(tmpdir(), 'leitstand-quellen-aussen-'))
  w(join(outside, 'geheim.txt'), 'GEHEIM')
  symlinkSync(join(outside, 'geheim.txt'), join(s, 'skills', 'schreiben', 'link.txt'))
  add('nur-skills')
  // nur Connectors
  const c = marketDir('nur-connectors')
  w(
    join(c, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        wetter: { type: 'http', url: 'https://wetter.example/mcp', headers: { Authorization: 'Bearer ${WETTER_TOKEN}', 'X-Client': 'alraune' }, description: 'Wetterdaten' },
        lokal: { command: 'npx', args: ['-y', 'lokal-mcp@1.0.0'], env: { MODUS: 'lesen', API_KEY: '${API_KEY}' } },
        unsicher: { url: 'http://klartext.example/mcp' },
        imrepo: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js'] },
        relativ: { command: './start.sh' },
        mandant: { url: 'https://x.example/${TENANT}/mcp' },
        'kaputt name': { command: 'x' }
      }
    })
  )
  add('nur-connectors')
  // kaputtes fremdes Repo: skills ist eine Datei, darf die Übersicht nicht lahmlegen
  w(join(marketDir('kaputt'), 'skills'), 'keine Ordner')
  w(join(marketDir('kaputt'), '.mcp.json'), JSON.stringify({ mcpServers: { eins: { url: 'https://eins.example/mcp' } } }))
  add('kaputt')
})

describe('Quellen', () => {
  it('liest Skills und Connectors; ungültige Einträge fallen weg', () => {
    expect(sourceSkills(marketDir('nur-skills')).map((x) => x.name)).toEqual(['schreiben'])
    const cons = sourceConnectors(marketDir('nur-connectors'))
    expect(cons.map((x) => x.name)).toEqual(['lokal', 'wetter'])
    expect(cons.find((x) => x.name === 'wetter')!.headers).toEqual([
      { key: 'Authorization', value: null },
      { key: 'X-Client', value: 'alraune' }
    ])
  })

  it('Übersicht zählt Skills und Connectors; ohne Plugins ist der Katalog leer, nichts fehlt', () => {
    const m = listMarketplaces()
    expect(m.find((x) => x.name === 'nur-skills')).toMatchObject({ plugins: 0, skills: 1, connectors: 0, missing: false })
    expect(m.find((x) => x.name === 'nur-connectors')).toMatchObject({ plugins: 0, skills: 0, connectors: 2, missing: false })
    expect(m.find((x) => x.name === 'kaputt')).toMatchObject({ skills: 0, connectors: 1 })
    expect(marketplaceCatalog('nur-skills')).toEqual([])
  })

  it('Skill übernehmen: Dateien kopiert, Verknüpfung nicht, zweites Mal abgelehnt', () => {
    expect(listSourceSkills()).toMatchObject([{ source: 'nur-skills', name: 'schreiben', installed: false }])
    const v = installSourceSkill('nur-skills', 'schreiben')
    expect(v).toMatchObject({ name: 'schreiben', description: 'Schreibt Texte' })
    expect(listSkills().find((x) => x.name === 'schreiben')).toBeTruthy()
    const dir = join(getRepo().db.name, '..', 'skills', 'schreiben')
    expect(readFileSync(join(dir, 'vorlage.md'), 'utf8')).toBe('Vorlage')
    expect(() => readFileSync(join(dir, 'link.txt'))).toThrow()
    expect(listSourceSkills()[0].installed).toBe(true)
    expect(() => installSourceSkill('nur-skills', 'schreiben')).toThrow(/schon/)
    expect(() => installSourceSkill('nur-skills', 'anders')).toThrow(/gibt es/)
    expect(() => installSourceSkill('unbekannt', 'schreiben')).toThrow(/nicht gefunden/)
  })

  it('Connector übernehmen: ausgeschaltet, Herkunft „Quelle“, Platzhalter fehlen und werden gemeldet', () => {
    const r = installSourceConnector('nur-connectors', 'wetter')
    expect(r.missing).toEqual(['Authorization'])
    expect(r.connector).toMatchObject({ name: 'wetter', transport: 'http', enabled: false, origin: { kind: 'source', label: 'nur-connectors', verified: false } })
    expect(r.connector.headers).toEqual([{ key: 'X-Client', hasValue: true }])
    const l = installSourceConnector('nur-connectors', 'lokal')
    expect(l.missing).toEqual(['API_KEY'])
    expect(listConnectors().find((x) => x.name === 'lokal')).toMatchObject({ command: 'npx', args: ['-y', 'lokal-mcp@1.0.0'], enabled: false })
    // ausgeschaltet: keine Harness bekommt ihn
    expect(getActiveConnectors().some((x) => x.name === 'lokal' || x.name === 'wetter')).toBe(false)
    expect(listSourceConnectors().filter((x) => x.source === 'nur-connectors').every((x) => x.installed)).toBe(true)
    expect(() => installSourceConnector('nur-connectors', 'unsicher')).toThrow(/gibt es/)
  })
})
