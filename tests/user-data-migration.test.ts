// Umzug des Datenordners „leitstand“ → „Alraune“, nur in temporären Ordnern (nie der echte Datenordner).
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ATTEMPTS_FILE, MAX_ATTEMPTS, MIGRATION_MARKER, OLD_FOLDER_NOTE, migrateUserData, rewritePaths } from '../src/main/user-data-migration'
import { NATIVE_HOST_NAME } from '../src/shared/extension-bridge'
import { refreshNativeHost } from '../src/main/browser/extension-bridge'
import { DATA_FOLDER_NAME, INTERNAL_NAME } from '../src/shared/brand'

let appData = ''
let oldDir = ''
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim()

/** Alter Datenordner wie in echt: DB im WAL-Modus mit offenen Änderungen, Partition, Kopplung, Erweiterung, Cache, Worktree. */
function buildOld(withWorktree = false): { repo?: string } {
  oldDir = join(appData, INTERNAL_NAME)
  mkdirSync(join(oldDir, 'data', 'attachments'), { recursive: true })
  const db = new Database(join(oldDir, 'data', 'leitstand.db'))
  db.pragma('journal_mode = WAL')
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, worktree_path TEXT, meta TEXT, n INTEGER);
    CREATE TABLE secrets (name TEXT, value TEXT);
    CREATE VIRTUAL TABLE fts USING fts5(body);`)
  const ins = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?)')
  for (let i = 0; i < 50; i++) ins.run(`t${i}`, join(oldDir, 'data', 'worktrees', 'p', `t${i}`), JSON.stringify({ file: join(oldDir, 'data', 'attachments', `a${i}.png`) }), i)
  db.prepare('INSERT INTO secrets VALUES (?, ?)').run('token', 'ss:' + Buffer.from('verschlüsselt-mit-leitstand-safe-storage').toString('base64'))
  db.prepare('INSERT INTO fts VALUES (?)').run('hallo welt')
  // nicht schließen vor dem Kopieren: Änderungen liegen (teils) noch im WAL
  writeFileSync(join(oldDir, 'data', 'attachments', 'a1.png'), Buffer.alloc(2048, 7))
  mkdirSync(join(oldDir, 'Partitions', 'leitstand-browser', 'Local Storage'), { recursive: true })
  writeFileSync(join(oldDir, 'Partitions', 'leitstand-browser', 'Local Storage', 'x.ldb'), 'ls')
  writeFileSync(join(oldDir, 'extension-bridge.json'), JSON.stringify({ socket: join(oldDir, 'run', 'bridge.sock'), token: 'a'.repeat(64) }))
  mkdirSync(join(oldDir, 'chrome-extension'), { recursive: true })
  writeFileSync(join(oldDir, 'chrome-extension', 'manifest.json'), '{}')
  mkdirSync(join(oldDir, 'Cache', 'Cache_Data'), { recursive: true })
  writeFileSync(join(oldDir, 'Cache', 'Cache_Data', 'big'), Buffer.alloc(4096))
  mkdirSync(join(oldDir, 'run'), { recursive: true })
  symlinkSync('rechner-999999', join(oldDir, 'SingletonLock'))
  symlinkSync('data/attachments', join(oldDir, 'link-to-attachments'))
  db.close()
  if (!withWorktree) return {}
  const repo = join(appData, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.txt'), 'a')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'a')
  mkdirSync(join(oldDir, 'data', 'worktrees', 'p'), { recursive: true })
  git(repo, 'worktree', 'add', '-q', '-b', 'thread-1', join(oldDir, 'data', 'worktrees', 'p', 't1'))
  return { repo }
}

beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), 'alraune-umzug-'))
})
afterEach(() => {
  rmSync(appData, { recursive: true, force: true })
})

const run = (extra: Partial<Parameters<typeof migrateUserData>[0]> = {}) =>
  migrateUserData({ appData, from: INTERNAL_NAME, to: DATA_FOLDER_NAME, now: () => new Date('2026-12-21T13:00:00Z'), oldInstanceRunning: () => false, home: join(appData, 'home'), ...extra })

describe('Datenordner-Umzug', () => {
  it('kopiert alles, prüft, schreibt Pfade um, lässt den alten Ordner unverändert (plus Hinweis)', () => {
    const { repo } = buildOld(true)
    // Claude-Code-Sitzung des Worktrees unter dem alten Pfad
    const enc = (p: string) => p.replace(/[^a-zA-Z0-9]/g, '-')
    const sessions = join(appData, 'home', '.claude', 'projects')
    mkdirSync(join(sessions, enc(join(oldDir, 'data', 'worktrees', 'p', 't1'))), { recursive: true })
    writeFileSync(join(sessions, enc(join(oldDir, 'data', 'worktrees', 'p', 't1')), 's1.jsonl'), '{}')
    mkdirSync(join(sessions, enc(oldDir) + '2-fremd'), { recursive: true })
    const oldDbBefore = readFileSync(join(oldDir, 'data', 'leitstand.db'))
    const r = run()
    const newDir = join(appData, DATA_FOLDER_NAME)
    expect(r).toEqual({ userData: newDir, status: 'migrated' })
    expect(existsSync(join(newDir, MIGRATION_MARKER))).toBe(true)
    // Dateien, Partition, Kopplung, Erweiterung, Symlink da; Cache, Laufzeit-Dateien nicht
    expect(readFileSync(join(newDir, 'data', 'attachments', 'a1.png')).length).toBe(2048)
    expect(readFileSync(join(newDir, 'Partitions', 'leitstand-browser', 'Local Storage', 'x.ldb'), 'utf8')).toBe('ls')
    expect(existsSync(join(newDir, 'extension-bridge.json'))).toBe(true)
    expect(existsSync(join(newDir, 'chrome-extension', 'manifest.json'))).toBe(true)
    expect(readlinkSync(join(newDir, 'link-to-attachments'))).toBe('data/attachments')
    expect(existsSync(join(newDir, 'Cache'))).toBe(false)
    expect(existsSync(join(newDir, 'run'))).toBe(false)
    expect(existsSync(join(newDir, 'SingletonLock'))).toBe(false)
    expect(existsSync(join(newDir, 'data', 'leitstand.db-wal'))).toBe(false)
    // Datenbank vollständig, Pfade umgeschrieben, verschlüsselte Werte unverändert, FTS intakt
    const db = new Database(join(newDir, 'data', 'leitstand.db'), { readonly: true })
    expect((db.prepare('SELECT count(*) n FROM threads').get() as { n: number }).n).toBe(50)
    const t1 = db.prepare(`SELECT worktree_path, meta FROM threads WHERE id = 't1'`).get() as { worktree_path: string; meta: string }
    expect(t1.worktree_path).toBe(join(newDir, 'data', 'worktrees', 'p', 't1'))
    expect(JSON.parse(t1.meta).file).toBe(join(newDir, 'data', 'attachments', 'a1.png'))
    expect((db.prepare('SELECT value FROM secrets').get() as { value: string }).value).toBe('ss:' + Buffer.from('verschlüsselt-mit-leitstand-safe-storage').toString('base64'))
    expect((db.prepare(`SELECT count(*) n FROM fts WHERE fts MATCH 'hallo'`).get() as { n: number }).n).toBe(1)
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok')
    db.close()
    // alter Ordner: Datenbank unverändert, Hinweisdatei liegt
    expect(readFileSync(join(oldDir, 'data', 'leitstand.db')).equals(oldDbBefore)).toBe(true)
    expect(readFileSync(join(oldDir, OLD_FOLDER_NOTE), 'utf8')).toMatch(/Sicherung, seit Umzug nach „Alraune“/)
    expect(existsSync(join(oldDir, 'Cache', 'Cache_Data', 'big'))).toBe(true)
    // Worktree: Git kennt den neuen Ort
    const list = git(repo!, 'worktree', 'list', '--porcelain')
    expect(list).toContain(join(newDir, 'data', 'worktrees', 'p', 't1'))
    expect(git(join(newDir, 'data', 'worktrees', 'p', 't1'), 'branch', '--show-current')).toBe('thread-1')
    // Sitzung auch unter dem neuen Pfad (Kopie), fremder Ordner mit ähnlichem Namen nicht
    expect(existsSync(join(sessions, enc(join(newDir, 'data', 'worktrees', 'p', 't1')), 's1.jsonl'))).toBe(true)
    expect(existsSync(join(sessions, enc(join(oldDir, 'data', 'worktrees', 'p', 't1')), 's1.jsonl'))).toBe(true)
    expect(readdirSync(sessions).filter((n) => n.startsWith(enc(newDir) + '2'))).toEqual([])
    // keine Zwischenordner übrig
    expect(readdirSync(appData).filter((n) => n.includes('.umzug-'))).toEqual([])
  })

  it('Fehler mitten im Kopieren: Kopie wird verworfen, der alte Ordner bleibt in Gebrauch', () => {
    buildOld()
    const r = run({ failAfterFiles: 2 })
    expect(r.status).toBe('failed')
    expect(r.userData).toBe(oldDir)
    expect(r.error).toMatch(/Testfehler/)
    expect(existsSync(join(appData, DATA_FOLDER_NAME))).toBe(false)
    expect(readdirSync(appData).filter((n) => n.includes('.umzug-'))).toEqual([])
    expect(existsSync(join(oldDir, OLD_FOLDER_NOTE))).toBe(false)
    // nächster Start versucht es erneut und schafft es
    expect(run().status).toBe('migrated')
  })

  it('nach MAX_ATTEMPTS Fehlversuchen kein automatischer Versuch mehr; liegengebliebene Zwischenordner werden entfernt', () => {
    buildOld()
    for (let i = 0; i < MAX_ATTEMPTS; i++) expect(run({ failAfterFiles: 1 })).toMatchObject({ status: 'failed', userData: oldDir })
    // Absturz mitten im Kopieren hinterlässt einen Zwischenordner
    mkdirSync(join(appData, `${DATA_FOLDER_NAME}.umzug-alt`, 'data'), { recursive: true })
    const r = run()
    expect(r).toMatchObject({ status: 'failed', userData: oldDir, gaveUp: true })
    expect(r.error).toMatch(/Testfehler/)
    expect(existsSync(join(appData, DATA_FOLDER_NAME))).toBe(false)
    // Zähler löschen = neu versuchen; dabei wird der alte Zwischenordner aufgeräumt
    rmSync(join(oldDir, ATTEMPTS_FILE))
    expect(run().status).toBe('migrated')
    expect(readdirSync(appData).filter((n) => n.includes('.umzug-'))).toEqual([])
    expect(existsSync(join(appData, DATA_FOLDER_NAME, ATTEMPTS_FILE))).toBe(false)
  })

  it('SQLite-Dateien in Worktrees werden byte-genau kopiert (kein VACUUM)', () => {
    buildOld()
    const wt = join(oldDir, 'data', 'worktrees', 'p', 't9')
    mkdirSync(wt, { recursive: true })
    const db = new Database(join(wt, 'fixture.db'))
    db.exec('CREATE TABLE a (x); INSERT INTO a VALUES (1); DELETE FROM a;')
    db.close()
    expect(run().status).toBe('migrated')
    const copy = join(appData, DATA_FOLDER_NAME, 'data', 'worktrees', 'p', 't9', 'fixture.db')
    expect(readFileSync(copy).equals(readFileSync(join(wt, 'fixture.db')))).toBe(true)
  })

  it('zweiter Start: kein erneuter Umzug', () => {
    buildOld()
    expect(run().status).toBe('migrated')
    writeFileSync(join(appData, DATA_FOLDER_NAME, 'neu-seit-umzug.txt'), 'x')
    const r = run()
    expect(r).toEqual({ userData: join(appData, DATA_FOLDER_NAME), status: 'current' })
    expect(existsSync(join(appData, DATA_FOLDER_NAME, 'neu-seit-umzug.txt'))).toBe(true)
  })

  it('Neuinstallation ohne alten Ordner: gleich der neue Ordner', () => {
    expect(run()).toEqual({ userData: join(appData, DATA_FOLDER_NAME), status: 'current' })
  })

  it('läuft noch eine alte Instanz, wird diesmal nicht umgezogen', () => {
    buildOld()
    expect(run({ oldInstanceRunning: () => true })).toEqual({ userData: oldDir, status: 'deferred' })
    expect(existsSync(join(appData, DATA_FOLDER_NAME))).toBe(false)
  })

  it('ein neuer Ordner ohne Marke (abgebrochener Versuch) wird beiseitegelegt, nicht gelöscht', () => {
    buildOld()
    mkdirSync(join(appData, DATA_FOLDER_NAME))
    writeFileSync(join(appData, DATA_FOLDER_NAME, 'rest.txt'), 'r')
    expect(run().status).toBe('migrated')
    const aside = readdirSync(appData).find((n) => n.startsWith(`${DATA_FOLDER_NAME}.unvollständig-`))!
    expect(readFileSync(join(appData, aside, 'rest.txt'), 'utf8')).toBe('r')
  })

  it('rewritePaths ändert nur Text mit dem genauen Präfix', () => {
    const f = join(appData, 'x.db')
    const db = new Database(f)
    db.exec(`CREATE TABLE a (p TEXT, n INTEGER, b BLOB)`)
    db.prepare('INSERT INTO a VALUES (?, ?, ?)').run('/A/leitstand/x', 1, Buffer.from('/A/leitstand/x'))
    db.prepare('INSERT INTO a VALUES (?, ?, ?)').run('/A/leitstand2/x', 2, null)
    db.close()
    expect(rewritePaths(f, '/A/leitstand/', '/A/Alraune/')).toBe(1)
    const d2 = new Database(f, { readonly: true })
    expect((d2.prepare('SELECT p FROM a ORDER BY n').all() as { p: string }[]).map((r) => r.p)).toEqual(['/A/Alraune/x', '/A/leitstand2/x'])
    d2.close()
  })

  it('Host-Manifest und Kopplung zeigen nach dem Umzug beim nächsten Start auf den neuen Ordner', () => {
    buildOld()
    const chromeHosts = join(appData, 'Google', 'Chrome', 'NativeMessagingHosts')
    mkdirSync(chromeHosts, { recursive: true })
    writeFileSync(join(chromeHosts, `${NATIVE_HOST_NAME}.json`), JSON.stringify({ name: NATIVE_HOST_NAME, path: join(oldDir, 'native-host', 'alraune-bridge-host') }))
    const { userData } = run()
    const src = mkdtempSync(join(tmpdir(), 'alraune-host-src-'))
    try {
      writeFileSync(join(src, 'host.cjs'), '// host')
      mkdirSync(join(src, 'chrome'))
      writeFileSync(join(src, 'chrome', 'manifest.json'), '{"version":"0.2.0"}')
      const written = refreshNativeHost({ dataDir: userData, execPath: '/Applications/Alraune Test.app/Contents/MacOS/Alraune', hostSource: join(src, 'host.cjs'), extensionSource: join(src, 'chrome'), hostDirs: [chromeHosts] })
      expect(written).toEqual([join(chromeHosts, `${NATIVE_HOST_NAME}.json`)])
      const m = JSON.parse(readFileSync(written![0], 'utf8'))
      expect(m.path).toBe(join(userData, 'native-host', 'alraune-bridge-host'))
      expect(JSON.parse(readFileSync(join(userData, 'extension-bridge.json'), 'utf8')).socket.startsWith(join(userData))).toBe(true)
      expect(readFileSync(join(userData, 'native-host', 'alraune-bridge-host'), 'utf8')).toContain(`'/Applications/Alraune Test.app/Contents/MacOS/Alraune'`)
      expect(JSON.parse(readFileSync(join(userData, 'chrome-extension', 'manifest.json'), 'utf8')).version).toBe('0.2.0')
      // zweiter Start: nichts zu schreiben
      expect(refreshNativeHost({ dataDir: userData, execPath: '/Applications/Alraune Test.app/Contents/MacOS/Alraune', hostSource: join(src, 'host.cjs'), extensionSource: join(src, 'chrome'), hostDirs: [chromeHosts] })).toEqual([])
      expect(lstatSync(join(userData, 'native-host', 'alraune-bridge-host')).mode & 0o777).toBe(0o700)
    } finally {
      rmSync(src, { recursive: true, force: true })
    }
  })
})
