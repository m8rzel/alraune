// Export/import without network plus path tools.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { joinAttachments, splitAttachments } from '@shared/attachments'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeMissing, exportBundle, importBundle, planImport } from '../src/main/handoff/bundle'
import { handoffContextKey, resumeAfterHandoff } from '../src/main/handoff/resume'
import { claudeProjectDirName, rewritePath, rewriteText, sortRules, splitManifestPath } from '../src/main/handoff/paths'
import { git, makeDevice, setupSource, tempRoot } from './handoff-fixture'

describe('Path tools', () => {
  it('encodes working folders like Claude Code', () => {
    expect(claudeProjectDirName('/Users/m/.crew/dev')).toBe('-Users-m--crew-dev')
    expect(claudeProjectDirName('/Users/m/Library/Application Support/x')).toBe('-Users-m-Library-Application-Support-x')
  })
  it('rewrites paths only at boundaries, longest rule first', () => {
    const rules = sortRules([
      { from: '/home/a', to: '/home/b' },
      { from: '/home/a/proj', to: '/x/proj' }
    ])
    expect(rewritePath('/home/a/proj/src', rules)).toBe('/x/proj/src')
    expect(rewritePath('/home/a/other', rules)).toBe('/home/b/other')
    expect(rewritePath('/home/ab', rules)).toBe('/home/ab')
    expect(rewriteText('{"cwd":"/home/a/proj","p":"/home/ab"}', rules)).toBe('{"cwd":"/x/proj","p":"/home/ab"}')
    // the boundary applies to every rule (not only the last one of the alternation): sibling folders stay untouched
    expect(rewriteText('/home/a/proj-2/x und /home/a/proj/y', rules)).toBe('/home/b/proj-2/x und /x/proj/y')
  })
  it('rejects escape attempts in the manifest', () => {
    expect(() => splitManifestPath('project/../../etc/passwd')).toThrow()
    expect(() => splitManifestPath('/etc/passwd')).toThrow()
    expect(splitManifestPath('project/src/a.ts')).toEqual({ key: 'project', rel: 'src/a.ts' })
  })
})

describe('Packing and restoring the working state', () => {
  it('export contains tables, roots, transcripts, no logins; import with explicit path', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    // tool message with paths in the text and in embedded JSON (meta.input is itself a JSON string)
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

    // target has its own global document with the same slug (different ID, older) → content is taken over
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
    // sibling folder "demo-fremd" is not the project → only the home rule applies
    expect(moved.content).toBe(`Datei ${join(wtB, 'src', 'app.ts')} geschrieben; ${join(B.home, 'Projekte', 'demo')}-fremd bleibt`)
    const meta = JSON.parse(moved.meta) as { input: string; cwd: string }
    expect(meta.cwd).toBe(target.projectPath)
    expect(JSON.parse(meta.input)).toEqual({ file_path: join(wtB, 'src', 'app.ts') })
    expect(B.repo.listDocs(null).filter((d) => d.slug === 'globale-notiz')).toHaveLength(1)

    // new comparison: nothing is missing anymore except adjusted references/transcripts and the index refreshed by git status
    const again = await computeMissing(bundle.manifest, plan, join(root, 'leer'))
    const paths = again.map((m) => bundle.manifest.find((e) => e.sha256 === m.sha256)!.path)
    expect(paths.filter((p) => !(p.startsWith('claude-') || p.endsWith('/gitdir') || p.endsWith('/.git') || p === 'project/.git/index'))).toEqual([])
  })

  it('attachments from user messages move along, paths in the message point to the target', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A)
    const dir = join(A.dataDir, 'attachments', src.projectId, '2026-12', 'ab12cd34ef56')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'Angebot.pdf')
    writeFileSync(file, '%PDF-1.4 demo')
    const msg = A.repo.addMessage({ projectId: src.projectId, threadId: null, role: 'user', kind: 'text', content: joinAttachments('Lies das', [{ kind: 'file', path: file }]), meta: {} })
    // a path directly in a collection folder (written by hand) does not take the whole folder along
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

  it('result files in the working folder move along; tiles point to the target, the harness gets the list', async () => {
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
    // points to the target device (the worktree lives there in the data folder), no longer to the source
    expect(moved.startsWith(B.home) || moved.startsWith(B.dataDir)).toBe(true)
    expect(moved).not.toContain(src.worktreePath)
    expect(moved.startsWith(meta.root)).toBe(true)
    expect(readFileSync(moved, 'utf8')).toBe('PNGDATA')
    // resume: the list goes to the harness as context (not into the status line)
    const calls: { note: string; context?: string }[] = []
    await resumeAfterHandoff({ repo: B.repo, harnessReady: async () => ({ ready: true, reason: '' }), resume: async (_id, note, context) => void calls.push({ note, context }) }, [src.threadId], 'A')
    expect(calls[0].note).toBe('Fortgesetzt nach Gerätewechsel von A')
    expect(calls[0].context).toContain('- renders/frame_001.png')
    // if the thread is waiting (harness not signed in here), the list goes along on the first manual resume
    await resumeAfterHandoff({ repo: B.repo, harnessReady: async () => ({ ready: false, reason: 'nicht angemeldet' }), resume: async () => undefined }, [src.threadId], 'A')
    expect(B.repo.getSetting<string | null>(handoffContextKey(src.threadId), null)).toContain('- renders/frame_001.png')
  })

  it('Claude Code memory of the project moves along, under the folder name of the new project path', async () => {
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

  it('an occupied foreign target folder is not overwritten', async () => {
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

  it('rejects non-local working locations', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const src = setupSource(A)
    A.repo.updateProject(src.projectId, { location: 'ssh:vps' })
    await expect(exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })).rejects.toThrow(/Arbeitsort/)
  })
})
