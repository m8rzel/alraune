// Device switch: every table is a deliberate decision (take along or exclude with a reason),
// and all project-related feature tables survive pack → import with rewritten paths.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../src/main/db/db'
import { computeMissing, exportBundle, importBundle, planImport } from '../src/main/handoff/bundle'
import { HANDOFF_EXCLUDED_TABLES, TABLE_ORDER, type Row } from '../src/main/handoff/types'
import { makeDevice, setupSource, tempRoot } from './handoff-fixture'

describe('Table coverage', () => {
  it('every table of a freshly migrated DB is exported or excluded with a reason', () => {
    const db = openDatabase(join(tempRoot(), 'frisch.db'))
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((r) => r.name)
    const exported = new Set<string>(TABLE_ORDER)
    const undecided = tables.filter((t) => !exported.has(t) && !(t in HANDOFF_EXCLUDED_TABLES))
    // New table? Add it in handoff/types.ts TABLE_ORDER (+ readTables/PROJECT_SCOPED) or HANDOFF_EXCLUDED_TABLES with a reason.
    expect(undecided).toEqual([])
    for (const t of TABLE_ORDER) expect(tables).toContain(t)
    for (const [t, why] of Object.entries(HANDOFF_EXCLUDED_TABLES)) {
      expect(exported.has(t)).toBe(false)
      expect(why.length).toBeGreaterThan(10)
    }
    db.close()
  })
})

describe('Feature tables in the round trip', () => {
  it('packs all new tables, imports them into a fresh DB and rewrites paths', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    const db = A.repo.db
    const pid = src.projectId
    const tid = src.threadId
    const ts = '2026-12-16T08:00:00.000Z'
    const art = db.prepare('SELECT id FROM artifacts WHERE project_id = ?').get(pid) as { id: string }

    // Version file in the project's artifact folder + an old one outside (directly under <dataDir>/artifacts) + an absolute one in home
    mkdirSync(join(A.dataDir, 'artifacts', pid, art.id, 'v2'), { recursive: true })
    writeFileSync(join(A.dataDir, 'artifacts', pid, art.id, 'v2', 'bericht.html'), '<h1>v2</h1>')
    writeFileSync(join(A.dataDir, 'artifacts', 'alt-bericht.html'), '<h1>alt</h1>')
    mkdirSync(join(A.home, 'Exporte', 'v3'), { recursive: true })
    writeFileSync(join(A.home, 'Exporte', 'v3', 'bericht.html'), '<h1>v3</h1>')
    writeFileSync(join(A.home, 'Exporte', 'v3', 'bild.png'), 'png')
    writeFileSync(join(A.home, 'Exporte', 'fremd.txt'), 'gehört nicht dazu')
    const absV3 = join(A.home, 'Exporte', 'v3', 'bericht.html')

    const ins = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args)
    ins('INSERT INTO project_permissions (project_id, data, updated_at) VALUES (?, ?, ?)', pid, JSON.stringify({ allowDirs: [join(src.projectPath, 'src')], mode: 'ask' }), ts)
    ins('INSERT INTO thread_sessions (thread_id, harness, session_id, updated_at) VALUES (?, ?, ?, ?)', tid, 'codex', 'codex-sitzung-1', ts)
    ins('INSERT INTO browser_origin_grants (project_id, site, created_at, created_by) VALUES (?, ?, ?, ?)', pid, 'https://example.org', ts, 'user')
    ins('INSERT INTO hub_artifact_meta (artifact_id, source, origin_url) VALUES (?, ?, ?)', art.id, 'upload', null)
    ins('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'arv1', art.id, 1, 'html', 'alt-bericht.html', null, ts)
    ins('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'arv2', art.id, 2, 'html', join(pid, art.id, 'v2', 'bericht.html'), 'zweite', ts)
    ins('INSERT INTO hub_artifact_versions (id, artifact_id, version, kind, path, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'arv3', art.id, 3, 'html', absV3, 'absolut', ts)
    ins('INSERT INTO hub_artifact_comments (id, artifact_id, version, body, delivered_to, thread_id, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', 'arc1', art.id, 2, 'Farbe?', 'thread', tid, null, ts)
    ins('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'hd1', pid, 'Konzept', '# Konzept\n', 2, ts, ts)
    ins('INSERT INTO hub_doc_versions (id, doc_id, version, title, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'hdv1', 'hd1', 1, 'Konzept', '# Entwurf\n', 'user', ts)
    ins('INSERT INTO hub_doc_comments (id, doc_id, version, quote, body, resolved, thread_id, sent_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', 'hdc1', 'hd1', 2, 'Konzept', 'Genauer bitte', 0, null, null, ts)
    ins(
      'INSERT INTO hub_schedules (id, project_id, title, frequency, time, weekdays, mode, prompt, enabled, next_run_at, last_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      'sch1', pid, 'Morgenbericht', 'daily', '07:00', '[]', 'coordinator', 'Stand?', 1, '2026-12-01T06:00:00.000Z', '2026-11-30T06:00:00.000Z', ts, ts
    )
    A.repo.setSetting(`threads.fallback.${tid}`, ['codex', 'gemini'])
    A.repo.setSetting(`threads.nextModel.${tid}`, { harness: 'codex', model: 'gpt-5', effort: null })
    A.repo.setSetting('ui.theme', 'dunkel') // global → stays on A
    // Library: pin and folders of this project's artifacts/docs move along, foreign ones don't
    A.repo.setSetting(`library.pin.${art.id}`, { type: 'document', at: ts })
    A.repo.setSetting(`library.folder.${art.id}`, 'Kunden')
    A.repo.setSetting('library.folder.doc:hd1', 'Kunden')
    A.repo.setSetting('library.pin.art_fremd', { type: 'other', at: ts })
    // device-related / account-wide → stays on A
    ins('INSERT INTO location_checks (project_id, location, result_json, checked_at) VALUES (?, ?, ?, ?)', pid, 'docker', '{}', ts)
    ins("INSERT INTO hub_connectors (id, name, transport, created_at, updated_at) VALUES ('c1', 'Jira', 'http', ?, ?)", ts, ts)
    ins("INSERT INTO hub_connector_secrets (connector_id, kind, key, value_enc) VALUES ('c1', 'header', 'Authorization', 'geheim')")

    const bundle = await exportBundle({ repo: A.repo, projectId: pid, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    expect(bundle.data.tables.settings.map((r) => r.key).sort()).toEqual(
      [`threads.fallback.${tid}`, `threads.nextModel.${tid}`, `library.pin.${art.id}`, `library.folder.${art.id}`, 'library.folder.doc:hd1'].sort()
    )
    expect(JSON.stringify(bundle.data)).not.toContain('geheim')
    const artRoots = bundle.data.roots.filter((r) => r.kind === 'artifact-file')
    expect(artRoots.map((r) => r.sourcePath).sort()).toEqual([join(A.dataDir, 'artifacts'), join(A.home, 'Exporte', 'v3')].sort())
    // v2 lives in the project's artifact folder (already transferred); v3 as a whole version folder, old only as a file
    const byRoot = (p: string) => artRoots.find((r) => r.sourcePath === p)!.key
    expect(bundle.manifest.map((e) => e.path).filter((p) => p.startsWith('art-')).sort()).toEqual(
      [byRoot(join(A.dataDir, 'artifacts')), `${byRoot(join(A.dataDir, 'artifacts'))}/alt-bericht.html`, byRoot(join(A.home, 'Exporte', 'v3')), `${byRoot(join(A.home, 'Exporte', 'v3'))}/bericht.html`, `${byRoot(join(A.home, 'Exporte', 'v3'))}/bild.png`].sort()
    )

    // Target: fresh DB, different project path
    const target = { home: B.home, dataDir: B.dataDir, projectPath: join(B.home, 'woanders', 'demo') }
    const plan = planImport(bundle.data, target, B.repo)
    const blobDir = join(B.dataDir, 'handoff', 'blobs')
    mkdirSync(blobDir, { recursive: true })
    for (const m of await computeMissing(bundle.manifest, plan, blobDir)) {
      const e = bundle.manifest.find((x) => x.sha256 === m.sha256)!
      copyFileSync(bundle.sourcePathOf(e.path), join(blobDir, m.sha256))
    }
    await importBundle({ data: bundle.data, manifest: bundle.manifest, blobDir, plan }, target, B.repo)

    const rows = (d: typeof db, sql: string, ...args: unknown[]) => d.prepare(sql).all(...args) as Row[]
    const bdb = B.repo.db
    for (const [t, where] of [
      ['thread_sessions', 'thread_id = ?'],
      ['browser_origin_grants', 'project_id = ?'],
      ['hub_docs', 'project_id = ?'],
      ['hub_doc_comments', "doc_id = 'hd1' AND ? IS NOT NULL"],
      ['hub_doc_versions', "doc_id = 'hd1' AND ? IS NOT NULL"],
      ['hub_artifact_meta', "artifact_id IN (SELECT id FROM artifacts WHERE project_id = ?)"],
      ['hub_artifact_comments', "artifact_id IN (SELECT id FROM artifacts WHERE project_id = ?)"]
    ] as const) {
      const arg = t === 'thread_sessions' ? tid : pid
      expect((rows(bdb, `SELECT * FROM ${t} WHERE ${where}`, arg)), t).toEqual(rows(db, `SELECT * FROM ${t} WHERE ${where}`, arg))
      expect(rows(bdb, `SELECT * FROM ${t} WHERE ${where}`, arg).length, t).toBeGreaterThan(0)
    }
    // Paths rewritten
    const perm = JSON.parse((bdb.prepare('SELECT data FROM project_permissions WHERE project_id = ?').get(pid) as Row).data as string)
    expect(perm).toEqual({ allowDirs: [join(target.projectPath, 'src')], mode: 'ask' })
    const versions = rows(bdb, 'SELECT id, path FROM hub_artifact_versions ORDER BY version')
    expect(versions).toEqual([
      { id: 'arv1', path: 'alt-bericht.html' },
      { id: 'arv2', path: join(pid, art.id, 'v2', 'bericht.html') },
      { id: 'arv3', path: join(B.home, 'Exporte', 'v3', 'bericht.html') }
    ])
    // Version files are where the paths point
    expect(readFileSync(join(B.dataDir, 'artifacts', 'alt-bericht.html'), 'utf8')).toBe('<h1>alt</h1>')
    expect(readFileSync(join(B.dataDir, 'artifacts', pid, art.id, 'v2', 'bericht.html'), 'utf8')).toBe('<h1>v2</h1>')
    expect(readFileSync(join(B.home, 'Exporte', 'v3', 'bericht.html'), 'utf8')).toBe('<h1>v3</h1>')
    expect(existsSync(join(B.home, 'Exporte', 'v3', 'bild.png'))).toBe(true)
    expect(existsSync(join(B.home, 'Exporte', 'fremd.txt'))).toBe(false)
    // A scheduled task belongs to its computer: it neither moves along silently nor touches those of the target
    expect(bundle.data.tables).not.toHaveProperty('hub_schedules')
    expect(rows(bdb, 'SELECT id FROM hub_schedules')).toEqual([])
    expect(rows(db, "SELECT id FROM hub_schedules WHERE id = 'sch1'")).toHaveLength(1)
    bdb.prepare("INSERT INTO hub_schedules (id, project_id, title, frequency, time, weekdays, mode, prompt, enabled, created_at, updated_at) VALUES ('schB', ?, 'B', 'daily', '08:00', '[]', 'coordinator', 'x', 1, ?, ?)").run(pid, ts, ts)
    // Thread settings come along, global ones don't
    expect(B.repo.getSetting(`threads.fallback.${tid}`, null)).toEqual(['codex', 'gemini'])
    expect(B.repo.getSetting(`threads.nextModel.${tid}`, null)).toEqual({ harness: 'codex', model: 'gpt-5', effort: null })
    expect(B.repo.getSetting('ui.theme', null)).toBeNull()
    expect(B.repo.getSetting(`library.pin.${art.id}`, null)).toEqual({ type: 'document', at: ts })
    expect(B.repo.getSetting(`library.folder.${art.id}`, null)).toBe('Kunden')
    expect(B.repo.getSetting('library.folder.doc:hd1', null)).toBe('Kunden')
    expect(B.repo.getSetting('library.pin.art_fremd', null)).toBeNull()
    // Excluded
    for (const t of ['location_checks', 'hub_connector_secrets']) expect(rows(bdb, `SELECT * FROM ${t}`), t).toEqual([])
    // Connector definition comes along as library since v3 (switched off, own ID, without secrets)
    expect(rows(bdb, 'SELECT name, enabled FROM hub_connectors')).toEqual([{ name: 'Jira', enabled: 0 }])

    // Second switch with deleted rows: stale rows on the target disappear, composite keys included
    db.prepare("DELETE FROM browser_origin_grants WHERE site = 'https://example.org'").run()
    db.prepare("DELETE FROM hub_doc_comments WHERE id = 'hdc1'").run()
    A.repo.setSetting(`threads.nextModel.${tid}`, null)
    db.prepare('DELETE FROM settings WHERE key = ?').run(`threads.nextModel.${tid}`)
    db.prepare('DELETE FROM settings WHERE key = ?').run(`library.pin.${art.id}`)
    const again = await exportBundle({ repo: A.repo, projectId: pid, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    const plan2 = planImport(again.data, target, B.repo)
    for (const m of await computeMissing(again.manifest, plan2, blobDir)) {
      const e = again.manifest.find((x) => x.sha256 === m.sha256)!
      copyFileSync(again.sourcePathOf(e.path), join(blobDir, m.sha256))
    }
    await importBundle({ data: again.data, manifest: again.manifest, blobDir, plan: plan2 }, target, B.repo)
    expect(rows(bdb, 'SELECT * FROM browser_origin_grants')).toEqual([])
    expect(rows(bdb, 'SELECT id FROM hub_schedules')).toEqual([{ id: 'schB' }])
    expect(rows(bdb, 'SELECT * FROM hub_doc_comments')).toEqual([])
    expect(B.repo.getSetting(`threads.nextModel.${tid}`, 'weg')).toBe('weg')
    expect(B.repo.getSetting(`threads.fallback.${tid}`, null)).toEqual(['codex', 'gemini'])
    // Removed pin disappears on the target, folder stays
    expect(B.repo.getSetting(`library.pin.${art.id}`, 'weg')).toBe('weg')
    expect(B.repo.getSetting(`library.folder.${art.id}`, null)).toBe('Kunden')
  })

  it('older source device without new tables deletes nothing on the target', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    const target = { home: B.home, dataDir: B.dataDir, projectPath: join(B.home, 'demo') }
    const blobDir = join(B.dataDir, 'handoff', 'blobs')
    mkdirSync(blobDir, { recursive: true })
    const plan = planImport(bundle.data, target, B.repo)
    for (const m of await computeMissing(bundle.manifest, plan, blobDir)) {
      const e = bundle.manifest.find((x) => x.sha256 === m.sha256)!
      copyFileSync(bundle.sourcePathOf(e.path), join(blobDir, m.sha256))
    }
    await importBundle({ data: bundle.data, manifest: bundle.manifest, blobDir, plan }, target, B.repo)
    const ts = '2026-12-16T08:00:00.000Z'
    B.repo.db.prepare('INSERT INTO hub_docs (id, project_id, title, content, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('hdB', src.projectId, 'Nur auf B', '', 1, ts, ts)
    const old = structuredClone(bundle.data) as typeof bundle.data
    delete (old.tables as Partial<typeof old.tables>).hub_docs
    await importBundle({ data: old, manifest: bundle.manifest, blobDir, plan }, target, B.repo)
    expect(B.repo.db.prepare("SELECT id FROM hub_docs WHERE id = 'hdB'").get()).toBeTruthy()
  })
})
