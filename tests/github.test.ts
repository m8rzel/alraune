// GitHub-Anbindung gegen eine gh-Attrappe (LEITSTAND_GH_BIN) – es geht nichts an GitHub.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { bindProject, cloneRepo, defaultCloneDir, githubStatus, listOwners, listRepos, nameFromUrl, parseRepoList, projectBinding, validRepoName } from '../src/main/github/service'

const root = mkdtempSync(join(tmpdir(), 'leitstand-gh-'))
const log = join(root, 'gh.log')
// Quelle für „klonen“: ein lokales Repo, das die Attrappe per git clone kopiert
const source = join(root, 'source')
mkdirSync(source)
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: source })
writeFileSync(join(source, 'README.md'), '# Quelle\n')
execFileSync('git', ['add', '.'], { cwd: source })
execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: source })

const fakeGh = join(root, 'gh')
writeFileSync(
  fakeGh,
  `#!/bin/sh
echo "$@" >> "${log}"
case "$1 $2" in
  "auth status") [ -f "${root}/loggedout" ] && { echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2; exit 1; }
                 echo "  ✓ Logged in to github.com account testkonto (keyring)"; exit 0 ;;
  "repo list") echo '[{"nameWithOwner":"testkonto/alt","description":"","isPrivate":false,"isFork":false,"updatedAt":"2026-01-01T00:00:00Z","url":"https://github.com/testkonto/alt","defaultBranchRef":{"name":"main"}},{"nameWithOwner":"testkonto/neu","description":"Neu","isPrivate":true,"isFork":false,"updatedAt":"2026-12-01T00:00:00Z","url":"https://github.com/testkonto/neu","defaultBranchRef":{"name":"main"}},{"nameWithOwner":"../böse","url":"x"}]'; exit 0 ;;
  "api --paginate") printf 'firma\\nverein\\n'; exit 0 ;;
  "repo clone") git clone -q "${source}" "$4"; exit $? ;;
esac
echo "unbekannt: $*" >&2; exit 2
`
)
chmodSync(fakeGh, 0o755)
const before = process.env.LEITSTAND_GH_BIN
process.env.LEITSTAND_GH_BIN = fakeGh
afterAll(() => {
  if (before === undefined) delete process.env.LEITSTAND_GH_BIN
  else process.env.LEITSTAND_GH_BIN = before
})

beforeEach(() => {
  initContext({ dataDir: mkdtempSync(join(root, 'data-')), deviceName: 'test' })
})

describe('GitHub über gh', () => {
  it('Status: angemeldet mit Konto, abgemeldet mit Hinweis', async () => {
    expect(await githubStatus()).toMatchObject({ installed: true, loggedIn: true, account: 'testkonto' })
    writeFileSync(join(root, 'loggedout'), '')
    const s = await githubStatus()
    expect(s).toMatchObject({ installed: true, loggedIn: false })
    expect(s.hint).toContain('gh auth login')
    execFileSync('rm', [join(root, 'loggedout')])
  })

  it('Repos: neueste zuerst, ungültige Namen verworfen, Organisationen gelistet', async () => {
    const repos = await listRepos()
    expect(repos.map((r) => r.nameWithOwner)).toEqual(['testkonto/neu', 'testkonto/alt'])
    expect(repos[0]).toMatchObject({ isPrivate: true, nameWithOwner: 'testkonto/neu' })
    expect(await listOwners()).toEqual(['firma', 'verein'])
    await listRepos('firma')
    expect(readFileSync(log, 'utf8')).toContain('repo list firma --limit')
    await expect(listRepos('--help')).rejects.toThrow(/Ungültig/)
    await expect(listRepos('a b; rm')).rejects.toThrow(/Ungültig/)
  })

  it('Klonen nach <Ziel>/<name>, nie über einen vorhandenen Ordner', async () => {
    const parent = join(root, 'ziel')
    const dest = await cloneRepo('testkonto/neu', parent)
    expect(dest).toBe(join(parent, 'neu'))
    expect(existsSync(join(dest, 'README.md'))).toBe(true)
    await expect(cloneRepo('testkonto/neu', parent)).rejects.toThrow(/existiert schon/)
    await expect(cloneRepo('../etc', parent)).rejects.toThrow(/Ungültiger Repo-Name/)
    await expect(cloneRepo('a/b', 'relativ')).rejects.toThrow(/absoluter Pfad/)
  })

  // Lokale Kopie der Quelle; github.com wird per insteadOf auf die Quelle umgelenkt (kein Netz)
  const localClone = () => {
    const dir = mkdtempSync(join(root, 'proj-'))
    execFileSync('git', ['clone', '-q', source, dir])
    execFileSync('git', ['remote', 'remove', 'origin'], { cwd: dir })
    execFileSync('git', ['config', `url.${source}.insteadOf`, 'https://github.com/testkonto/neu.git'], { cwd: dir })
    return dir
  }

  it('Repo anbinden: origin nur setzen, wenn keiner da ist; nichts wird gepusht', async () => {
    const dir = localClone()
    const p = getRepo().createProject({ name: 'P', path: dir })
    expect(await projectBinding(p.id)).toEqual({ isRepo: true, remote: null })
    const b = await bindProject(p.id, 'testkonto/neu')
    expect(b.remote).toMatchObject({ name: 'origin', nameWithOwner: 'testkonto/neu' })
    await expect(bindProject(p.id, 'testkonto/alt')).rejects.toThrow(/Schon verbunden/)
    // fremder origin (z. B. Gitea) bleibt unangetastet, GitHub kommt als „github“ dazu
    const other = localClone()
    execFileSync('git', ['remote', 'add', 'origin', 'https://gitea.example/x/y.git'], { cwd: other })
    const q = getRepo().createProject({ name: 'Q', path: other })
    expect((await bindProject(q.id, 'testkonto/neu')).remote).toMatchObject({ name: 'github', nameWithOwner: 'testkonto/neu' })
    expect(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: other, encoding: 'utf8' }).trim()).toBe('https://gitea.example/x/y.git')
    // keine gemeinsame Geschichte: nichts eingetragen
    const foreign = mkdtempSync(join(root, 'proj-'))
    execFileSync('git', ['init', '-q'], { cwd: foreign })
    writeFileSync(join(foreign, 'a.txt'), 'x')
    execFileSync('git', ['add', '.'], { cwd: foreign })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'fremd'], { cwd: foreign })
    execFileSync('git', ['config', `url.${source}.insteadOf`, 'https://github.com/testkonto/neu.git'], { cwd: foreign })
    const f = getRepo().createProject({ name: 'F', path: foreign })
    await expect(bindProject(f.id, 'testkonto/neu')).rejects.toThrow(/keine gemeinsame Geschichte/)
    expect(execFileSync('git', ['remote'], { cwd: foreign, encoding: 'utf8' }).trim()).toBe('')
    const plain = getRepo().createProject({ name: 'R', path: mkdtempSync(join(root, 'plain-')) })
    await expect(bindProject(plain.id, 'testkonto/neu')).rejects.toThrow(/kein Git-Repo/)
    expect(readFileSync(log, 'utf8')).not.toMatch(/push|repo create/)
  })

  it('Hilfsfunktionen', () => {
    expect(nameFromUrl('git@github.com:a/b.git')).toBe('a/b')
    expect(nameFromUrl('https://github.com/a/b')).toBe('a/b')
    expect(nameFromUrl('https://gitlab.com/a/b')).toBeNull()
    expect(validRepoName('a/..')).toBe(false)
    expect(parseRepoList('')).toEqual([])
    const p = getRepo().createProject({ name: 'X', path: join(root, 'ziel', 'neu') })
    expect(p).toBeTruthy()
    expect(defaultCloneDir()).toBe(join(root, 'ziel'))
  })
})
