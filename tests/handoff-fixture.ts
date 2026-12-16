// Testaufbau für den Gerätewechsel: zwei "Geräte" (je HOME + Datenordner + Datenbank) auf einem Rechner.
// Fasst nie das echte ~/.claude an – HOME ist immer ein Temp-Ordner.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/main/db/db'
import { Repo } from '../src/main/db/repo'
import { walkTree } from '../src/main/handoff/files'
import { claudeProjectDirName } from '../src/main/handoff/paths'
import { DEFAULT_EXCLUDE_DIRS } from '../src/main/handoff/types'

// git im Test ohne Nutzer-/Systemkonfiguration (keine Hooks, keine Signatur)
process.env.GIT_CONFIG_GLOBAL = '/dev/null'
process.env.GIT_CONFIG_NOSYSTEM = '1'

export interface Device {
  name: string
  home: string
  dataDir: string
  repo: Repo
}

export function makeDevice(root: string, name: string): Device {
  const home = join(root, `${name}-home`)
  const dataDir = join(root, `${name}-data`)
  for (const d of [home, dataDir, join(dataDir, 'artifacts'), join(dataDir, 'worktrees'), join(dataDir, 'handoff')]) mkdirSync(d, { recursive: true })
  return { name, home, dataDir, repo: new Repo(openDatabase(join(dataDir, 'leitstand.db'))) }
}

export function tempRoot(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), 'leitstand-handoff-')))
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

export interface SourceSetup {
  projectId: string
  threadId: string
  projectPath: string
  worktreePath: string
  coordSession: string
  threadSession: string
}

/** Projekt mit Git-Repo (Commit + Änderung + nicht versionierte Datei), Thread mit Worktree, Memory, Routing, Transkripte. */
export function setupSource(a: Device, opts: { bigFileBytes?: number } = {}): SourceSetup {
  const projectPath = join(a.home, 'Projekte', 'demo')
  mkdirSync(join(projectPath, 'src'), { recursive: true })
  git(projectPath, 'init', '-q', '-b', 'main')
  writeFileSync(join(projectPath, 'README.md'), '# Demo\n')
  writeFileSync(join(projectPath, 'src', 'app.ts'), 'export const x = 1\n')
  writeFileSync(join(projectPath, 'run.sh'), '#!/bin/sh\necho hi\n')
  chmodSync(join(projectPath, 'run.sh'), 0o755)
  writeFileSync(join(projectPath, '.gitignore'), 'node_modules\n.env\n')
  git(projectPath, 'add', '.')
  git(projectPath, 'commit', '-q', '-m', 'Start')
  // nicht committete Änderung + nicht versionierte Datei + ignorierte Dateien
  writeFileSync(join(projectPath, 'README.md'), '# Demo\n\nGeändert, nicht committet.\n')
  writeFileSync(join(projectPath, 'notes.txt'), 'nicht versioniert\n')
  writeFileSync(join(projectPath, '.env'), 'API_KEY=nur-projektinhalt\n')
  mkdirSync(join(projectPath, 'node_modules', 'lib'), { recursive: true })
  writeFileSync(join(projectPath, 'node_modules', 'lib', 'index.js'), 'module.exports = 1\n')
  if (opts.bigFileBytes) {
    const buf = Buffer.alloc(opts.bigFileBytes)
    for (let i = 0; i < buf.length; i += 4) buf.writeUInt32LE((i * 2654435761) >>> 0, i)
    writeFileSync(join(projectPath, 'big.bin'), buf)
  }

  const repo = a.repo
  const project = repo.createProject({ name: 'Demo', path: projectPath })
  const coordSession = 'aaaaaaaa-0000-4000-8000-000000000001'
  const threadSession = 'bbbbbbbb-0000-4000-8000-000000000002'
  repo.updateProject(project.id, { coordinatorSessionId: coordSession })
  const thread = repo.createThread({ projectId: project.id, title: 'Bug fixen', harness: 'claude-code', status: 'running' })
  const worktreePath = join(a.dataDir, 'worktrees', project.id, thread.id)
  mkdirSync(join(a.dataDir, 'worktrees', project.id), { recursive: true })
  git(projectPath, 'worktree', 'add', '-q', '-b', `leitstand/${thread.id}`, worktreePath)
  writeFileSync(join(worktreePath, 'src', 'app.ts'), 'export const x = 2 // im Worktree geändert\n')
  repo.updateThread(thread.id, { worktreePath, branch: `leitstand/${thread.id}`, sessionId: threadSession })

  repo.addMessage({ projectId: project.id, role: 'user', content: 'Bitte Bug fixen' })
  repo.addMessage({ projectId: project.id, threadId: thread.id, role: 'thread', content: 'Arbeite dran', meta: { cwd: worktreePath } })
  repo.setChecklist(thread.id, [
    { text: 'Ursache finden', state: 'done' },
    { text: 'Fix schreiben', state: 'doing' }
  ])
  repo.createDecision({ projectId: project.id, threadId: thread.id, question: 'Welcher Weg?', options: [{ id: 'a', label: 'A' }] })
  const mem = repo.getDocBySlug(project.id, 'memory')!
  repo.saveDoc(mem.id, '# Memory\n\nWichtig: Tests zuerst.\n', 'user')
  repo.createDoc(null, 'Globale Notiz', 'memory', 'Gilt überall', 'user', 'globale-notiz')
  repo.saveRule({ projectId: project.id, taskKind: 'code', harness: 'codex', label: 'Projektregel' })
  repo.saveRule({ projectId: null, taskKind: 'research', harness: 'gemini', label: 'Globale Regel' })
  repo.createSuggestion(project.id, { taskKind: 'review', match: {}, harness: 'claude-code', model: null, fallback: [], projectId: project.id, label: null }, '3× so gewählt')
  repo.addRoutingDecision({ threadId: thread.id, projectId: project.id, taskKind: 'code', harness: 'claude-code', model: null, ruleId: null, reason: 'Standard', fallbackUsed: false })
  repo.addEvent('thread.started', { threadId: thread.id }, project.id, thread.id)
  mkdirSync(join(a.dataDir, 'artifacts', project.id), { recursive: true })
  writeFileSync(join(a.dataDir, 'artifacts', project.id, 'bericht.html'), '<h1>Bericht</h1>')
  repo.addArtifact({ projectId: project.id, threadId: thread.id, title: 'Bericht', kind: 'html', path: 'bericht.html' })

  // gefälschte Claude-Code-Transkripte + Login-Datei, die nie mitwandern darf
  const coordDir = join(a.home, '.claude', 'projects', claudeProjectDirName(projectPath))
  const wtDir = join(a.home, '.claude', 'projects', claudeProjectDirName(worktreePath))
  mkdirSync(coordDir, { recursive: true })
  mkdirSync(wtDir, { recursive: true })
  writeFileSync(join(coordDir, `${coordSession}.jsonl`), JSON.stringify({ type: 'user', cwd: projectPath, sessionId: coordSession }) + '\n')
  writeFileSync(join(coordDir, 'fremde-sitzung.jsonl'), '{"cwd":"/x"}\n')
  writeFileSync(join(wtDir, `${threadSession}.jsonl`), JSON.stringify({ type: 'user', cwd: worktreePath, file: `${worktreePath}/src/app.ts` }) + '\n')
  writeFileSync(join(a.home, '.claude.json'), '{"oauthAccount":"geheim"}')

  return { projectId: project.id, threadId: thread.id, projectPath, worktreePath, coordSession, threadSession }
}

/** Relativer Pfad → sha256 aller Dateien eines Baums (ohne Build-Ordner). */
export function treeHashes(root: string, skip: (rel: string) => boolean = () => false): Record<string, string> {
  const out: Record<string, string> = {}
  for (const w of walkTree(root, { excludeDirs: DEFAULT_EXCLUDE_DIRS })) {
    if (w.type !== 'file' || skip(w.rel)) continue
    out[w.rel] = createHash('sha256').update(readFileSync(w.abs)).digest('hex')
  }
  return out
}

export function threadStub() {
  const calls = { stopped: [] as string[], resumed: [] as string[] }
  let running: string[] = []
  return {
    calls,
    setRunning: (ids: string[]) => (running = ids),
    control: {
      running: () => running,
      stop: async (id: string) => {
        calls.stopped.push(id)
      },
      resume: async (id: string) => {
        calls.resumed.push(id)
      }
    }
  }
}
