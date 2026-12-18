// Private Marktplätze über die vorhandene Git-Anmeldung, gegen einen lokalen Git-Server (https mit selbst signiertem
// Zertifikat, git http-backend, Basic-Auth). Die „Anmeldung“ ist ein Credential-Helfer in einer Test-gitconfig – wie
// gh auth login es einrichtet. Ohne Helfer bzw. für Plugin-Quellen aus dem Katalog: verständliche Meldung statt Dialog.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initContext } from '../src/main/context'
import { addMarketplace, installPlugin, listMarketplaces, updateMarketplace } from '../src/main/hub/plugins'

const USER = 'testnutzer'
const PASS = 'test-passwort-123'
let srv: Server
let base = ''
let root = ''
const saved: Record<string, string | undefined> = {}
const setEnv = (k: string, v: string) => ((saved[k] = process.env[k]), (process.env[k] = v))

function gitIn(dir: string, ...args: string[]) {
  // Ohne Signatur (die echte gitconfig könnte commit.gpgsign mit dem eigenen Schlüssel verlangen)
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: dir, stdio: 'ignore' })
}
function bareRepo(name: string, files: Record<string, string>) {
  const work = join(root, 'work', name)
  for (const [p, s] of Object.entries(files)) {
    mkdirSync(join(work, p, '..'), { recursive: true })
    writeFileSync(join(work, p), s)
  }
  gitIn(work, 'init', '-q', '-b', 'main')
  gitIn(work, 'add', '.')
  gitIn(work, 'commit', '-q', '-m', 'init')
  gitIn(root, 'clone', '-q', '--bare', work, join(root, 'srv', `${name}.git`))
  writeFileSync(join(root, 'srv', `${name}.git`, 'git-daemon-export-ok'), '')
}

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-privat-')), deviceName: 'Test' })
  root = mkdtempSync(join(tmpdir(), 'leitstand-gitsrv-'))
  // Test-gitconfig statt der echten, bevor der erste git-Aufruf läuft: selbst signiertes Zertifikat, noch keine Anmeldung
  writeFileSync(join(root, 'gitconfig'), '[http]\n\tsslVerify = false\n')
  setEnv('GIT_CONFIG_GLOBAL', join(root, 'gitconfig'))
  setEnv('GIT_CONFIG_NOSYSTEM', '1')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(root, 'key.pem'), '-out', join(root, 'cert.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' })
  bareRepo('markt', {
    '.claude-plugin/marketplace.json': JSON.stringify({
      name: 'firmenmarkt',
      plugins: [
        { name: 'intern', source: './plugins/intern' },
        { name: 'extern', source: { source: 'url', url: 'PLACEHOLDER' } }
      ]
    }),
    'plugins/intern/.claude-plugin/plugin.json': JSON.stringify({ name: 'intern', description: 'Intern' }),
    'plugins/intern/skills/hallo/SKILL.md': '---\nname: hallo\ndescription: Hallo\n---\nHallo\n'
  })
  bareRepo('plugin', { '.claude-plugin/plugin.json': JSON.stringify({ name: 'extern' }) })
  const backend = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git-http-backend')
  const expected = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64')
  srv = createServer({ key: execFileSync('cat', [join(root, 'key.pem')]), cert: execFileSync('cat', [join(root, 'cert.pem')]) }, (req, res) => {
    // alles privat: ohne passende Anmeldung 401
    if (req.headers.authorization !== expected) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="privat"' }).end()
      return
    }
    const u = new URL(req.url ?? '/', 'https://127.0.0.1')
    const cgi = spawn(backend, [], {
      env: { GIT_PROJECT_ROOT: join(root, 'srv'), GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: u.pathname, QUERY_STRING: u.search.slice(1), REQUEST_METHOD: req.method ?? 'GET', CONTENT_TYPE: req.headers['content-type'] ?? '', REMOTE_USER: USER }
    })
    req.pipe(cgi.stdin)
    let head = Buffer.alloc(0)
    let sent = false
    cgi.stdout.on('data', (chunk: Buffer) => {
      if (sent) return void res.write(chunk)
      head = Buffer.concat([head, chunk])
      const i = head.indexOf('\r\n\r\n')
      if (i < 0) return
      const lines = head.subarray(0, i).toString().split('\r\n')
      let status = 200
      const headers: Record<string, string> = {}
      for (const l of lines) {
        const [k, ...v] = l.split(':')
        if (k.toLowerCase() === 'status') status = Number(v.join(':').trim().split(' ')[0])
        else headers[k] = v.join(':').trim()
      }
      res.writeHead(status, headers)
      res.write(head.subarray(i + 4))
      sent = true
    })
    cgi.stdout.on('end', () => res.end())
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  base = `https://127.0.0.1:${(srv.address() as AddressInfo).port}`
  // Katalog des Marktplatzes nennt ein privates Plugin-Repo auf demselben Server
  const work = join(root, 'work', 'markt')
  const mj = join(work, '.claude-plugin', 'marketplace.json')
  writeFileSync(mj, execFileSync('cat', [mj], { encoding: 'utf8' }).replace('PLACEHOLDER', `${base}/plugin.git`))
  gitIn(work, 'commit', '-q', '-am', 'url')
  gitIn(work, 'push', '-q', join(root, 'srv', 'markt.git'), 'main')
})
afterAll(() => {
  srv?.close()
  for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v))
})

describe('Privater Marktplatz über die Git-Anmeldung', () => {
  it('ohne Anmeldung: verständliche Meldung, kein Dialog', async () => {
    await expect(addMarketplace(`${base}/markt.git`)).rejects.toThrow(/Kein Zugriff auf das Repo.*melde dich in Git an/)
  })

  it('mit Anmeldung (Credential-Helfer): hinzufügen und aktualisieren', async () => {
    writeFileSync(join(root, 'gitconfig'), `[http]\n\tsslVerify = false\n[credential]\n\thelper = "!f() { echo username=${USER}; echo password=${PASS}; }; f"\n`)
    const m = await addMarketplace(`${base}/markt.git`)
    expect(m.name).toBe('firmenmarkt')
    expect((await updateMarketplace('firmenmarkt')).name).toBe('firmenmarkt')
    expect(listMarketplaces().map((x) => x.name)).toContain('firmenmarkt')
    // Plugin im Marktplatz selbst: aus dem schon geholten Ordner
    expect((await installPlugin('firmenmarkt', 'intern')).name).toBe('intern')
  })

  it('Plugin-Quelle aus dem Katalog bekommt die Anmeldung nicht', async () => {
    await expect(installPlugin('firmenmarkt', 'extern')).rejects.toThrow(/Plugin-Quellen eines Marktplatzes müssen öffentlich sein/)
  })
})
