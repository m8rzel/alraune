// Chats ohne Projekt beim Gerätewechsel: einzelne Chats ziehen samt Ordner und Transkript um, werden auf der Quelle
// einzeln gesperrt und lassen andere Chats ohne Projekt auf beiden Geräten unberührt – hin und zurück.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { INBOX_PROJECT_ID } from '@shared/types'
import { computeMissing, exportBundle, importBundle, planImport } from '../src/main/handoff/bundle'
import { checkConflict, startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { claudeProjectDirName } from '../src/main/handoff/paths'
import { performHandoff } from '../src/main/handoff/runner'
import { peerUrl } from '../src/main/handoff/transfer'
import type { PeerVerifier } from '../src/main/handoff/types'
import { makeDevice, tempRoot, threadStub, type Device } from './handoff-fixture'

const servers: PeerServer[] = []
afterEach(async () => {
  while (servers.length) await servers.pop()!.close()
})
const verifier: PeerVerifier = async () => ({ loginName: 'test@example.com', nodeId: 'node-test', nodeName: 'test' })

async function serve(dev: Device): Promise<string> {
  const s = await startPeerServer({ host: '127.0.0.1', port: 0, repo: dev.repo, dataDir: dev.dataDir, home: dev.home, deviceName: dev.name, verifier })
  servers.push(s)
  return peerUrl('127.0.0.1', s.port)
}

/** Chat ohne Projekt mit eigenem Ordner, Nachricht, Einstellung und (optional) Claude-Transkript. */
function chat(dev: Device, title: string, opts: { session?: string } = {}): string {
  if (!dev.repo.getProject(INBOX_PROJECT_ID)) dev.repo.createProject({ id: INBOX_PROJECT_ID, name: 'Ohne Projekt', path: join(dev.dataDir, 'scratch') })
  const t = dev.repo.createThread({ projectId: INBOX_PROJECT_ID, title, harness: 'claude-code', status: 'review' })
  const dir = join(dev.dataDir, 'scratch', t.id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'notiz.md'), `# ${title}\n`)
  dev.repo.updateThread(t.id, { worktreePath: dir, ...(opts.session ? { sessionId: opts.session } : {}) })
  dev.repo.addMessage({ projectId: INBOX_PROJECT_ID, threadId: t.id, role: 'user', content: `Frage in ${title}` })
  dev.repo.setSetting(`threads.nextModel.${t.id}`, 'haiku')
  if (opts.session) {
    const cdir = join(dev.home, '.claude', 'projects', claudeProjectDirName(dir))
    mkdirSync(cdir, { recursive: true })
    writeFileSync(join(cdir, `${opts.session}.jsonl`), JSON.stringify({ type: 'user', cwd: dir, sessionId: opts.session }) + '\n')
  }
  return t.id
}

const deps = (d: Device) => ({ repo: d.repo, dataDir: d.dataDir, home: d.home, deviceName: d.name, threads: threadStub().control })
const messages = (d: Device, tid: string) => d.repo.listMessages(INBOX_PROJECT_ID, tid).map((m) => m.content)

describe('Chats ohne Projekt beim Gerätewechsel', () => {
  it('zieht einen Chat um, sperrt nur ihn und lässt andere Chats auf beiden Seiten unberührt – und zurück', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'MacBook')
    const B = makeDevice(root, 'Mac-mini')
    const session = 'cccccccc-0000-4000-8000-000000000003'
    const x = chat(A, 'Rezept', { session })
    const y = chat(A, 'Bleibt hier')
    const z = chat(B, 'Schon drüben')
    B.repo.setSetting(`permissions.level.${INBOX_PROJECT_ID}`, 'frei')
    // Connector-Auswahl für neue Chats ohne Projekt: Sache des Geräts, ein Chat-Wechsel überschreibt sie nicht
    B.repo.setSetting(`drafts.connectorsOff.${INBOX_PROJECT_ID}`, ['con_b'])
    const urlB = await serve(B)

    await performHandoff(deps(A), INBOX_PROJECT_ID, { baseUrl: urlB, name: 'Mac mini' }, { threadIds: [x] })

    // Ziel: Chat x mit Ordner, Nachricht, Einstellung und umgeschriebenem Transkript
    const xb = B.repo.getThread(x)!
    expect(xb.worktreePath).toBe(join(B.dataDir, 'scratch', x))
    expect(xb.lockedByDevice).toBeNull()
    expect(readFileSync(join(B.dataDir, 'scratch', x, 'notiz.md'), 'utf8')).toBe('# Rezept\n')
    expect(messages(B, x)).toEqual(['Frage in Rezept'])
    expect(B.repo.getSetting(`threads.nextModel.${x}`, null)).toBe('haiku')
    const transcript = join(B.home, '.claude', 'projects', claudeProjectDirName(join(B.dataDir, 'scratch', x)), `${session}.jsonl`)
    expect(readFileSync(transcript, 'utf8')).toContain(join(B.dataDir, 'scratch', x))
    // Ziel: fremder Chat z, seine Dateien und die geräteeigene Rechte-Stufe bleiben; y kam nicht mit
    expect(B.repo.getThread(z)).not.toBeNull()
    expect(messages(B, z)).toEqual(['Frage in Schon drüben'])
    expect(existsSync(join(B.dataDir, 'scratch', z, 'notiz.md'))).toBe(true)
    expect(B.repo.getSetting(`permissions.level.${INBOX_PROJECT_ID}`, null)).toBe('frei')
    expect(B.repo.getSetting(`drafts.connectorsOff.${INBOX_PROJECT_ID}`, null)).toEqual(['con_b'])
    expect(B.repo.getThread(y)).toBeNull()
    // Quelle: nur x gesperrt, das Inbox-Projekt selbst nicht
    expect(A.repo.getThread(x)!.lockedByDevice).toBe('Mac mini')
    expect(A.repo.getThread(y)!.lockedByDevice).toBeNull()
    expect(A.repo.getProject(INBOX_PROJECT_ID)!.lockedByDevice).toBeNull()
    await expect(performHandoff(deps(A), INBOX_PROJECT_ID, { baseUrl: urlB, name: 'Mac mini' }, { threadIds: [x] })).rejects.toThrow(/läuft gerade auf Mac mini/)

    // Drüben weitergearbeitet, dann zurück
    B.repo.addMessage({ projectId: INBOX_PROJECT_ID, threadId: x, role: 'thread', content: 'Antwort vom Mac mini' })
    writeFileSync(join(B.dataDir, 'scratch', x, 'neu.txt'), 'drüben entstanden\n')
    const urlA = await serve(A)
    await performHandoff(deps(B), INBOX_PROJECT_ID, { baseUrl: urlA, name: 'MacBook' }, { threadIds: [x] })

    expect(A.repo.getThread(x)!.lockedByDevice).toBeNull()
    expect(messages(A, x)).toEqual(['Frage in Rezept', 'Antwort vom Mac mini'])
    expect(readFileSync(join(A.dataDir, 'scratch', x, 'neu.txt'), 'utf8')).toBe('drüben entstanden\n')
    expect(messages(A, y)).toEqual(['Frage in Bleibt hier'])
    expect(A.repo.getThread(z)).toBeNull()
    expect(B.repo.getThread(x)!.lockedByDevice).toBe('MacBook')
    expect(B.repo.getThread(z)!.lockedByDevice).toBeNull()
  })

  it('ohne Auswahl, mit Projekt-Threads oder als ganzes Projekt: abgelehnt', async () => {
    const A = makeDevice(tempRoot(), 'MacBook')
    chat(A, 'Eins')
    const base = { repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name }
    await expect(exportBundle({ ...base, projectId: INBOX_PROJECT_ID })).rejects.toThrow(/Keine Chats/)
    const p = A.repo.createProject({ name: 'Demo', path: A.home })
    const pt = A.repo.createThread({ projectId: p.id, title: 'Im Projekt', harness: 'claude-code' })
    await expect(exportBundle({ ...base, projectId: INBOX_PROJECT_ID, threadIds: [pt.id] })).rejects.toThrow(/nicht gefunden/)
  })

  it('manipuliertes Chat-Bündel: fremde IDs, Zeilen und Einstellungen werden abgelehnt, Ordner bleibt scratch/<id>', async () => {
    const A = makeDevice(tempRoot(), 'MacBook')
    const B = makeDevice(tempRoot(), 'Mac-mini')
    const x = chat(A, 'Rezept')
    const { data } = await exportBundle({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, projectId: INBOX_PROJECT_ID, threadIds: [x] })
    const target = { home: B.home, dataDir: B.dataDir }
    const p = B.repo.createProject({ name: 'Projekt B', path: B.home })
    const pt = B.repo.createThread({ projectId: p.id, title: 'Projekt-Chat', harness: 'claude-code' })
    const clone = () => JSON.parse(JSON.stringify(data)) as typeof data
    // ID eines Projekt-Threads am Ziel in der Auswahl, ohne passende Zeile
    const a = clone()
    a.threadScope = [x, pt.id]
    expect(() => planImport(a, target, B.repo)).toThrow(/passt nicht zur Auswahl/)
    // Nachricht, die zu einem anderen Thread gehört
    const b = clone()
    b.tables.messages = [...b.tables.messages, { ...b.tables.messages[0], id: 'msg_fremd', thread_id: pt.id }]
    expect(() => planImport(b, target, B.repo)).toThrow(/fremde Zeilen \(messages\)/)
    // Einstellung außerhalb der Chats (Rechte-Stufe)
    const c = clone()
    c.tables.settings = [...(c.tables.settings ?? []), { key: `permissions.level.${INBOX_PROJECT_ID}`, value: '"frei"' }]
    expect(() => planImport(c, target, B.repo)).toThrow(/fremde Zeilen \(settings\)/)
    // Ordner des Chats zeigt auf den ganzen Scratch-Ordner: Ziel bleibt trotzdem scratch/<id>
    const d = clone()
    const root = d.roots.find((r) => r.kind === 'worktree')!
    root.sourcePath = join(A.dataDir, 'scratch')
    expect(planImport(d, target, B.repo).rootTargets[root.key]).toBe(join(B.dataDir, 'scratch', x))
    root.threadId = pt.id
    expect(() => planImport(d, target, B.repo)).toThrow(/Unerwarteter Ordner/)
    expect(B.repo.getThread(pt.id)!.projectId).toBe(p.id)
  })

  it('Chat-Bündel mit der ID einer Projekt-Nachricht am Ziel: Import bricht ab, nichts wird überschrieben', async () => {
    const A = makeDevice(tempRoot(), 'MacBook')
    const B = makeDevice(tempRoot(), 'Mac-mini')
    const x = chat(A, 'Rezept')
    const bundle = await exportBundle({ repo: A.repo, dataDir: A.dataDir, home: A.home, deviceName: A.name, projectId: INBOX_PROJECT_ID, threadIds: [x] })
    const p = B.repo.createProject({ name: 'Projekt B', path: B.home })
    const pt = B.repo.createThread({ projectId: p.id, title: 'Projekt-Chat', harness: 'claude-code' })
    const m = B.repo.addMessage({ projectId: p.id, threadId: pt.id, role: 'user', content: 'Bleibt im Projekt' })
    const data = bundle.data
    data.tables.messages = [{ ...data.tables.messages[0], id: m.id }]
    const target = { home: B.home, dataDir: B.dataDir }
    const plan = planImport(data, target, B.repo)
    const blobDir = join(B.dataDir, 'handoff', 'blobs')
    mkdirSync(blobDir, { recursive: true })
    for (const e of await computeMissing(bundle.manifest, plan, blobDir))
      copyFileSync(bundle.sourcePathOf(bundle.manifest.find((y) => y.sha256 === e.sha256)!.path), join(blobDir, e.sha256))
    await expect(importBundle({ data, manifest: bundle.manifest, blobDir, plan }, target, B.repo)).rejects.toThrow(/überschreibt fremde Daten \(messages\)/)
    expect(B.repo.listMessages(p.id, pt.id).map((y) => y.content)).toEqual(['Bleibt im Projekt'])
    expect(B.repo.getThread(x)).toBeNull()
  })

  it('Konflikt je Chat: hier aktiv und neuer gewinnt, gesperrt wird überschrieben', () => {
    const B = makeDevice(tempRoot(), 'Mac-mini')
    const z = chat(B, 'Hier aktiv')
    const row = { id: z, project_id: INBOX_PROJECT_ID, updated_at: '2000-01-01T00:00:00.000Z' }
    const data = { projectId: INBOX_PROJECT_ID, threadScope: [z], tables: { threads: [row] } } as never
    expect(() => checkConflict(B.repo, data)).toThrow(/aktiv und dort neuer/)
    B.repo.updateThread(z, { lockedByDevice: 'MacBook' })
    expect(() => checkConflict(B.repo, data)).not.toThrow()
  })
})
