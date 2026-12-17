// Export/Import ohne Netz sowie Pfad-Werkzeuge.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeMissing, exportBundle, importBundle, planImport } from '../src/main/handoff/bundle'
import { claudeProjectDirName, rewritePath, rewriteText, sortRules, splitManifestPath } from '../src/main/handoff/paths'
import { git, makeDevice, setupSource, tempRoot } from './handoff-fixture'

describe('Pfad-Werkzeuge', () => {
  it('kodiert Arbeitsordner wie Claude Code', () => {
    expect(claudeProjectDirName('/Users/m/.crew/dev')).toBe('-Users-m--crew-dev')
    expect(claudeProjectDirName('/Users/m/Library/Application Support/x')).toBe('-Users-m-Library-Application-Support-x')
  })
  it('schreibt Pfade nur an Grenzen um, längste Regel zuerst', () => {
    const rules = sortRules([
      { from: '/home/a', to: '/home/b' },
      { from: '/home/a/proj', to: '/x/proj' }
    ])
    expect(rewritePath('/home/a/proj/src', rules)).toBe('/x/proj/src')
    expect(rewritePath('/home/a/other', rules)).toBe('/home/b/other')
    expect(rewritePath('/home/ab', rules)).toBe('/home/ab')
    expect(rewriteText('{"cwd":"/home/a/proj","p":"/home/ab"}', rules)).toBe('{"cwd":"/x/proj","p":"/home/ab"}')
    // Grenze gilt für jede Regel (nicht nur die letzte der Alternation): Geschwisterordner bleiben unberührt
    expect(rewriteText('/home/a/proj-2/x und /home/a/proj/y', rules)).toBe('/home/b/proj-2/x und /x/proj/y')
  })
  it('weist Ausbruchsversuche im Manifest ab', () => {
    expect(() => splitManifestPath('project/../../etc/passwd')).toThrow()
    expect(() => splitManifestPath('/etc/passwd')).toThrow()
    expect(splitManifestPath('project/src/a.ts')).toEqual({ key: 'project', rel: 'src/a.ts' })
  })
})

describe('Arbeitsstand packen und einspielen', () => {
  it('Export enthält Tabellen, Wurzeln, Transkripte, keine Logins; Import mit explizitem Pfad', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    // Werkzeug-Nachricht mit Pfaden im Text und in eingebettetem JSON (meta.input ist selbst eine JSON-Zeichenkette)
    const wtFile = join(src.worktreePath, 'src', 'app.ts')
    const toolMsg = A.repo.addMessage({
      projectId: src.projectId,
      threadId: src.threadId,
      role: 'thread',
      kind: 'tool_result',
      content: `Datei ${wtFile} geschrieben; ${src.projectPath}-fremd bleibt`,
      meta: { name: 'Write', input: JSON.stringify({ file_path: wtFile }), cwd: src.projectPath }
    })
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })

    expect(bundle.data.roots.map((r) => r.kind).sort()).toEqual(['artifacts', 'claude', 'claude', 'project', 'worktree'])
    expect(bundle.manifest.some((e) => e.path.includes('node_modules'))).toBe(false)
    expect(bundle.manifest.some((e) => e.path.endsWith('fremde-sitzung.jsonl'))).toBe(false)
    expect(bundle.manifest.some((e) => e.path.includes('.claude.json'))).toBe(false)
    expect(bundle.data.notes.sensitiveFiles).toEqual(['project/.env'])
    expect(bundle.data.tables.routing_rules).toHaveLength(2)
    expect(bundle.data.tables.memory_docs.some((d) => d.project_id === null)).toBe(true)

    // Ziel hat ein eigenes globales Dokument mit gleichem Slug (andere ID, älter) → Inhalt wird übernommen
    B.repo.createDoc(null, 'Globale Notiz', 'memory', 'alt', 'user', 'globale-notiz')
    B.repo.db.prepare("UPDATE memory_docs SET updated_at = '2000-01-01T00:00:00.000Z' WHERE slug = 'globale-notiz'").run()

    const target = { home: B.home, dataDir: B.dataDir, projectPath: join(B.home, 'woanders', 'demo-kopie') }
    const plan = planImport(bundle.data, target, B.repo)
    const blobDir = join(B.dataDir, 'handoff', 'blobs')
    mkdirSync(blobDir, { recursive: true })
    const missing = await computeMissing(bundle.manifest, plan, blobDir)
    for (const m of missing) {
      const e = bundle.manifest.find((x) => x.sha256 === m.sha256)!
      copyFileSync(bundle.sourcePathOf(e.path), join(blobDir, m.sha256))
    }
    const r = await importBundle({ data: bundle.data, manifest: bundle.manifest, blobDir, plan }, target, B.repo)
    expect(r.projectPath).toBe(target.projectPath)
    expect(B.repo.getProject(src.projectId)!.path).toBe(target.projectPath)
    expect(git(target.projectPath, 'status', '--porcelain')).toBe(git(src.projectPath, 'status', '--porcelain'))
    expect(B.repo.getDocBySlug(null, 'globale-notiz')!.content).toBe('Gilt überall')
    const wtB = B.repo.getThread(src.threadId)!.worktreePath!
    const moved = B.repo.db.prepare('SELECT content, meta FROM messages WHERE id = ?').get(toolMsg.id) as { content: string; meta: string }
    // Geschwisterordner „demo-fremd“ ist nicht das Projekt → nur die Home-Regel greift
    expect(moved.content).toBe(`Datei ${join(wtB, 'src', 'app.ts')} geschrieben; ${join(B.home, 'Projekte', 'demo')}-fremd bleibt`)
    const meta = JSON.parse(moved.meta) as { input: string; cwd: string }
    expect(meta.cwd).toBe(target.projectPath)
    expect(JSON.parse(meta.input)).toEqual({ file_path: join(wtB, 'src', 'app.ts') })
    expect(B.repo.listDocs(null).filter((d) => d.slug === 'globale-notiz')).toHaveLength(1)

    // Erneuter Abgleich: nichts fehlt mehr außer angepassten Verweisen/Transkripten und dem von git status aufgefrischten Index
    const again = await computeMissing(bundle.manifest, plan, join(root, 'leer'))
    const paths = again.map((m) => bundle.manifest.find((e) => e.sha256 === m.sha256)!.path)
    expect(paths.filter((p) => !(p.startsWith('claude-') || p.endsWith('/gitdir') || p.endsWith('/.git') || p === 'project/.git/index'))).toEqual([])
  })

  it('belegter fremder Zielordner wird nicht überschrieben', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    mkdirSync(join(B.home, 'Projekte', 'demo'), { recursive: true })
    copyFileSync(join(src.projectPath, 'README.md'), join(B.home, 'Projekte', 'demo', 'fremd.md'))
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    const plan = planImport(bundle.data, { home: B.home, dataDir: B.dataDir }, B.repo)
    expect(plan.projectPath).toBe(join(B.home, 'Projekte', 'demo-2'))
    expect(existsSync(join(B.home, 'Projekte', 'demo', 'fremd.md'))).toBe(true)
    expect(readFileSync(join(B.home, 'Projekte', 'demo', 'fremd.md'), 'utf8')).toBe('# Demo\n\nGeändert, nicht committet.\n')
  })

  it('lehnt nicht-lokale Arbeitsorte ab', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const src = setupSource(A)
    A.repo.updateProject(src.projectId, { location: 'ssh:vps' })
    await expect(exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })).rejects.toThrow(/Arbeitsort/)
  })
})
