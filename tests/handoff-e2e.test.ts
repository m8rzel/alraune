// End-to-end: device handoff between two local "devices" via the real peer server on 127.0.0.1.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeProjectDirName } from '../src/main/handoff/paths'
import { createPeerPins } from '../src/main/handoff/peer-pins'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { explainNetworkError, performHandoff } from '../src/main/handoff/runner'
import { peerUrl } from '../src/main/handoff/transfer'
import { exportBundle, schemaGaps, type ImportResult } from '../src/main/handoff/bundle'
import type { PeerVerifier } from '../src/main/handoff/types'
import { git, makeDevice, setupSource, tempRoot, threadStub, treeHashes, type Device } from './handoff-fixture'

const servers: PeerServer[] = []
afterEach(async () => {
  while (servers.length) await servers.pop()!.close()
})

const testVerifier: PeerVerifier = async (ip) => (ip.replace(/^::ffff:/, '') === '127.0.0.1' ? { loginName: 'test@example.com', nodeId: 'node-test', nodeName: 'test' } : null)

async function serve(dev: Device, resumed: string[] = [], projectsDir?: () => string | null) {
  const imports: ImportResult[] = []
  const progress: { phase: string; detail?: string }[] = []
  const s = await startPeerServer({
    host: '127.0.0.1',
    port: 0,
    repo: dev.repo,
    dataDir: dev.dataDir,
    home: dev.home,
    deviceName: dev.name,
    projectsDir,
    verifier: testVerifier,
    onProgress: (_pid, phase, _pct, detail) => progress.push({ phase, detail }),
    onImported: (r) => {
      imports.push(r)
      resumed.push(...r.resumeThreadIds)
    }
  })
  servers.push(s)
  return { url: peerUrl('127.0.0.1', s.port), imports, progress }
}

const isGitWorktreeRef = (rel: string) => /^\.git\/worktrees\/[^/]+\/gitdir$/.test(rel) || rel === '.git'

describe('Device handoff end-to-end', () => {
  it('transfers project, worktree, DB, transcripts; second run only changed ones', async () => {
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
    // Pinned on B while it still runs on A, where it is not pinned
    createPeerPins(B.repo).save({ project: A.repo.getProject(src.projectId)!, device: { id: 'n-a', name: 'MacBook' } }, 'data:image/png;base64,AA')

    const out = await performHandoff(
      { repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadsA.control, onStatus: (s) => phases.push(s.phase) },
      src.projectId,
      { baseUrl: serverB.url, name: 'Mac mini' }
    )

    // flow
    expect(threadsA.calls.stopped).toEqual([src.threadId])
    expect(resumedOnB).toEqual([src.threadId])
    expect(phases).toEqual(expect.arrayContaining(['pausing', 'packing', 'transferring', 'importing', 'done']))
    expect(A.repo.getProject(src.projectId)).toMatchObject({ lockedByDevice: 'Mac mini' })

    // paths on B
    const pB = B.repo.getProject(src.projectId)!
    const projB = join(B.home, 'Projekte', 'demo')
    expect(pB.path).toBe(projB)
    expect(pB.lockedByDevice).toBeNull()
    // The pin moved to its own row
    expect(pB.pinned).toBe(true)
    expect(createPeerPins(B.repo).all()).toEqual([])
    expect(createPeerPins(B.repo).icon(src.projectId)).toBeNull()
    const tB = B.repo.getThread(src.threadId)!
    const wtB = join(B.dataDir, 'worktrees', src.projectId, src.threadId)
    expect(tB.worktreePath).toBe(wtB)
    expect(tB.sessionId).toBe(src.threadSession)

    // files identical (sha256), build folder not transferred, git references adjusted
    expect(treeHashes(projB, isGitWorktreeRef)).toEqual(treeHashes(src.projectPath, isGitWorktreeRef))
    expect(treeHashes(wtB, isGitWorktreeRef)).toEqual(treeHashes(src.worktreePath, isGitWorktreeRef))
    expect(existsSync(join(projB, 'node_modules'))).toBe(false)
    expect(readFileSync(join(projB, 'notes.txt'), 'utf8')).toBe('nicht versioniert\n')
    expect((statSync(join(projB, 'run.sh')).mode & 0o777).toString(8)).toBe('755')
    expect(readFileSync(join(wtB, '.git'), 'utf8')).toContain(projB)
    expect(out.commit.warnings.join(' ')).toContain('.env')

    // git status equal, worktree functional
    expect(git(projB, 'status', '--porcelain')).toBe(statusA)
    expect(git(wtB, 'status', '--porcelain')).toBe(wtStatusA)
    expect(git(wtB, 'rev-parse', '--show-toplevel').trim()).toBe(wtB)
    expect(git(projB, 'worktree', 'list')).toContain(wtB)
    expect(git(projB, 'worktree', 'list')).not.toContain(src.worktreePath)

    // DB rows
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

    // transcripts at the newly encoded location, paths in them adjusted; logins never transferred
    const coordT = join(B.home, '.claude', 'projects', claudeProjectDirName(projB), `${src.coordSession}.jsonl`)
    const threadT = join(B.home, '.claude', 'projects', claudeProjectDirName(wtB), `${src.threadSession}.jsonl`)
    expect(JSON.parse(readFileSync(coordT, 'utf8')).cwd).toBe(projB)
    expect(JSON.parse(readFileSync(threadT, 'utf8'))).toMatchObject({ cwd: wtB, file: `${wtB}/src/app.ts` })
    expect(existsSync(join(B.home, '.claude', 'projects', claudeProjectDirName(projB), 'fremde-sitzung.jsonl'))).toBe(false)
    expect(existsSync(join(B.home, '.claude.json'))).toBe(false)

    // ---- back (B → A): only changed ones, deletions are carried over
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
    expect(existsSync(join(src.projectPath, 'node_modules', 'lib', 'index.js'))).toBe(true) // build folder at the target stays
    expect(A.repo.getProject(src.projectId)).toMatchObject({ lockedByDevice: null, path: src.projectPath, pinned: false })
    expect(B.repo.getProject(src.projectId)!.lockedByDevice).toBe('MacBook')
    expect(git(src.projectPath, 'status', '--porcelain')).toBe(git(projB, 'status', '--porcelain'))
    expect(git(src.worktreePath, 'rev-parse', '--show-toplevel').trim()).toBe(src.worktreePath)
    expect(A.repo.getThread(src.threadId)!.worktreePath).toBe(src.worktreePath)
  })

  it('an aborted transfer can be resumed', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const big = 3 * 1024 * 1024
    const chunk = 256 * 1024
    const src = setupSource(A, { bigFileBytes: big })
    const serverB = await serve(B)
    const threadsA = threadStub()
    threadsA.setRunning([src.threadId])

    // run 1: abort after three parts of the large file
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
    expect(threadsA.calls.resumed).toEqual([src.threadId]) // continues on A
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBeNull()
    expect(B.repo.getProject(src.projectId)).toBeNull()

    // run 2: resumes at the reported offset, small files are already in the staging area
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
    expect(existsSync(join(B.dataDir, 'handoff', 'incoming', src.projectId))).toBe(false) // staging area cleaned up
  })

  it('lands in the default folder of the target, also if it was chosen after an aborted attempt', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const src = setupSource(A, { bigFileBytes: 1024 * 1024 })
    let dir: string | null = null
    const serverB = await serve(B, [], () => dir)
    const run = (signal?: AbortSignal, onSent?: () => void) =>
      performHandoff(
        { repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadStub().control, chunkSize: 256 * 1024, signal, onSent },
        src.projectId,
        { baseUrl: serverB.url, name: 'Mac mini' }
      )
    const ac = new AbortController()
    await expect(run(ac.signal, () => ac.abort())).rejects.toThrow()

    dir = join(B.home, 'Projects')
    await run()
    const projB = join(dir, 'demo')
    const wtB = join(B.dataDir, 'worktrees', src.projectId, src.threadId)
    expect(B.repo.getProject(src.projectId)!.path).toBe(projB)
    expect(existsSync(join(B.home, 'Projekte'))).toBe(false)
    expect(treeHashes(projB, isGitWorktreeRef)).toEqual(treeHashes(src.projectPath, isGitWorktreeRef))
    expect(git(projB, 'worktree', 'list')).toContain(wtB)
    // Claude Code finds its conversation again under the new path
    expect(existsSync(join(B.home, '.claude', 'projects', claudeProjectDirName(projB), `${src.coordSession}.jsonl`))).toBe(true)
  })

  it('target rejects if it has the project unlocked and newer; foreign peers are rejected', async () => {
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
    // A artificially unlocked (two devices active) – B is newer → conflict
    A.repo.updateProject(src.projectId, { lockedByDevice: null, lockedAt: null })
    A.repo.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', src.projectId)
    await expect(
      performHandoff({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadsA.control }, src.projectId, {
        baseUrl: serverB.url,
        name: 'Mac mini'
      })
    ).rejects.toThrow(/Konflikt/)

    // verifier rejects → 403
    const strict = await startPeerServer({ host: '127.0.0.1', port: 0, repo: B.repo, dataDir: B.dataDir, home: B.home, deviceName: 'x', verifier: async () => null })
    servers.push(strict)
    const res = await fetch(`${peerUrl('127.0.0.1', strict.port)}/leitstand/hello`, { headers: { 'x-leitstand': '1' } })
    expect(res.status).toBe(403)
    // browser request (Origin) → 403, even with a valid verifier
    const res2 = await fetch(`${serverB.url}/leitstand/hello`, { headers: { 'x-leitstand': '1', origin: 'https://evil.example' } })
    expect(res2.status).toBe(403)
    await expect(startPeerServer({ host: '0.0.0.0', port: 0, repo: B.repo, dataDir: B.dataDir, home: B.home, deviceName: 'x', verifier: testVerifier })).rejects.toThrow()
  })
  it('target with protocol v2: source (v3) aborts before pausing', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const src = setupSource(A)
    const old = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ app: 'leitstand', version: 2, protocol: 2, deviceName: 'Alt' }))
    })
    await new Promise<void>((r) => old.listen(0, '127.0.0.1', () => r()))
    const port = (old.address() as { port: number }).port
    const threadsA = threadStub()
    threadsA.setRunning([src.threadId])
    try {
      await expect(
        performHandoff({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadsA.control }, src.projectId, {
          baseUrl: peerUrl('127.0.0.1', port),
          name: 'Mac mini'
        })
      ).rejects.toThrow(/ältere Version.*v2, nötig v5/)
    } finally {
      await new Promise<void>((r) => old.close(() => r()))
    }
    expect(threadsA.calls.stopped).toEqual([])
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBeFalsy()
  })
  it('old target (protocol v1): source aborts before pausing, nothing locked', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const src = setupSource(A)
    // peer like Alraune up to ecfd788: hello without protocol, version 1
    const old = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ app: 'leitstand', version: 1, deviceName: 'Alt' }))
    })
    await new Promise<void>((r) => old.listen(0, '127.0.0.1', () => r()))
    const port = (old.address() as { port: number }).port
    const threadsA = threadStub()
    threadsA.setRunning([src.threadId])
    try {
      await expect(
        performHandoff({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadsA.control }, src.projectId, {
          baseUrl: peerUrl('127.0.0.1', port),
          name: 'Mac mini'
        })
      ).rejects.toThrow(/ältere Version.*v1, nötig v5/)
    } finally {
      await new Promise<void>((r) => old.close(() => r()))
    }
    expect(threadsA.calls.stopped).toEqual([])
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBeNull()
  })

  it('an older source still sends its scheduled tasks: accepted, and they stay there', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const src = setupSource(A)
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: A.name })
    const data = { ...bundle.data, tables: { ...bundle.data.tables, hub_schedules: [{ id: 'sch_old', project_id: src.projectId, enabled: 1 }] } }
    expect(schemaGaps(B.repo, data as typeof bundle.data)).toEqual([])
    const serverB = await serve(B)
    const res = await fetch(`${serverB.url}/leitstand/handoff/offer`, {
      method: 'POST',
      headers: { 'x-leitstand': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ transferId: 't1', data, manifest: bundle.manifest })
    })
    expect(res.status).toBe(200)
  })

  it('target with an older schema rejects the offer instead of silently discarding fields', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const src = setupSource(A)
    const bundle = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: A.name })
    expect(schemaGaps(B.repo, bundle.data)).toEqual([])
    // newer source: additional column with content and a table that B does not know
    const data = { ...bundle.data, tables: { ...bundle.data.tables, projects: bundle.data.tables.projects.map((r) => ({ ...r, future_col: 'x', empty_col: null })), future_table: [{ id: 1 }] } }
    expect(schemaGaps(B.repo, data as typeof bundle.data)).toEqual(['projects.future_col', 'future_table'])
    const serverB = await serve(B)
    const res = await fetch(`${serverB.url}/leitstand/handoff/offer`, {
      method: 'POST',
      headers: { 'x-leitstand': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ transferId: 't1', data, manifest: bundle.manifest })
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error: string; schemaGaps: string[] }
    expect(body.error).toMatch(/älter.*aktualisieren/)
    expect(body.schemaGaps).toContain('projects.future_col')
    expect(B.repo.getProject(src.projectId)).toBeNull()
  })

  it('too little space at the target (simulated): abort before the transfer, source keeps running', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const src = setupSource(A)
    const serverB = await serve(B)
    const threadsA = threadStub()
    threadsA.setRunning([src.threadId])
    const sent: number[] = []
    process.env.LEITSTAND_HANDOFF_FREE_BYTES = String(10 * 1024 * 1024)
    try {
      await expect(
        performHandoff(
          { repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadsA.control, onSent: (i) => sent.push(i.bytes) },
          src.projectId,
          { baseUrl: serverB.url, name: 'Mac mini' }
        )
      ).rejects.toThrow(/Zu wenig Platz auf Mac-mini: gebraucht .* frei 10\.0 MB/)
    } finally {
      delete process.env.LEITSTAND_HANDOFF_FREE_BYTES
    }
    expect(sent).toEqual([])
    // the target also reports the rejection (otherwise its own retrieval would stay at 5 % forever there)
    expect(serverB.progress.at(-1)).toMatchObject({ phase: 'failed', detail: expect.stringMatching(/Zu wenig Platz/) })
    expect(threadsA.calls.resumed).toEqual([src.threadId])
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBeNull()
    expect(B.repo.getProject(src.projectId)).toBeNull()
    const staging = join(B.dataDir, 'handoff', 'incoming', src.projectId)
    expect(existsSync(join(staging, 'offer.json'))).toBe(false)
    expect(existsSync(join(staging, 'blobs')) ? readdirSync(join(staging, 'blobs')) : []).toEqual([])
    // with enough space it works afterwards
    await performHandoff({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadsA.control }, src.projectId, {
      baseUrl: serverB.url,
      name: 'Mac mini'
    })
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBe('Mac mini')
  })
  it('way back: new path with content the target already has under another path (git ref to the same commit)', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const src = setupSource(A)
    const serverB = await serve(B)
    const serverA = await serve(A)
    await performHandoff({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadStub().control }, src.projectId, { baseUrl: serverB.url, name: 'Mac mini' })
    const projB = B.repo.getProject(src.projectId)!.path
    // on B: new branch on the same commit (ref file with identical content to refs/heads/main) and a copy
    git(projB, 'branch', 'neu-auf-b')
    writeFileSync(join(projB, 'README-kopie.md'), readFileSync(join(projB, 'README.md')))
    const sent: string[] = []
    const out = await performHandoff(
      { repo: B.repo, dataDir: B.dataDir, home: B.home, deviceName: B.name, threads: threadStub().control },
      src.projectId,
      { baseUrl: serverA.url, name: 'MacBook' }
    )
    sent.push(...out.transfer.sentPaths)
    expect(sent).not.toContain('project/README-kopie.md')
    expect(readFileSync(join(src.projectPath, 'README-kopie.md'), 'utf8')).toBe(readFileSync(join(src.projectPath, 'README.md'), 'utf8'))
    expect(git(src.projectPath, 'rev-parse', 'neu-auf-b').trim()).toBe(git(src.projectPath, 'rev-parse', 'main').trim())
    expect(A.repo.getProject(src.projectId)!.lockedByDevice).toBeNull()
  })
  it('network errors are reported understandably', async () => {
    const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) })
    expect(explainNetworkError(refused, 'Mac mini').message).toMatch(/^Übertragung zu Mac mini unterbrochen: Alraune dort ist nicht \(mehr\) erreichbar\. .*neuer Versuch setzt/)
    const reset = new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }) })
    expect(explainNetworkError(reset, 'Mac mini').message).toContain('Verbindung abgebrochen (ECONNRESET)')
    const other = new Error('Konflikt: …')
    expect(explainNetworkError(other, 'Mac mini')).toBe(other)
    // peer dies in the middle of the run: port without a server
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const src = setupSource(A)
    const s = await serve(makeDevice(root, 'Tot'))
    const url = s.url
    await servers.pop()!.close()
    await expect(
      performHandoff({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, threads: threadStub().control }, src.projectId, { baseUrl: url, name: 'Mac mini' })
    ).rejects.toThrow(/Übertragung zu Mac mini unterbrochen: Alraune dort ist nicht \(mehr\) erreichbar/)
  })
})
