// SSH-Projekte: Änderungen, Übernehmen, Verwerfen und Harness-Status am Ziel – gegen ein Fake-Remote.
// Die ssh-Attrappe führt den Befehl am „Ziel“ lokal mit /bin/sh aus (wie `ssh host 'exec /bin/sh -c …'`), die Repos
// liegen im Scratch. Dadurch laufen genau die Skripte, die auch am echten Ziel laufen.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { setBinaryOverride } from '../src/main/harness/util'
import { CODEX_STALE_DAYS, noteRemoteLoginFailure, parseRemoteHarnesses, remoteHarnessScript, savedRemoteHarnesses } from '../src/main/locations/remote-harness'
import { threadDiff, threadFileDiff } from '../src/main/review/diff'
import { prStatus } from '../src/main/review/gh'
import { discardThread, mergePreview, mergeThread } from '../src/main/review/merge'
import { parseRemoteSnapshot, remoteGitScript } from '../src/main/review/remote-git'
import { availabilityForLocation } from '../src/main/routing/availability'
import { prepareWorkdir } from '../src/main/threads/worktree'

const SCRATCH = process.env.LEITSTAND_TEST_SCRATCH || tmpdir()
mkdirSync(SCRATCH, { recursive: true })
const tmp = (p: string) => mkdtempSync(join(SCRATCH, p))
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

let sshLog: string
beforeAll(() => {
  const dir = tmp('fake-ssh-')
  sshLog = join(dir, 'calls.log')
  const ssh = join(dir, 'ssh')
  writeFileSync(
    ssh,
    [
      '#!/bin/sh',
      '# Attrappe: letzter Parameter = Befehl am Ziel; FAKE_SSH_FAIL simuliert einen nicht erreichbaren Host',
      'for a; do last=$a; done',
      `echo x >> '${sshLog}'`,
      '[ -n "$FAKE_SSH_FAIL" ] && { echo "ssh: connect to host fake port 22: Connection refused" >&2; exit 255; }',
      'exec /bin/sh -c "$last"',
      ''
    ].join('\n')
  )
  chmodSync(ssh, 0o755)
  setBinaryOverride('ssh', ssh)
})
afterAll(() => setBinaryOverride('ssh', null))
afterEach(() => {
  delete process.env.FAKE_SSH_FAIL
})
beforeEach(() => {
  initContext({ dataDir: tmp('rr-data-'), deviceName: 'test' })
})

function gitRepo(): string {
  const dir = tmp('rr-repo-')
  g(dir, 'init', '-q', '-b', 'main')
  g(dir, 'config', 'user.name', 'Test')
  g(dir, 'config', 'user.email', 'test@example.invalid')
  g(dir, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'app.txt'), 'eins\nzwei\ndrei\n')
  writeFileSync(join(dir, 'alt.txt'), 'wird gelöscht\n')
  g(dir, 'add', '.')
  g(dir, 'commit', '-qm', 'init')
  return dir
}

async function sshThread(title = 'Fix am Ziel') {
  const repoDir = gitRepo()
  const repo = getRepo()
  const project = repo.createProject({ name: 'Remote', path: repoDir })
  repo.updateProject(project.id, { location: 'ssh:fake' })
  const thread = repo.createThread({ projectId: project.id, title, harness: 'codex', status: 'review' })
  const wd = await prepareWorkdir({ projectPath: repoDir, dataDir: getCtx().dataDir, projectId: project.id, threadId: thread.id, title, location: 'ssh:fake' })
  expect(wd.kind).toBe('worktree')
  expect(wd.path).toContain('.leitstand-worktrees')
  repo.updateThread(thread.id, { worktreePath: wd.path, branch: wd.branch })
  g(wd.path, 'config', 'user.name', 'Test')
  g(wd.path, 'config', 'user.email', 'test@example.invalid')
  return { repoDir, project, thread: repo.getThread(thread.id)!, wt: wd.path, branch: wd.branch! }
}

describe('Änderungen am SSH-Ziel', () => {
  it('Diff mit Commit und uncommitteten Änderungen, echter Index bleibt unberührt', async () => {
    const { thread, wt, branch } = await sshThread()
    writeFileSync(join(wt, 'app.txt'), 'eins\nZWEI\ndrei\n')
    g(wt, 'commit', '-qam', 'zwei groß')
    writeFileSync(join(wt, 'neu.txt'), 'neu\n')
    g(wt, 'rm', '-q', 'alt.txt')
    const stagedBefore = g(wt, 'diff', '--cached', '--name-only')
    const d = await threadDiff(thread.id)
    expect(d.reason).toBeNull()
    expect(d.available).toBe(true)
    expect(d.location).toBe('ssh:fake')
    expect(d.branch).toBe(branch)
    expect(d.targetBranch).toBe('main')
    expect(d.commits).toBe(1)
    expect(d.uncommitted).toBe(2)
    expect(d.files.map((f) => `${f.status}:${f.path}`).sort()).toEqual(['added:neu.txt', 'deleted:alt.txt', 'modified:app.txt'])
    expect(g(wt, 'diff', '--cached', '--name-only')).toBe(stagedBefore)
    const f = await threadFileDiff(thread.id, 'app.txt')
    expect(f.lines.filter((l) => l.kind === 'add').map((l) => l.text)).toEqual(['ZWEI'])
    await expect(threadFileDiff(thread.id, '../geheim')).rejects.toThrow(/gehört nicht/)
  })

  it('Übernehmen per Squash am Ziel (ff-only), Ereignis und Status', async () => {
    const { repoDir, thread, wt } = await sshThread()
    writeFileSync(join(wt, 'app.txt'), 'eins\nZWEI\ndrei\n')
    writeFileSync(join(wt, 'neu.txt'), 'neu\n') // uncommittet → wird vorher festgehalten
    const pv = await mergePreview(thread.id)
    expect(pv.blocker).toBeNull()
    expect(pv.ok).toBe(true)
    expect(pv.worktreeUncommitted).toBe(2)
    const before = g(repoDir, 'rev-parse', 'HEAD')
    const r = await mergeThread(thread.id, 'squash')
    expect(r.ok).toBe(true)
    expect(g(repoDir, 'rev-parse', 'HEAD^')).toBe(before)
    expect(g(repoDir, 'rev-parse', 'HEAD')).toBe(r.commit)
    expect(readFileSync(join(repoDir, 'neu.txt'), 'utf8')).toBe('neu\n')
    expect(g(repoDir, 'status', '--porcelain')).toBe('')
    const repo = getRepo()
    expect(repo.getThread(thread.id)!.status).toBe('done')
    const ev = repo.listEvents({ projectId: thread.projectId, type: 'thread.merged', limit: 5 })[0]
    expect(ev.payload.location).toBe('ssh:fake')
    // Danach: schon enthalten
    expect((await mergePreview(thread.id)).ok).toBe(false)
  })

  it('Merge-Modus erzeugt einen Merge-Commit mit zwei Eltern', async () => {
    const { repoDir, thread, wt } = await sshThread()
    writeFileSync(join(wt, 'app.txt'), 'x\n')
    g(wt, 'commit', '-qam', 'x')
    const r = await mergeThread(thread.id, 'merge')
    expect(r.ok).toBe(true)
    expect(g(repoDir, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')).toHaveLength(3)
  })

  it('gesperrt bei Änderungen im Projektordner und bei Konflikt; nichts wird angefasst', async () => {
    const { repoDir, thread, wt } = await sshThread()
    writeFileSync(join(wt, 'app.txt'), 'eins\nTHREAD\ndrei\n')
    g(wt, 'commit', '-qam', 'thread')
    writeFileSync(join(repoDir, 'app.txt'), 'eins\nLOKAL\ndrei\n')
    let pv = await mergePreview(thread.id)
    expect(pv.ok).toBe(false)
    expect(pv.blocker).toMatch(/uncommittete Änderungen/)
    g(repoDir, 'commit', '-qam', 'lokal')
    const head = g(repoDir, 'rev-parse', 'HEAD')
    pv = await mergePreview(thread.id)
    expect(pv.conflicts).toEqual(['app.txt'])
    const r = await mergeThread(thread.id, 'squash')
    expect(r.ok).toBe(false)
    expect(g(repoDir, 'rev-parse', 'HEAD')).toBe(head)
  })

  it('Verwerfen entfernt Worktree und eigenen Branch am Ziel, nie den Projektordner', async () => {
    const { repoDir, thread, wt, branch } = await sshThread()
    writeFileSync(join(wt, 'tmp.txt'), 'x\n')
    await discardThread(thread.id)
    expect(existsSync(wt)).toBe(false)
    expect(existsSync(join(repoDir, '.git'))).toBe(true)
    expect(g(repoDir, 'branch', '--list', branch)).toBe('')
    const ev = getRepo().listEvents({ projectId: thread.projectId, type: 'thread.discarded', limit: 5 })[0]
    expect((ev.payload.notes as string[]).join(' ')).toMatch(/Worktree auf fake entfernt.*Branch .* gelöscht/)
  })

  it('zeigt nie den Projektordner als Worktree, auch wenn worktreePath darauf zeigt', async () => {
    const { repoDir, thread, wt } = await sshThread()
    getRepo().updateThread(thread.id, { worktreePath: repoDir })
    const f = await threadDiff(thread.id)
    expect(f.available).toBe(false)
    expect(f.reason).toMatch(/gehört nicht zu diesem Thread/)
    getRepo().updateThread(thread.id, { worktreePath: wt })
    execFileSync('git', ['worktree', 'remove', '--force', wt], { cwd: repoDir })
    const d = await threadDiff(thread.id)
    expect(d.available).toBe(false)
    expect(d.reason).toMatch(/nicht mehr vorhanden/)
  })

  it('nicht erreichbares Ziel: klare Meldung, Verwerfen bricht ab', async () => {
    const { thread } = await sshThread()
    process.env.FAKE_SSH_FAIL = '1'
    const d = await threadDiff(thread.id)
    expect(d.available).toBe(false)
    expect(d.reason).toMatch(/fake ist nicht erreichbar/)
    await expect(discardThread(thread.id)).rejects.toThrow(/nicht erreichbar/)
    expect(getRepo().getThread(thread.id)!.status).toBe('review')
  })

  it('Pull Request ist für SSH sauber deaktiviert', async () => {
    const { thread } = await sshThread()
    const st = await prStatus(thread.id)
    expect(st.available).toBe(false)
    expect(st.unsupported).toBe(true)
    expect(st.reason).toMatch(/ssh:fake/)
  })

  it('Anzahl ssh-Verbindungen für einen Diff bleibt klein', async () => {
    const { thread } = await sshThread()
    writeFileSync(sshLog, '')
    await threadDiff(thread.id)
    const n = readFileSync(sshLog, 'utf8').split('\n').filter(Boolean).length
    expect(n).toBeLessThanOrEqual(7)
  })
})

describe('Skripte und Parser', () => {
  it('git-Aufruf am Ziel ist gequotet', () => {
    const s = remoteGitScript("/p mit 'x'", ['commit-tree', 'abc', '-m', 'a b; rm -rf /'], { GIT_AUTHOR_NAME: 'L S' })
    expect(s).toContain(`cd '/p mit '\\''x'\\''' `)
    expect(s).toContain(`exec git commit-tree abc -m 'a b; rm -rf /'`)
    expect(s).toContain(`GIT_AUTHOR_NAME='L S'; export GIT_AUTHOR_NAME`)
  })
  it('Snapshot-Ausgabe', () => {
    const tip = 'a'.repeat(40)
    const tree = 'b'.repeat(40)
    expect(parseRemoteSnapshot(`${tip}\n${tree}\n?? x\0`)).toEqual({ tip, tree, status: '?? x\0' })
    expect(parseRemoteSnapshot('kaputt')).toBeNull()
  })
})

describe('Harness-Status am Ziel', () => {
  const now = Date.parse('2026-12-17T10:00:00Z')
  it('wertet Versionen und Logins aus, Codex mit altem Token gilt als abgelaufen', () => {
    const out = [
      'H\tclaude-code\tpath\t/h/.local/bin/claude',
      'H\tclaude-code\tversion\t2.1.332 (Claude Code)',
      'H\tclaude-code\tauth\t{"loggedIn": false, "authMethod": "none"}',
      'H\tcodex\tpath\t/h/.local/bin/codex',
      'H\tcodex\tversion\tcodex-cli 0.147.0',
      'H\tcodex\tlogin\t0:Logged in using ChatGPT',
      'H\tcodex\tmode\tchatgpt',
      'H\tcodex\trefreshed\t2026-08-08T05:58:31.589386Z'
    ].join('\n')
    const r = parseRemoteHarnesses(out, now)
    const claude = r.find((x) => x.harness === 'claude-code')!
    expect(claude).toMatchObject({ installed: true, version: '2.1.332', loggedIn: false })
    const codex = r.find((x) => x.harness === 'codex')!
    expect(codex).toMatchObject({ installed: true, version: '0.147.0', loggedIn: false })
    expect(codex.detail).toMatch(/vermutlich abgelaufen.*131 Tagen/)
    expect(r.find((x) => x.harness === 'gemini')).toMatchObject({ installed: false, loggedIn: false })
  })
  it('frisch erneuerter Codex-Login und „Not logged in“', () => {
    const fresh = new Date(now - (CODEX_STALE_DAYS - 1) * 86_400_000).toISOString()
    const ok = parseRemoteHarnesses(`H\tcodex\tpath\t/c\nH\tcodex\tlogin\t0:Logged in using ChatGPT\nH\tcodex\tmode\tchatgpt\nH\tcodex\trefreshed\t${fresh}`, now)
    expect(ok.find((x) => x.harness === 'codex')).toMatchObject({ loggedIn: true, detail: null })
    const no = parseRemoteHarnesses('H\tcodex\tpath\t/c\nH\tcodex\tlogin\t1:Not logged in', now)
    expect(no.find((x) => x.harness === 'codex')).toMatchObject({ loggedIn: false })
    const api = parseRemoteHarnesses('H\tcodex\tpath\t/c\nH\tcodex\tlogin\t0:Logged in using an API key\nH\tcodex\tmode\tapikey\nH\tcodex\trefreshed\t2020-01-01T00:00:00Z', now)
    expect(api.find((x) => x.harness === 'codex')).toMatchObject({ loggedIn: true })
  })

  it('Skript läuft in einer echten Shell mit Attrappen-CLIs, liest nur auth_mode/last_refresh', () => {
    const home = tmp('rr-home-')
    const bin = join(home, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    mkdirSync(join(home, '.codex'))
    writeFileSync(join(home, '.codex', 'auth.json'), '{"auth_mode": "chatgpt", "tokens": {"access_token": "GEHEIM"}, "last_refresh": "2026-12-10T00:00:00Z"}')
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\ncase "$1" in --version) echo "codex-cli 0.147.0";; login) echo "Logged in using ChatGPT";; esac\n')
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\ncase "$1" in --version) echo "2.1.332 (Claude Code)";; auth) echo \'{"loggedIn": true}\';; esac\n')
    writeFileSync(join(bin, 'gemini'), '#!/bin/sh\nsleep 30\n') // hängt → Zeitlimit greift
    for (const f of ['codex', 'claude', 'gemini']) chmodSync(join(bin, f), 0o755)
    const t0 = Date.now()
    const out = execFileSync('/bin/sh', ['-c', remoteHarnessScript()], { env: { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: home }, encoding: 'utf8', timeout: 40000 })
    expect(Date.now() - t0).toBeLessThan(25000)
    expect(out).not.toContain('GEHEIM')
    const r = parseRemoteHarnesses(out, now)
    expect(r.find((x) => x.harness === 'codex')).toMatchObject({ installed: true, version: '0.147.0', loggedIn: true })
    expect(r.find((x) => x.harness === 'claude-code')).toMatchObject({ installed: true, loggedIn: true })
    expect(r.find((x) => x.harness === 'gemini')).toMatchObject({ installed: true, version: null })
    expect(r.find((x) => x.harness === 'opencode')).toMatchObject({ installed: false })
  }, 45000)

  it('Routing wählt am Ziel nicht installierte oder abgemeldete Harnesses nicht; Laufzeitfehler wird vermerkt', () => {
    const remote = parseRemoteHarnesses('H\tclaude-code\tpath\t/c\nH\tclaude-code\tauth\t{"loggedIn":true}\nH\tcodex\tpath\t/x\nH\tcodex\tlogin\t1:Not logged in', now)
    const av = availabilityForLocation({ 'claude-code': { available: true }, codex: { available: true }, gemini: { available: true } }, 'ssh:fake', remote)
    expect(av['claude-code']).toEqual({ available: true })
    expect(av.codex).toMatchObject({ available: false, reason: 'not_logged_in' })
    expect(av.gemini).toMatchObject({ available: false, reason: 'not_installed' })
    expect(av.opencode).toMatchObject({ available: false })
    // lokal bleibt unverändert
    expect(availabilityForLocation({ codex: { available: true } }, 'local', remote).codex).toEqual({ available: true })

    const repo = getRepo()
    const p = repo.createProject({ name: 'R', path: '/r' })
    repo.db
      .prepare('INSERT INTO location_checks (project_id, location, result_json, checked_at) VALUES (?, ?, ?, ?)')
      .run(p.id, 'ssh:fake', JSON.stringify({ harnesses: parseRemoteHarnesses('H\tcodex\tpath\t/x\nH\tcodex\tlogin\t0:Logged in using ChatGPT', now) }), new Date().toISOString())
    expect(savedRemoteHarnesses(p.id, 'ssh:fake')?.find((h) => h.harness === 'codex')?.loggedIn).toBe(true)
    noteRemoteLoginFailure(p.id, 'ssh:fake', 'codex', 'Letzter Lauf am Ziel: Login abgelaufen')
    expect(savedRemoteHarnesses(p.id, 'ssh:fake')?.find((h) => h.harness === 'codex')).toMatchObject({ loggedIn: false, detail: 'Letzter Lauf am Ziel: Login abgelaufen' })
  })
})
