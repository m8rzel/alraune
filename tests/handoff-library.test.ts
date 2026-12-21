// Gerätewechsel v3: Bibliothek (Skills, Plugins, Connectors ohne Geheimnisse), Auswahl je Projekt/Thread,
// Rechte-Stufe. Hin und zurück darf die Gerätesache der Quelle (ID, enabled, Token, Definition) nicht ändern.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeMissing, exportBundle, importBundle, planImport } from '../src/main/handoff/bundle'
import { makeDevice, setupSource, tempRoot, type Device } from './handoff-fixture'

const now = '2026-12-18T08:00:00.000Z'

function addSkill(d: Device, name: string, body = 'Tut etwas'): void {
  const dir = join(d.dataDir, 'skills', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${body}\n---\n${body}\n`)
  d.repo.db
    .prepare("INSERT INTO hub_skills (name, description, source, enabled, off_harnesses, created_at, updated_at) VALUES (?, ?, 'eigene', 1, '[]', ?, ?)")
    .run(name, body, now, now)
}

function addPlugin(d: Device, name: string, market: string, withHooks: boolean): void {
  const dir = join(d.dataDir, 'plugins', market, name)
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true })
  mkdirSync(join(dir, 'commands'), { recursive: true })
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name, version: '1.0.0', description: 'Test' }))
  writeFileSync(join(dir, 'commands', 'hallo.md'), 'Sag hallo\n')
  if (withHooks) {
    mkdirSync(join(dir, 'hooks'), { recursive: true })
    writeFileSync(join(dir, 'hooks', 'hooks.json'), '{}')
  }
  d.repo.db
    .prepare(
      "INSERT INTO hub_plugins (id, name, marketplace, version, description, source, enabled, off_harnesses, created_at, updated_at) VALUES (?, ?, ?, '1.0.0', 'Test', '{}', 1, '[]', ?, ?)"
    )
    .run(`${name}@${market}`, name, market, now, now)
}

function addConnector(
  d: Device,
  id: string,
  name: string,
  o: { command?: string; args?: string[]; scope?: 'all' | 'only'; enabled?: boolean; oauth?: boolean } = {}
): void {
  d.repo.db
    .prepare(
      `INSERT INTO hub_connectors (id, name, transport, url, command, args, enabled, status, auth, auth_meta, scope, disabled_tools, off_harnesses, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?, ?, '["loeschen"]', '[]', ?, ?)`
    )
    .run(
      id,
      name,
      o.command ? 'stdio' : 'http',
      o.command ? null : 'https://mcp.example.com/mcp',
      o.command ?? null,
      JSON.stringify(o.args ?? []),
      o.enabled === false ? 0 : 1,
      o.oauth ? 'oauth' : 'none',
      JSON.stringify(o.oauth ? { clientId: 'oeffentlich-123', hasRefreshToken: true } : {}),
      o.scope ?? 'all',
      now,
      now
    )
  const put = d.repo.db.prepare('INSERT INTO hub_connector_secrets (connector_id, kind, key, value_enc) VALUES (?, ?, ?, ?)')
  put.run(id, 'header', 'Authorization', 'GEHEIM-HEADER')
  put.run(id, 'env', 'API_KEY', 'GEHEIM-ENV')
  if (o.oauth) put.run(id, 'oauth', 'tokens', 'GEHEIM-TOKEN')
  if (o.oauth) put.run(id, 'client', 'secret', 'GEHEIM-CLIENT-SECRET')
}

async function transfer(from: Device, to: Device, projectId: string, resumeThreadIds: string[] = []) {
  const bundle = await exportBundle({ repo: from.repo, projectId, dataDir: from.dataDir, home: from.home, deviceName: from.name, resumeThreadIds })
  const target = { home: to.home, dataDir: to.dataDir }
  const plan = planImport(bundle.data, target, to.repo)
  const blobDir = join(to.dataDir, 'handoff', 'blobs')
  mkdirSync(blobDir, { recursive: true })
  const missing = await computeMissing(bundle.manifest, plan, blobDir)
  for (const m of missing) {
    const e = bundle.manifest.find((x) => x.sha256 === m.sha256)!
    copyFileSync(bundle.sourcePathOf(e.path), join(blobDir, m.sha256))
  }
  const result = await importBundle({ data: bundle.data, manifest: bundle.manifest, blobDir, plan }, target, to.repo)
  return { bundle, result, missing, plan }
}

const setting = (d: Device, key: string) => d.repo.getSetting<unknown>(key, null)

describe('Gerätewechsel v3: Bibliothek und Auswahl', () => {
  it('nimmt genutzte Skills/Plugins/Connectors mit, ohne Geheimnisse, und spiegelt die Auswahl per Name', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    addSkill(A, 'review-hilfe')
    addPlugin(A, 'werkzeug', 'markt', false)
    addPlugin(A, 'hakig', 'markt', true)
    addConnector(A, 'con_A1', 'docs', { oauth: true })
    addConnector(A, 'con_A2', 'lokal', { command: join(A.home, 'bin', 'server'), args: [join(A.home, 'cfg.json'), '--port', '3'], scope: 'only' })
    addConnector(A, 'con_A3', 'fremd', { scope: 'only' })
    A.repo.db.prepare("INSERT INTO hub_connector_scopes (connector_id, project_id, mode) VALUES ('con_A2', ?, 'only')").run(src.projectId)
    A.repo.setSetting(`threads.connectorsOff.${src.threadId}`, ['con_A1'])
    A.repo.setSetting(`projects.coordinatorConnectors.${src.projectId}`, ['con_A2'])
    A.repo.setSetting(`threads.skillsOff.${src.threadId}`, ['review-hilfe'])
    A.repo.setSetting(`threads.pluginsOff.${src.threadId}`, ['werkzeug@markt'])
    A.repo.setSetting(`drafts.skillsOff.${src.projectId}`, ['review-hilfe'])
    A.repo.setSetting(`drafts.pluginsOff.${src.projectId}`, ['hakig@markt'])
    A.repo.setSetting(`drafts.connectorsOff.${src.projectId}`, ['con_A1'])
    A.repo.setSetting(`projects.coordinatorSkillsOff.${src.projectId}`, ['review-hilfe'])
    A.repo.setSetting('ui.theme', 'dark')
    A.repo.setSetting(`threads.harnessModel.${src.threadId}.codex`, 'gpt-x')
    A.repo.setSetting(`permissions.level.${src.projectId}`, 'free')
    A.repo.setSetting(`mcp.alwaysAllow.${src.threadId}`, ['design_create'])

    const { bundle, result } = await transfer(A, B, src.projectId)
    const json = JSON.stringify(bundle.data)
    expect(json).not.toContain('GEHEIM')
    expect(bundle.data.library!.connectors.map((c) => c.name)).toEqual(['docs', 'lokal']) // „fremd“ gilt hier nicht
    expect(bundle.data.library!.connectorPicks[`threads.connectorsOff.${src.threadId}`]).toEqual(['docs'])

    // Skills/Plugins am Ziel
    expect(existsSync(join(B.dataDir, 'skills', 'review-hilfe', 'SKILL.md'))).toBe(true)
    const skill = B.repo.db.prepare('SELECT * FROM hub_skills WHERE name = ?').get('review-hilfe') as { enabled: number; source: string }
    expect(skill.enabled).toBe(1)
    expect(skill.source).toBe('A')
    const plugins = B.repo.db.prepare('SELECT id, enabled FROM hub_plugins ORDER BY id').all() as { id: string; enabled: number }[]
    expect(plugins).toEqual([
      { id: 'hakig@markt', enabled: 0 },
      { id: 'werkzeug@markt', enabled: 1 }
    ])
    expect(readFileSync(join(B.dataDir, 'plugins', 'markt', 'werkzeug', 'commands', 'hallo.md'), 'utf8')).toBe('Sag hallo\n')

    // Connectors: aus, ohne Geheimnisse, Client-ID öffentlich, Pfade umgeschrieben, Hinweis gesetzt
    const cons = B.repo.db.prepare('SELECT * FROM hub_connectors ORDER BY name').all() as Record<string, string | number>[]
    expect(cons.map((c) => [c.name, c.enabled, c.scope])).toEqual([
      ['docs', 0, 'all'],
      ['lokal', 0, 'only']
    ])
    const lokal = cons[1]
    expect(String(lokal.command)).toBe(join(B.home, 'bin', 'server'))
    expect(JSON.parse(String(lokal.args))).toEqual([join(B.home, 'cfg.json'), '--port', '3'])
    expect(JSON.parse(String(cons[0].auth_meta))).toEqual({ clientId: 'oeffentlich-123' })
    // Client-Secret wandert nicht, der Hinweis nennt es aber
    expect(setting(B, `connectors.handoffNote.${cons[0].id}`)).toMatchObject({ masked: ['OAuth-Client-Secret'] })
    expect(JSON.parse(String(cons[0].disabled_tools))).toEqual(['loeschen'])
    expect(B.repo.db.prepare('SELECT COUNT(*) AS n FROM hub_connector_secrets').get()).toEqual({ n: 0 })
    expect(setting(B, `connectors.handoffNote.${lokal.id}`)).toMatchObject({ from: 'A', headers: ['Authorization'], env: ['API_KEY'] })
    // Projekt-Freischaltung in der Bedeutung des Ziels
    expect(B.repo.db.prepare('SELECT mode FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?').get(lokal.id, src.projectId)).toEqual({
      mode: 'only'
    })
    // Auswahl per Name auf die IDs des Ziels
    expect(setting(B, `threads.connectorsOff.${src.threadId}`)).toEqual([cons[0].id])
    expect(setting(B, `projects.coordinatorConnectors.${src.projectId}`)).toEqual([lokal.id])
    // einfache Schlüssel
    expect(setting(B, `threads.skillsOff.${src.threadId}`)).toEqual(['review-hilfe'])
    expect(setting(B, `threads.pluginsOff.${src.threadId}`)).toEqual(['werkzeug@markt'])
    expect(setting(B, `drafts.skillsOff.${src.projectId}`)).toEqual(['review-hilfe'])
    expect(setting(B, `drafts.pluginsOff.${src.projectId}`)).toEqual(['hakig@markt'])
    expect(setting(B, `drafts.connectorsOff.${src.projectId}`)).toEqual([cons[0].id])
    expect(setting(B, `projects.coordinatorSkillsOff.${src.projectId}`)).toEqual(['review-hilfe'])
    expect(setting(B, 'ui.theme')).toBeNull()
    expect(setting(B, `threads.harnessModel.${src.threadId}.codex`)).toBe('gpt-x')
    expect(setting(B, `permissions.level.${src.projectId}`)).toBe('free')
    expect(setting(B, `mcp.alwaysAllow.${src.threadId}`)).toEqual(['design_create'])
    expect(result.warnings.some((w) => w.includes('docs, lokal'))).toBe(true)
  })

  it('hin und zurück: Quelle behält ID, enabled, Token und Definition; Auswahl kommt geändert zurück', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    addConnector(A, 'con_A1', 'docs', { oauth: true })
    A.repo.setSetting(`threads.connectorsOff.${src.threadId}`, ['con_A1'])
    const before = A.repo.db.prepare('SELECT * FROM hub_connectors').all()
    const secretsBefore = A.repo.db.prepare('SELECT * FROM hub_connector_secrets ORDER BY kind, key').all()

    await transfer(A, B, src.projectId)
    const bId = (B.repo.db.prepare("SELECT id FROM hub_connectors WHERE name = 'docs'").get() as { id: string }).id
    // Drüben: Connector im Thread wieder an, im Projekt aus, Rechte-Stufe geändert
    B.repo.setSetting(`threads.connectorsOff.${src.threadId}`, [])
    B.repo.db.prepare("INSERT INTO hub_connector_scopes (connector_id, project_id, mode) VALUES (?, ?, 'off')").run(bId, src.projectId)
    B.repo.setSetting(`permissions.level.${src.projectId}`, 'ask')
    // Projekt wieder „aktiv“ machen wie nach einem echten Wechsel (Sperre liegt sonst auf A)
    await transfer(B, A, src.projectId)

    expect(A.repo.db.prepare('SELECT * FROM hub_connectors').all()).toEqual(before)
    expect(A.repo.db.prepare('SELECT * FROM hub_connector_secrets ORDER BY kind, key').all()).toEqual(secretsBefore)
    expect(setting(A, 'connectors.handoffNote.con_A1')).toBeNull()
    expect(setting(A, `threads.connectorsOff.${src.threadId}`)).toEqual([])
    expect(A.repo.db.prepare('SELECT mode FROM hub_connector_scopes WHERE connector_id = ? AND project_id = ?').get('con_A1', src.projectId)).toEqual({
      mode: 'off'
    })
    expect(setting(A, `permissions.level.${src.projectId}`)).toBe('ask')
  })

  it('Namensgleichheit: Ziel gewinnt, Dateien des Ziels bleiben unangetastet und werden nicht angefordert', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    addSkill(A, 'gemeinsam', 'Version A')
    addSkill(B, 'gemeinsam', 'Version B')
    addConnector(A, 'con_A1', 'docs', { command: '/opt/a' })
    addConnector(B, 'con_B1', 'docs', { command: '/opt/b', enabled: false })
    const { missing, plan, bundle } = await transfer(A, B, src.projectId)
    expect(readFileSync(join(B.dataDir, 'skills', 'gemeinsam', 'SKILL.md'), 'utf8')).toContain('Version B')
    // Skill-Datei der Quelle wird weder angefordert noch geschrieben
    expect(plan.skipRoots).toContain('skill-1')
    const skillFile = bundle.manifest.find((e) => e.path === 'skill-1/SKILL.md')!
    expect(missing.some((m) => m.sha256 === skillFile.sha256)).toBe(false)
    const con = B.repo.db.prepare('SELECT command, enabled FROM hub_connectors').all()
    expect(con).toEqual([{ command: '/opt/b', enabled: 0 }])
    expect(B.repo.db.prepare('SELECT COUNT(*) AS n FROM hub_connector_secrets').get()).toEqual({ n: 2 })
    expect(setting(B, 'connectors.handoffNote.con_B1')).toBeNull()
  })

  it('Quelle v2 (ohne Bibliothek): Ziel lässt Bibliothek und neue Schlüssel stehen', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    await transfer(A, B, src.projectId)
    B.repo.setSetting(`permissions.level.${src.projectId}`, 'free')
    addSkill(B, 'nur-b')
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    const data = { ...bundle.data, protocol: 2, library: undefined, roots: bundle.data.roots.filter((r) => r.kind !== 'skill' && r.kind !== 'plugin') }
    const target = { home: B.home, dataDir: B.dataDir }
    const plan = planImport(data, target, B.repo)
    const blobDir = join(B.dataDir, 'handoff', 'blobs2')
    mkdirSync(blobDir, { recursive: true })
    for (const m of await computeMissing(bundle.manifest, plan, blobDir)) {
      const e = bundle.manifest.find((x) => x.sha256 === m.sha256)!
      copyFileSync(bundle.sourcePathOf(e.path), join(blobDir, m.sha256))
    }
    await importBundle({ data, manifest: bundle.manifest, blobDir, plan }, target, B.repo)
    expect(setting(B, `permissions.level.${src.projectId}`)).toBe('free')
    expect(B.repo.db.prepare("SELECT name FROM hub_skills WHERE name = 'nur-b'").get()).toBeTruthy()
  })

  it('leert Zugangsdaten in Adresse und Argumenten und vermerkt sie am Ziel', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    addConnector(A, 'con_A1', 'web', {})
    A.repo.db.prepare("UPDATE hub_connectors SET url = 'https://mcp.example.com/mcp?api_key=GEHEIM-Q&region=eu' WHERE id = 'con_A1'").run()
    addConnector(A, 'con_A2', 'lokal', { command: 'npx', args: ['-y', 'server', '--token=GEHEIM-A', '--api-key', 'GEHEIM-B', '--port', '3'] })
    addConnector(A, 'con_A3', 'remote', {
      command: 'npx',
      args: [
        'mcp-remote',
        'https://h.example/mcp?api_key=GEHEIM-C',
        '--header',
        'Authorization: Bearer GEHEIM-D',
        '--header',
        'X-Region: eu',
        '-e',
        'GITHUB_TOKEN=GEHEIM-E',
        '--url=https://u:GEHEIM-F@h.example/x?token=GEHEIM-G',
        '--header=Authorization:${AUTH}',
        '--header=X-Api-Key: GEHEIM-H',
        '--token=https://h.example/s/GEHEIM-I/'
      ]
    })
    const { bundle } = await transfer(A, B, src.projectId)
    expect(JSON.stringify(bundle.data)).not.toContain('GEHEIM')
    const rows = B.repo.db.prepare('SELECT id, name, url, args FROM hub_connectors ORDER BY name').all() as Record<string, string>[]
    expect(JSON.parse(rows[0].args)).toEqual(['-y', 'server', '--token=', '--api-key', '', '--port', '3'])
    expect(JSON.parse(rows[1].args)).toEqual([
      'mcp-remote',
      'https://h.example/mcp?api_key=',
      '--header',
      'Authorization:',
      '--header',
      'X-Region: eu',
      '-e',
      'GITHUB_TOKEN=',
      '--url=https://h.example/x?token=',
      '--header=Authorization:${AUTH}',
      '--header=X-Api-Key:',
      '--token='
    ])
    expect(setting(B, `connectors.handoffNote.${rows[1].id}`)).toMatchObject({
      masked: ['?api_key', 'Authorization', 'GITHUB_TOKEN', '?token', 'credentials in the URL', 'X-Api-Key', '--token']
    })
    rows.splice(1, 1)
    expect(rows[1].url).toBe('https://mcp.example.com/mcp?api_key=&region=eu')
    expect(setting(B, `connectors.handoffNote.${rows[0].id}`)).toMatchObject({ masked: ['--token', '--api-key'] })
    expect(setting(B, `connectors.handoffNote.${rows[1].id}`)).toMatchObject({ masked: ['?api_key'] })
  })

  it('weist Bibliotheksnamen ab, die aus dem Ordner führen', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    const target = { home: B.home, dataDir: B.dataDir }
    const evil = (lib: object) => ({ ...bundle.data, library: { skills: [], plugins: [], connectors: [], connectorPicks: {}, ...lib } })
    expect(() => planImport(evil({ skills: [{ name: '../../x', description: '', rootKey: 'skill-x' }] }) as never, target, B.repo)).toThrow(/Skill-Name/)
    expect(() =>
      planImport(evil({ plugins: [{ id: 'a@..', name: 'a', marketplace: '..', version: null, description: '', rootKey: 'p' }] }) as never, target, B.repo)
    ).toThrow(/Plugin/)
    const con = {
      name: 'x',
      transport: 'http',
      url: null,
      command: null,
      args: [],
      auth: 'none',
      clientId: null,
      scope: 'all',
      disabledTools: [],
      offHarnesses: [],
      headerKeys: [],
      envKeys: [],
      activeInProject: true
    }
    expect(() => planImport(evil({ connectors: [{ ...con, transport: 'ftp' }] }) as never, target, B.repo)).toThrow(/Connector/)
    expect(() => planImport(evil({ connectors: [{ ...con, args: [1] }] }) as never, target, B.repo)).toThrow(/Connector/)
    expect(() => planImport(evil({ connectors: [{ ...con, scope: 'x' }] }) as never, target, B.repo)).toThrow(/Connector/)
    expect(() => planImport(evil({ connectors: [{ ...con, auth: 'x' }] }) as never, target, B.repo)).toThrow(/Connector/)
    expect(() => planImport(evil({ connectorPicks: { k: [1] } }) as never, target, B.repo)).toThrow(/Auswahl/)
  })

  it('verwaister Ordner am Ziel: dessen Inhalt gilt, Eintrag wird angelegt', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    addSkill(A, 'waise', 'Version A')
    mkdirSync(join(B.dataDir, 'skills', 'waise'), { recursive: true })
    writeFileSync(join(B.dataDir, 'skills', 'waise', 'SKILL.md'), 'Version B\n')
    const { result } = await transfer(A, B, src.projectId)
    expect(readFileSync(join(B.dataDir, 'skills', 'waise', 'SKILL.md'), 'utf8')).toBe('Version B\n')
    expect(B.repo.db.prepare("SELECT name FROM hub_skills WHERE name = 'waise'").get()).toBeTruthy()
    expect(result.warnings.some((w) => w.includes('waise') && w.includes('gab es hier schon'))).toBe(true)
  })

  it('„Ohne Projekt“ wandert nur als einzelne Chats (siehe handoff-inbox.test.ts)', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    await expect(exportBundle({ repo: A.repo, projectId: 'prj_inbox', dataDir: A.dataDir, home: A.home, deviceName: 'A' })).rejects.toThrow(/Keine Chats ohne Projekt/)
  })
})
