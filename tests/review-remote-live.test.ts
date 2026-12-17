// Live: Änderungen/Übernehmen/Verwerfen und Harness-Status gegen ein echtes SSH-Ziel. Läuft nur mit
//   LEITSTAND_LIVE_SSH=<host>  (z. B. mini)
// Arbeitet am Ziel ausschließlich unter ~/Projekte/leitstand/.gaps-r3/<lauf>/ (wird angelegt, nicht aufgeräumt).
// Kein Modelllauf, kein Login, nichts installiert – nur git und lesende CLI-Abfragen (--version, Login-Status).
import { mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { runRemoteScript, shq } from '../src/main/locations/remote'
import { probeRemoteHarnesses } from '../src/main/locations/remote-harness'
import { checkLocation } from '../src/main/locations/service'
import { threadDiff, threadFileDiff } from '../src/main/review/diff'
import { prStatus } from '../src/main/review/gh'
import { discardThread, mergePreview, mergeThread } from '../src/main/review/merge'
import { prepareWorkdir } from '../src/main/threads/worktree'

const HOST = process.env.LEITSTAND_LIVE_SSH
const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH ?? '/private/tmp/claude-501/s/379929353252/scratchpad'

async function sh(script: string): Promise<string> {
  const r = await runRemoteScript({ kind: 'ssh', host: HOST! }, `PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"; set -e\n${script}`, { timeoutMs: 60000 })
  if (!r || r.code !== 0) throw new Error(`Skript am Ziel fehlgeschlagen: ${r?.stderr ?? 'Zeitüberschreitung'}`)
  return r.stdout.trim()
}

describe.skipIf(!HOST)('Review über SSH live', () => {
  let base = ''
  beforeAll(async () => {
    const run = `r${Date.now().toString(36)}`
    base = `${await sh('echo "$HOME"')}/Projekte/leitstand/.gaps-r3/${run}`
    await sh(`mkdir -p ${shq(base)}`)
  }, 60000)
  beforeEach(() => {
    mkdirSync(SCRATCH, { recursive: true })
    initContext({ dataDir: mkdtempSync(join(SCRATCH, 'rrl-data-')), deviceName: 'test' })
  })

  async function remoteThread(name: string, title: string) {
    const repoDir = `${base}/${name}`
    await sh(
      [
        `mkdir -p ${shq(repoDir)} && cd ${shq(repoDir)}`,
        'git init -q -b main && git config user.name Test && git config user.email test@example.invalid && git config commit.gpgsign false',
        'printf "eins\\nzwei\\ndrei\\n" > app.txt && printf "weg\\n" > alt.txt && git add . && git commit -qm init'
      ].join('\n')
    )
    const repo = getRepo()
    const project = repo.createProject({ name: name, path: repoDir })
    repo.updateProject(project.id, { location: `ssh:${HOST}` })
    const thread = repo.createThread({ projectId: project.id, title, harness: 'codex', status: 'review' })
    const wd = await prepareWorkdir({ projectPath: repoDir, dataDir: getCtx().dataDir, projectId: project.id, threadId: thread.id, title, location: `ssh:${HOST}` })
    expect(wd.kind).toBe('worktree')
    repo.updateThread(thread.id, { worktreePath: wd.path, branch: wd.branch })
    await sh(`cd ${shq(wd.path)} && git config user.name Test && git config user.email test@example.invalid`)
    return { repoDir, project, thread: repo.getThread(thread.id)!, wt: wd.path, branch: wd.branch! }
  }

  it('Diff, Datei-Diff, Übernehmen per Squash am Ziel', async () => {
    const { repoDir, thread, wt } = await remoteThread('merge', 'Live Squash')
    await sh(`cd ${shq(wt)} && printf "eins\\nZWEI\\ndrei\\n" > app.txt && git commit -qam zwei && printf "neu\\n" > neu.txt && git rm -q alt.txt`)
    let t0 = Date.now()
    const d = await threadDiff(thread.id)
    const diffMs = Date.now() - t0
    expect(d.reason).toBeNull()
    expect(d.location).toBe(`ssh:${HOST}`)
    expect(d.files.map((f) => `${f.status}:${f.path}`).sort()).toEqual(['added:neu.txt', 'deleted:alt.txt', 'modified:app.txt'])
    expect(d.commits).toBe(1)
    expect(d.uncommitted).toBe(2)
    const f = await threadFileDiff(thread.id, 'app.txt')
    expect(f.lines.some((l) => l.kind === 'add' && l.text === 'ZWEI')).toBe(true)
    t0 = Date.now()
    const pv = await mergePreview(thread.id)
    const previewMs = Date.now() - t0
    expect(pv.ok).toBe(true)
    t0 = Date.now()
    const r = await mergeThread(thread.id, 'squash')
    const mergeMs = Date.now() - t0
    expect(r.ok).toBe(true)
    expect(await sh(`cd ${shq(repoDir)} && git rev-parse HEAD`)).toBe(r.commit)
    expect(await sh(`cd ${shq(repoDir)} && cat neu.txt && git status --porcelain`)).toBe('neu')
    console.log(`[live] ${HOST}: Diff ${diffMs} ms, Vorschau ${previewMs} ms, Übernehmen ${mergeMs} ms`)
    expect((await prStatus(thread.id)).unsupported).toBe(true)
  }, 180000)

  it('Verwerfen entfernt nur den eigenen Worktree und Branch am Ziel', async () => {
    const { repoDir, thread, wt, branch } = await remoteThread('discard', 'Live Verwerfen')
    await sh(`cd ${shq(wt)} && printf "x\\n" > x.txt`)
    await discardThread(thread.id)
    expect(await sh(`[ -e ${shq(wt)} ] && echo da || echo weg`)).toBe('weg')
    expect(await sh(`cd ${shq(repoDir)} && git branch --list ${shq(branch)}`)).toBe('')
    expect(await sh(`cd ${shq(repoDir)} && git rev-parse --is-inside-work-tree`)).toBe('true')
  }, 180000)

  it('Harness-Status am Ziel (nur lesend) und Ort-Prüfung mit Harnesses', async () => {
    const t0 = Date.now()
    const hs = await probeRemoteHarnesses({ kind: 'ssh', host: HOST! })
    console.log(`[live] Harness-Status ${HOST} (${Date.now() - t0} ms):`, JSON.stringify(hs))
    expect(hs).not.toBeNull()
    const repo = getRepo()
    const p = repo.createProject({ name: 'check', path: base })
    const c = await checkLocation(p.id, `ssh:${HOST}`)
    expect(c.reachable).toBe(true)
    expect(c.harnesses?.length).toBe(4)
  }, 120000)
})
