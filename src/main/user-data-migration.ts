// Umzug des Datenordners von „leitstand“ nach „Alraune“ (Application Support bzw. %APPDATA% / ~/.config).
// Ohne Electron, damit testbar; index.ts ruft das vor allem anderen auf (vor DB, Server, Brücke, Sitzungen).
//
// Ablauf beim ersten Start der neuen Version:
// 1. Steht im neuen Ordner die Marke MIGRATION_MARKER, wird er genommen. Gibt es den alten Ordner nicht, auch (Neuinstallation).
// 2. Sonst wird der alte Ordner vollständig in einen Zwischenordner KOPIERT (nicht verschoben). SQLite-Datenbanken
//    kommen per VACUUM INTO hinein (konsistent samt WAL, auch wenn noch etwas offen wäre), Caches von Chromium nicht.
// 3. Prüfung: gleiche Dateien und Größen (außer Datenbanken), integrity_check und gleiche Zeilenzahlen je Tabelle.
// 4. Absolute Pfade auf den alten Ordner in der Haupt-Datenbank werden auf den neuen umgeschrieben (Worktrees, Anhänge …),
//    danach sagt `git worktree repair` jedem kopierten Worktree, wo er jetzt liegt.
// 5. Erst dann Umbenennen des Zwischenordners in den neuen Namen, Marke schreiben, danach Worktrees reparieren und
//    Claude-Code-Sitzungen kopieren, Hinweisdatei in den alten Ordner.
// Bei einem Fehler wird nur der eigene Zwischenordner entfernt, die App läuft mit dem alten Ordner weiter. Nach
// MAX_ATTEMPTS Fehlversuchen kein automatischer Versuch mehr (Zähler ATTEMPTS_FILE im alten Ordner löschen = neu versuchen).
//
// Schlüsselbund/safeStorage: Der Eintrag heißt „<App-Name> Safe Storage“. Der App-Name bleibt INTERNAL_NAME (index.ts),
// nur der Pfad ändert sich – verschlüsselte Werte (Connector-Geheimnisse, Cookies der Partitionen) bleiben lesbar.
import { execFileSync } from 'node:child_process'
import { closeSync, constants, copyFileSync, cpSync, existsSync, lstatSync, openSync, readSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { homedir } from 'node:os'
import Database from 'better-sqlite3'
import { claudeProjectDirName } from './handoff/paths'

export const MIGRATION_MARKER = '.umzug-von-leitstand.json'
export const OLD_FOLDER_NOTE = 'ALRAUNE-UMZUG.txt'
/** Fehlversuche (im alten Ordner): nach MAX_ATTEMPTS kein automatischer Versuch mehr, sonst kopiert jeder Start erneut */
export const ATTEMPTS_FILE = '.umzug-versuche.json'
export const MAX_ATTEMPTS = 3
/** Worktrees der Projekte: Dateien darin byte-genau kopieren, auch eingecheckte Datenbanken (kein VACUUM) */
const WORKTREES_REL = join('data', 'worktrees') + sep

/** Chromium-Caches: werden neu angelegt, kopieren wäre nur Zeit und Platz. */
const SKIP_TOP = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'GPUPersistentCache', 'ShaderCache', 'Crashpad', 'run'])
/** Laufzeit-Dateien, die zur alten Instanz gehören. */
const SKIP_NAMES = new Set(['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'DevToolsActivePort', '.DS_Store', 'RunningChromeVersion'])
/** SQLite-Begleitdateien: VACUUM INTO schreibt die Datenbank vollständig, diese gehören nicht dazu. */
const SQLITE_SIDE = /-(wal|shm|journal)$/

export interface MigrationResult {
  userData: string
  /**
   * migrated = gerade umgezogen; current = schon umgezogen oder Neuinstallation; failed = alter Ordner bleibt in Gebrauch;
   * deferred = eine alte Instanz läuft noch mit dem alten Ordner – diesmal nicht umziehen, alter Ordner bleibt in Gebrauch
   */
  status: 'migrated' | 'current' | 'failed' | 'deferred'
  error?: string
  /** failed: wurde diesmal gar nicht versucht (zu viele Fehlversuche) */
  gaveUp?: boolean
  /** failed: wie viele automatische Versuche noch kommen */
  attemptsLeft?: number
}

export interface MigrationOptions {
  /** Elternordner (app.getPath('appData')) */
  appData: string
  from: string
  to: string
  now?: () => Date
  /** Haupt-Datenbank relativ zum Datenordner, in der Pfade umgeschrieben werden */
  mainDb?: string
  /** Tests: Fehler mitten im Kopieren auslösen */
  failAfterFiles?: number
  /** git für `worktree repair`; null = nicht reparieren */
  git?: string | null
  /** Heimatordner für Claude-Code-Sitzungen (~/.claude/projects); null = nicht kopieren */
  home?: string | null
  /** Läuft eine Instanz mit dem alten Ordner? Standard: Chromiums SingletonLock („rechner-pid“) zeigt auf einen lebenden Prozess */
  oldInstanceRunning?: (oldDir: string) => boolean
}

/** SingletonLock ist unter macOS/Linux ein Symlink auf „<rechner>-<pid>“. */
export function singletonLockAlive(dir: string): boolean {
  try {
    const target = readlinkSync(join(dir, 'SingletonLock'))
    const pid = Number(/-(\d+)$/.exec(target)?.[1])
    if (!pid || pid === process.pid) return false
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: Prozess gibt es, gehört aber jemand anderem
    return (err as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

function isSqlite(file: string): boolean {
  try {
    const fd = openSync(file, 'r')
    try {
      const head = Buffer.alloc(16)
      return readSync(fd, head, 0, 16, 0) === 16 && head.toString('latin1') === 'SQLite format 3\u0000'
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

interface CopyState {
  files: Map<string, number>
  dbs: string[]
  count: number
  failAfter?: number
}

function copyTree(src: string, dest: string, root: string, st: CopyState, top: boolean): void {
  mkdirSync(dest, { recursive: true })
  for (const name of readdirSync(src)) {
    if (SKIP_NAMES.has(name) || (top && (SKIP_TOP.has(name) || name === OLD_FOLDER_NOTE || name === ATTEMPTS_FILE))) continue
    const s = join(src, name)
    const d = join(dest, name)
    const info = lstatSync(s)
    if (info.isSymbolicLink()) {
      symlinkSync(readlinkSync(s), d)
    } else if (info.isDirectory()) {
      copyTree(s, d, root, st, false)
    } else if (info.isFile()) {
      const rel = relative(root, s)
      const inWorktree = rel.startsWith(WORKTREES_REL)
      if (!inWorktree && SQLITE_SIDE.test(name) && existsSync(s.replace(SQLITE_SIDE, ''))) continue
      if (st.failAfter !== undefined && st.count >= st.failAfter) throw new Error('Testfehler beim Kopieren')
      if (info.size >= 16 && !inWorktree && isSqlite(s)) {
        const db = new Database(s, { readonly: true, fileMustExist: true })
        try {
          db.prepare('VACUUM INTO ?').run(d)
        } finally {
          db.close()
        }
        st.dbs.push(rel)
      } else {
        // APFS/btrfs: Klon statt Kopie (sofort, kein Platz); sonst normale Kopie
        copyFileSync(s, d, constants.COPYFILE_FICLONE)
        st.files.set(rel, info.size)
      }
      st.count++
    }
    // Sockets, FIFOs u. Ä. gehören zur laufenden Instanz und werden nicht kopiert
  }
}

function tableCounts(file: string): Record<string, number> {
  const db = new Database(file, { readonly: true, fileMustExist: true })
  try {
    const out: Record<string, number> = {}
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[]
    for (const { name } of tables) out[name] = (db.prepare(`SELECT count(*) AS n FROM "${name.replace(/"/g, '""')}"`).get() as { n: number }).n
    return out
  } finally {
    db.close()
  }
}

function verify(oldDir: string, newDir: string, st: CopyState): void {
  for (const [rel, size] of st.files) {
    const p = join(newDir, rel)
    if (!existsSync(p) || statSync(p).size !== size) throw new Error(`Kopie unvollständig: ${rel}`)
  }
  for (const rel of st.dbs) {
    const db = new Database(join(newDir, rel), { readonly: true, fileMustExist: true })
    try {
      const r = db.pragma('integrity_check', { simple: true })
      if (r !== 'ok') throw new Error(`Datenbank ${rel} beschädigt: ${String(r)}`)
    } finally {
      db.close()
    }
    const a = tableCounts(join(oldDir, rel))
    const b = tableCounts(join(newDir, rel))
    for (const [t, n] of Object.entries(a)) if (b[t] !== n) throw new Error(`Datenbank ${rel}: Tabelle ${t} hat ${b[t]} statt ${n} Zeilen`)
  }
}

/** Absolute Pfade auf den alten Ordner in allen Textspalten gewöhnlicher Tabellen umschreiben. */
export function rewritePaths(dbFile: string, oldPrefix: string, newPrefix: string): number {
  const db = new Database(dbFile, { fileMustExist: true })
  let changed = 0
  try {
    const tables = db
      .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .all() as { name: string; sql: string | null }[]
    // Virtuelle Tabellen (FTS) und ihre Schattentabellen nicht direkt anfassen; Trigger der Basistabellen halten sie aktuell
    const virtual = tables.filter((t) => /^\s*CREATE\s+VIRTUAL/i.test(t.sql ?? '')).map((t) => t.name)
    const isShadow = (n: string) => virtual.some((v) => n.startsWith(v + '_'))
    const q = (s: string) => `"${s.replace(/"/g, '""')}"`
    db.transaction(() => {
      for (const t of tables) {
        if (virtual.includes(t.name) || isShadow(t.name)) continue
        const cols = db.prepare(`PRAGMA table_info(${q(t.name)})`).all() as { name: string; type: string }[]
        for (const c of cols) {
          if (c.type && !/TEXT|CHAR|CLOB|JSON/i.test(c.type)) continue
          const r = db
            .prepare(`UPDATE ${q(t.name)} SET ${q(c.name)} = replace(${q(c.name)}, ?, ?) WHERE typeof(${q(c.name)}) = 'text' AND instr(${q(c.name)}, ?) > 0`)
            .run(oldPrefix, newPrefix, oldPrefix)
          changed += r.changes
        }
      }
    })()
  } finally {
    db.close()
  }
  return changed
}

/** Jedem kopierten Worktree sagen, wo er jetzt liegt (aktualisiert die Verwaltungsdatei im Repo). */
function repairWorktrees(root: string, git: string): void {
  const base = join(root, 'data', 'worktrees')
  if (!existsSync(base)) return
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (!lstatSync(p).isDirectory()) continue
      if (existsSync(join(p, '.git')) && lstatSync(join(p, '.git')).isFile()) {
        try {
          execFileSync(git, ['-C', p, 'worktree', 'repair'], { stdio: 'ignore', timeout: 20_000 })
        } catch {
          /* Repo fehlt (z. B. gelöscht): der Worktree bleibt, wie er ist */
        }
      } else walk(p, depth + 1)
    }
  }
  walk(base, 0)
}

/**
 * Claude Code findet Sitzungen über den Arbeitsordner (~/.claude/projects/<kodierter Pfad>). Damit Threads in Worktrees nach
 * dem Umzug ihre Sitzung fortsetzen können, werden diese Ordner unter dem neuen Pfad KOPIERT (die alten bleiben).
 */
export function copyClaudeSessions(home: string, oldDir: string, newDir: string): number {
  const base = join(home, '.claude', 'projects')
  if (!existsSync(base)) return 0
  const from = claudeProjectDirName(oldDir)
  const to = claudeProjectDirName(newDir)
  let n = 0
  for (const name of readdirSync(base)) {
    if (name !== from && !name.startsWith(from + '-')) continue
    const target = join(base, to + name.slice(from.length))
    if (existsSync(target)) continue
    cpSync(join(base, name), target, { recursive: true, verbatimSymlinks: true })
    n++
  }
  return n
}

/** Welchen Datenordner die App nehmen soll; zieht beim ersten Mal um. Wirft nie. */
export function migrateUserData(o: MigrationOptions): MigrationResult {
  const oldDir = join(o.appData, o.from)
  const newDir = join(o.appData, o.to)
  const now = (o.now ?? (() => new Date()))()
  if (existsSync(join(newDir, MIGRATION_MARKER))) return { userData: newDir, status: 'current' }
  if (!existsSync(oldDir)) return { userData: newDir, status: 'current' }
  if ((o.oldInstanceRunning ?? singletonLockAlive)(oldDir)) return { userData: oldDir, status: 'deferred' }
  const attemptsFile = join(oldDir, ATTEMPTS_FILE)
  const attempts = readAttempts(attemptsFile)
  if (attempts.count >= MAX_ATTEMPTS) return { userData: oldDir, status: 'failed', error: attempts.error, gaveUp: true }
  // Vor dem Versuch zählen: auch ein Absturz oder ein erzwungenes Beenden mitten im Kopieren ist ein Fehlversuch
  const writeAttempts = (error?: string) => {
    try {
      writeFileSync(attemptsFile, JSON.stringify({ count: attempts.count + 1, error: error ?? attempts.error ?? 'Umzug abgebrochen (App beendet?)', at: now.toISOString() }))
    } catch {
      /* dann eben ohne Zähler */
    }
  }
  writeAttempts()
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const tmp = join(o.appData, `${o.to}.umzug-${stamp}`)
  try {
    // Zwischenordner früherer Versuche (Absturz, Beenden erzwungen) gehören uns und sind nie die echten Daten
    for (const name of safeReaddir(o.appData)) if (name.startsWith(`${o.to}.umzug-`)) rmSync(join(o.appData, name), { recursive: true, force: true })
    // Ein neuer Ordner ohne Marke stammt von einem abgebrochenen Versuch oder sonst woher: beiseitelegen, nicht löschen
    if (existsSync(newDir)) renameSync(newDir, join(o.appData, `${o.to}.unvollständig-${stamp}`))
    const st: CopyState = { files: new Map(), dbs: [], count: 0, failAfter: o.failAfterFiles }
    copyTree(oldDir, tmp, oldDir, st, true)
    verify(oldDir, tmp, st)
    const mainDb = join(tmp, o.mainDb ?? join('data', 'leitstand.db'))
    if (existsSync(mainDb)) rewritePaths(mainDb, oldDir + sep, newDir + sep)
    renameSync(tmp, newDir)
    writeFileSync(
      join(newDir, MIGRATION_MARKER),
      JSON.stringify({ from: oldDir, at: now.toISOString(), files: st.files.size, databases: st.dbs }, null, 2)
    )
    // Erst nach der Marke: Git und Claude Code auf den neuen Ort zeigen lassen (scheitert die Marke, bleibt alles beim alten)
    if (o.git !== null) {
      try {
        repairWorktrees(newDir, o.git ?? 'git')
      } catch {
        /* Worktree-Verwaltung zeigt dann noch auf die Sicherung; git worktree repair im Projekt behebt es */
      }
    }
    if (o.home !== null) {
      try {
        copyClaudeSessions(o.home ?? homedir(), oldDir, newDir)
      } catch {
        /* Sitzungen fehlen dann: Alraune startet den Thread mit Verlaufszusammenfassung neu */
      }
    }
    try {
      writeFileSync(
        join(oldDir, OLD_FOLDER_NOTE),
        `Sicherung, seit Umzug nach „${o.to}“ am ${now.toLocaleString('de-DE')}.\n\n` +
          `Die App nutzt jetzt ${newDir}.\nDieser Ordner wird nicht mehr verwendet und kann gelöscht werden, wenn alles läuft.\n` +
          `Worktrees in data/worktrees gehören nach dem Umzug zum neuen Ordner; die Kopien hier sind nur noch Sicherung.\n`
      )
    } catch {
      /* Hinweis ist Komfort */
    }
    rmSync(attemptsFile, { force: true })
    return { userData: newDir, status: 'migrated' }
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true })
    const error = err instanceof Error ? err.message : String(err)
    writeAttempts(error)
    return { userData: oldDir, status: 'failed', error, attemptsLeft: Math.max(0, MAX_ATTEMPTS - attempts.count - 1) }
  }
}

function readAttempts(file: string): { count: number; error?: string } {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { count?: unknown; error?: unknown }
    return { count: typeof j.count === 'number' ? j.count : 0, error: typeof j.error === 'string' ? j.error : undefined }
  } catch {
    return { count: 0 }
  }
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
