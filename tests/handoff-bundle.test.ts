// Export/Import ohne Netz sowie Pfad-Werkzeuge.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { joinAttachments, splitAttachments } from '@shared/attachments'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeMissing, exportBundle, importBundle, planImport } from '../src/main/handoff/bundle'
import { handoffContextKey, resumeAfterHandoff } from '../src/main/handoff/resume'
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

  it('Anhänge aus Nutzernachrichten ziehen mit, Pfade in der Nachricht zeigen aufs Ziel', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    const dir = join(A.dataDir, 'attachments', src.projectId, '2026-12', 'ab12cd34ef56')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'Angebot.pdf')
    writeFileSync(file, '%PDF-1.4 demo')
    const msg = A.repo.addMessage({ projectId: src.projectId, threadId: null, role: 'user', kind: 'text', content: joinAttachments('Lies das', [{ kind: 'file', path: file }]), meta: {} })
    // Ein Pfad direkt in einem Sammelordner (von Hand geschrieben) nimmt nicht den ganzen Ordner mit
    mkdirSync(join(A.dataDir, 'attachments', '_'), { recursive: true })
    writeFileSync(join(A.dataDir, 'attachments', '_', 'fremd.pdf'), 'x')
    writeFileSync(join(A.dataDir, 'attachments', '_', 'anderer-chat.pdf'), 'y')
    A.repo.addMessage({ projectId: src.projectId, threadId: null, role: 'user', kind: 'text', content: joinAttachments('Hier', [{ kind: 'file', path: join(A.dataDir, 'attachments', '_', 'fremd.pdf') }]), meta: {} })
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    expect(bundle.manifest.some((e) => e.path.endsWith('/Angebot.pdf'))).toBe(true)
    expect(bundle.manifest.some((e) => e.path.endsWith('anderer-chat.pdf'))).toBe(false)
    const target = { home: B.home, dataDir: B.dataDir, projectPath: join(B.home, 'woanders', 'demo-att') }
    const plan = planImport(bundle.data, target, B.repo)
    const blobDir = join(B.dataDir, 'handoff', 'blobs')
    mkdirSync(blobDir, { recursive: true })
    for (const m of await computeMissing(bundle.manifest, plan, blobDir)) {
      const e = bundle.manifest.find((x) => x.sha256 === m.sha256)!
      copyFileSync(bundle.sourcePathOf(e.path), join(blobDir, m.sha256))
    }
    await importBundle({ data: bundle.data, manifest: bundle.manifest, blobDir, plan }, target, B.repo)
    const moved = (B.repo.db.prepare('SELECT content FROM messages WHERE id = ?').get(msg.id) as { content: string }).content
    const p = splitAttachments(moved).attachments[0]
    expect(p.kind !== 'doc' && p.path).toBe(join(B.dataDir, 'attachments', src.projectId, '2026-12', 'ab12cd34ef56', 'Angebot.pdf'))
    expect(readFileSync(join(B.dataDir, 'attachments', src.projectId, '2026-12', 'ab12cd34ef56', 'Angebot.pdf'), 'utf8')).toBe('%PDF-1.4 demo')
  })

  it('Ergebnis-Dateien im Arbeitsordner ziehen mit; Kacheln zeigen aufs Ziel, die Harness bekommt die Liste', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    mkdirSync(join(src.worktreePath, 'renders'), { recursive: true })
    writeFileSync(join(src.worktreePath, 'renders', 'frame_001.png'), 'PNGDATA')
    const msg = A.repo.addMessage({
      projectId: src.projectId,
      threadId: src.threadId,
      role: 'thread',
      kind: 'result_files',
      content: '',
      meta: { root: src.worktreePath, device: 'A', files: [{ path: join(src.worktreePath, 'renders', 'frame_001.png'), kind: 'image', size: 7, mtime: 1 }] }
    })
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    expect(bundle.manifest.some((e) => e.path.endsWith('/renders/frame_001.png'))).toBe(true)
    const target = { home: B.home, dataDir: B.dataDir, projectPath: join(B.home, 'woanders', 'demo-res') }
    const plan = planImport(bundle.data, target, B.repo)
    const blobDir = join(B.dataDir, 'handoff', 'blobs')
    mkdirSync(blobDir, { recursive: true })
    for (const m of await computeMissing(bundle.manifest, plan, blobDir)) {
      const e = bundle.manifest.find((x) => x.sha256 === m.sha256)!
      copyFileSync(bundle.sourcePathOf(e.path), join(blobDir, m.sha256))
    }
    await importBundle({ data: bundle.data, manifest: bundle.manifest, blobDir, plan }, target, B.repo)
    const meta = JSON.parse((B.repo.db.prepare('SELECT meta FROM messages WHERE id = ?').get(msg.id) as { meta: string }).meta)
    const moved = meta.files[0].path as string
    // Zeigt aufs Zielgerät (Worktree liegt dort im Datenordner), nicht mehr auf die Quelle
    expect(moved.startsWith(B.home) || moved.startsWith(B.dataDir)).toBe(true)
    expect(moved).not.toContain(src.worktreePath)
    expect(moved.startsWith(meta.root)).toBe(true)
    expect(readFileSync(moved, 'utf8')).toBe('PNGDATA')
    // Fortsetzen: die Liste geht als Kontext an die Harness (nicht in die Statuszeile)
    const calls: { note: string; context?: string }[] = []
    await resumeAfterHandoff({ repo: B.repo, harnessReady: async () => ({ ready: true, reason: '' }), resume: async (_id, note, context) => void calls.push({ note, context }) }, [src.threadId], 'A')
    expect(calls[0].note).toBe('Fortgesetzt nach Gerätewechsel von A')
    expect(calls[0].context).toContain('- renders/frame_001.png')
    // Wartet der Thread (Harness hier nicht angemeldet), geht die Liste beim ersten Fortsetzen von Hand mit
    await resumeAfterHandoff({ repo: B.repo, harnessReady: async () => ({ ready: false, reason: 'nicht angemeldet' }), resume: async () => undefined }, [src.threadId], 'A')
    expect(B.repo.getSetting<string | null>(handoffContextKey(src.threadId), null)).toContain('- renders/frame_001.png')
  })

  it('Claude-Code-Memory des Projekts zieht mit, unter dem Ordnernamen des neuen Projektpfads', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    const mem = join(A.home, '.claude', 'projects', claudeProjectDirName(src.projectPath), 'memory')
    mkdirSync(mem, { recursive: true })
    writeFileSync(join(mem, 'MEMORY.md'), '- [Regel](regel.md) — nie pushen\n')
    writeFileSync(join(mem, 'regel.md'), 'Nie pushen.\n')
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    expect(bundle.manifest.filter((e) => /\/memory\/(MEMORY|regel)\.md$/.test(e.path))).toHaveLength(2)
    const target = { home: B.home, dataDir: B.dataDir, projectPath: join(B.home, 'woanders', 'demo-mem') }
    const plan = planImport(bundle.data, target, B.repo)
    const blobDir = join(B.dataDir, 'handoff', 'blobs')
    mkdirSync(blobDir, { recursive: true })
    for (const m of await computeMissing(bundle.manifest, plan, blobDir)) {
      const e = bundle.manifest.find((x) => x.sha256 === m.sha256)!
      copyFileSync(bundle.sourcePathOf(e.path), join(blobDir, m.sha256))
    }
    await importBundle({ data: bundle.data, manifest: bundle.manifest, blobDir, plan }, target, B.repo)
    const memB = join(B.home, '.claude', 'projects', claudeProjectDirName(target.projectPath), 'memory')
    expect(readFileSync(join(memB, 'regel.md'), 'utf8')).toBe('Nie pushen.\n')
    expect(existsSync(join(memB, 'MEMORY.md'))).toBe(true)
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
