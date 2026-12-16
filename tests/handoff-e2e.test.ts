// End-to-end: Gerätewechsel zwischen zwei lokalen "Geräten" über den echten Peer-Server auf 127.0.0.1.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeProjectDirName } from '../src/main/handoff/paths'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { performHandoff } from '../src/main/handoff/runner'
import { peerUrl } from '../src/main/handoff/transfer'
import type { ImportResult } from '../src/main/handoff/bundle'
import type { PeerVerifier } from '../src/main/handoff/types'
import { git, makeDevice, setupSource, tempRoot, threadStub, treeHashes, type Device } from './handoff-fixture'

const servers: PeerServer[] = []
afterEach(async () => {
  while (servers.length) await servers.pop()!.close()
})

const testVerifier: PeerVerifier = async (ip) => (ip.replace(/^::ffff:/, '') === '127.0.0.1' ? { loginName: 'test@example.com', nodeId: 'node-test', nodeName: 'test' } : null)

async function serve(dev: Device, resumed: string[] = []) {
  const imports: ImportResult[] = []
  const s = await startPeerServer({
    host: '127.0.0.1',
    port: 0,
    repo: dev.repo,
    dataDir: dev.dataDir,
    home: dev.home,
    deviceName: dev.name,
    verifier: testVerifier,
    onImported: (r) => {
      imports.push(r)
      resumed.push(...r.resumeThreadIds)
    }
  })
  servers.push(s)
  return { url: peerUrl('127.0.0.1', s.port), imports }
}

const isGitWorktreeRef = (rel: string) => /^\.git\/worktrees\/[^/]+\/gitdir$/.test(rel) || rel === '.git'

describe('Gerätewechsel end-to-end', () => {
  it('überträgt Projekt, Worktree, DB, Transkripte; zweiter Lauf nur Geänderte', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const src = setupSource(A)
    const statusA = git(src.projectPath, 'status', '--porcelain')
    const wtStatusA = git(src.worktreePath, 'status', '--porcelain')

    const resumedOnB: string[] = []
    const serverB = await serve(B, resumedOnB)
    const threadsA = threadStub()
    threadsA.setRunning([src.threadId])
    const phases: string[] = []

    const out = await performHandoff(
      { repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadsA.control, onStatus: (s) => phases.push(s.phase) },
      src.projectId,
      { baseUrl: serverB.url, name: 'Mac mini' }
    )

    // Ablauf
    expect(threadsA.calls.stopped).toEqual([src.threadId])
    expect(resumedOnB).toEqual([src.threadId])
    expect(phases).toEqual(expect.arrayContaining(['pausing', 'packing', 'transferring', 'importing', 'done']))
    expect(A.repo.getProject(src.projectId)).toMatchObject({ lockedByDevice: 'Mac mini' })

    // Pfade auf B
    const pB = B.repo.getProject(src.projectId)!
    const projB = join(B.home, 'Projekte', 'demo')
    expect(pB.path).toBe(projB)
    expect(pB.lockedByDevice).toBeNull()
    const tB = B.repo.getThread(src.threadId)!
    const wtB = join(B.dataDir, 'worktrees', src.projectId, src.threadId)
    expect(tB.worktreePath).toBe(wtB)
    expect(tB.sessionId).toBe(src.threadSession)

    // Dateien identisch (sha256), Build-Ordner nicht übertragen, git-Verweise angepasst
    expect(treeHashes(projB, isGitWorktreeRef)).toEqual(treeHashes(src.projectPath, isGitWorktreeRef))
    expect(treeHashes(wtB, isGitWorktreeRef)).toEqual(treeHashes(src.worktreePath, isGitWorktreeRef))
    expect(existsSync(join(projB, 'node_modules'))).toBe(false)
    expect(readFileSync(join(projB, 'notes.txt'), 'utf8')).toBe('nicht versioniert\n')
    expect(execFileSync('stat', ['-f', '%Lp', join(projB, 'run.sh')], { encoding: 'utf8' }).trim()).toBe('755')
    expect(readFileSync(join(wtB, '.git'), 'utf8')).toContain(projB)
    expect(out.commit.warnings.join(' ')).toContain('.env')

    // Git-Status gleich, Worktree funktionsfähig
    expect(git(projB, 'status', '--porcelain')).toBe(statusA)
    expect(git(wtB, 'status', '--porcelain')).toBe(wtStatusA)
    expect(git(wtB, 'rev-parse', '--show-toplevel').trim()).toBe(wtB)
    expect(git(projB, 'worktree', 'list')).toContain(wtB)
    expect(git(projB, 'worktree', 'list')).not.toContain(src.worktreePath)

    // DB-Zeilen
    expect(B.repo.listMessages(src.projectId, null)).toHaveLength(1)
    const tMsgs = B.repo.listMessages(src.projectId, src.threadId)
    expect(tMsgs[0].meta).toEqual({ cwd: wtB })
    expect(B.repo.getChecklist(src.threadId).map((c) => c.text)).toEqual(['Ursache finden', 'Fix schreiben'])
    expect(B.repo.listDecisions(src.projectId)).toHaveLength(1)
    expect(B.repo.getDocBySlug(src.projectId, 'memory')!.content).toContain('Tests zuerst')
    expect(B.repo.getDocBySlug(null, 'globale-notiz')!.content).toBe('Gilt überall')
    expect(B.repo.listRules(src.projectId).map((r) => r.label).sort()).toEqual(['Globale Regel', 'Projektregel'])
    expect(B.repo.listSuggestions(src.projectId)).toHaveLength(1)
    expect(B.repo.listRoutingDecisions(src.projectId)).toHaveLength(1)
    expect(B.repo.listEvents({ projectId: src.projectId, type: 'thread.started' })).toHaveLength(1)
    expect(B.repo.listArtifacts(src.projectId)).toHaveLength(1)
    expect(readFileSync(join(B.dataDir, 'artifacts', src.projectId, 'bericht.html'), 'utf8')).toBe('<h1>Bericht</h1>')

    // Transkripte am neu kodierten Ort, Pfade darin angepasst; Logins nie übertragen
    const coordT = join(B.home, '.claude', 'projects', claudeProjectDirName(projB), `${src.coordSession}.jsonl`)
    const threadT = join(B.home, '.claude', 'projects', claudeProjectDirName(wtB), `${src.threadSession}.jsonl`)
    expect(JSON.parse(readFileSync(coordT, 'utf8')).cwd).toBe(projB)
    expect(JSON.parse(readFileSync(threadT, 'utf8'))).toMatchObject({ cwd: wtB, file: `${wtB}/src/app.ts` })
    expect(existsSync(join(B.home, '.claude', 'projects', claudeProjectDirName(projB), 'fremde-sitzung.jsonl'))).toBe(false)
    expect(existsSync(join(B.home, '.claude.json'))).toBe(false)

    // ---- Zurück (B → A): nur Geänderte, Löschungen werden nachgezogen
    writeFileSync(join(projB, 'src', 'app.ts'), 'export const x = 3 // auf B geändert\n')
    rmSync(join(projB, 'notes.txt'))
    const resumedOnA: string[] = []
    const serverA = await serve(A, resumedOnA)
    const threadsB = threadStub()
    const back = await performHandoff(
      { repo: B.repo, dataDir: B.dataDir, home: B.home, deviceName: B.name, threads: threadsB.control },
      src.projectId,
      { baseUrl: serverA.url, name: 'MacBook' }
    )
    expect(back.transfer.sentPaths).toContain('project/src/app.ts')
    expect(back.transfer.sentPaths).not.toContain('project/README.md')
    expect(back.transfer.sentPaths).not.toContain('project/run.sh')
    expect(back.transfer.sentPaths.filter((p) => p.startsWith('project/.git/objects/'))).toEqual([])
    expect(back.transfer.sentBytes).toBeLessThan(out.transfer.sentBytes / 4)
    expect(readFileSync(join(src.projectPath, 'src', 'app.ts'), 'utf8')).toContain('auf B geändert')
    expect(existsSync(join(src.projectPath, 'notes.txt'))).toBe(false)
    expect(existsSync(join(src.projectPath, 'node_modules', 'lib', 'index.js'))).toBe(true) // Build-Ordner am Ziel bleibt
    expect(A.repo.getProject(src.projectId)).toMatchObject({ lockedByDevice: null, path: src.projectPath })
    expect(B.repo.getProject(src.projectId)!.lockedByDevice).toBe('MacBook')
    expect(git(src.projectPath, 'status', '--porcelain')).toBe(git(projB, 'status', '--porcelain'))
    expect(git(src.worktreePath, 'rev-parse', '--show-toplevel').trim()).toBe(src.worktreePath)
    expect(A.repo.getThread(src.threadId)!.worktreePath).toBe(src.worktreePath)
  })

  it('abgebrochene Übertragung lässt sich fortsetzen', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const big = 3 * 1024 * 1024
    const chunk = 256 * 1024
    const src = setupSource(A, { bigFileBytes: big })
    const serverB = await serve(B)
    const threadsA = threadStub()
    threadsA.setRunning([src.threadId])

    // Lauf 1: nach drei Teilen der großen Datei abbrechen
    const ac = new AbortController()
    let bigChunks = 0
    await expect(
      performHandoff(
        {
          repo: A.repo,
          dataDir: A.dataDir,
          home: A.home,
          deviceName: A.name,
          threads: threadsA.control,
          chunkSize: chunk,
          signal: ac.signal,
          onSent: (i) => {
            if (i.bytes === chunk && ++bigChunks === 3) ac.abort()
          }
        },
        src.projectId,
        { baseUrl: serverB.url, name: 'Mac mini' }
      )
    ).rejects.toThrow()
    expect(threadsA.calls.resumed).toEqual([src.threadId]) // läuft auf A weiter
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBeNull()
    expect(B.repo.getProject(src.projectId)).toBeNull()

    // Lauf 2: setzt beim gemeldeten Versatz fort, kleine Dateien liegen schon im Zwischenlager
    let bigBytes = 0
    const out = await performHandoff(
      {
        repo: A.repo,
        dataDir: A.dataDir,
        home: A.home,
        deviceName: A.name,
        threads: threadsA.control,
        chunkSize: chunk,
        onSent: (i) => {
          if (i.sha256s.length === 1 && i.bytes === chunk) bigBytes += i.bytes
        }
      },
      src.projectId,
      { baseUrl: serverB.url, name: 'Mac mini' }
    )
    expect(bigBytes).toBe(big - 3 * chunk)
    expect(out.transfer.sentPaths).toEqual(['project/big.bin'])
    const projB = join(B.home, 'Projekte', 'demo')
    expect(treeHashes(projB, isGitWorktreeRef)).toEqual(treeHashes(src.projectPath, isGitWorktreeRef))
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBe('Mac mini')
    expect(existsSync(join(B.dataDir, 'handoff', 'incoming', src.projectId))).toBe(false) // Zwischenlager aufgeräumt
  })

  it('Ziel lehnt ab, wenn es das Projekt ungesperrt und neuer hat; fremde Gegenstellen werden abgewiesen', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const src = setupSource(A)
    const serverB = await serve(B)
    const threadsA = threadStub()
    await performHandoff({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadsA.control }, src.projectId, {
      baseUrl: serverB.url,
      name: 'Mac mini'
    })
    // A entsperrt künstlich (zwei Geräte aktiv) – B ist neuer → Konflikt
    A.repo.updateProject(src.projectId, { lockedByDevice: null, lockedAt: null })
    A.repo.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', src.projectId)
    await expect(
      performHandoff({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadsA.control }, src.projectId, {
        baseUrl: serverB.url,
        name: 'Mac mini'
      })
    ).rejects.toThrow(/Konflikt/)

    // Verifier lehnt ab → 403
    const strict = await startPeerServer({ host: '127.0.0.1', port: 0, repo: B.repo, dataDir: B.dataDir, home: B.home, deviceName: 'x', verifier: async () => null })
    servers.push(strict)
    const res = await fetch(`${peerUrl('127.0.0.1', strict.port)}/leitstand/hello`, { headers: { 'x-leitstand': '1' } })
    expect(res.status).toBe(403)
    // Browser-Anfrage (Origin) → 403, auch mit gültigem Verifier
    const res2 = await fetch(`${serverB.url}/leitstand/hello`, { headers: { 'x-leitstand': '1', origin: 'https://evil.example' } })
    expect(res2.status).toBe(403)
    await expect(startPeerServer({ host: '0.0.0.0', port: 0, repo: B.repo, dataDir: B.dataDir, home: B.home, deviceName: 'x', verifier: testVerifier })).rejects.toThrow()
  })
})
