// Migration of the data folder from "leitstand" to "Alraune" (Application Support or %APPDATA% / ~/.config).
// Without Electron, so it is testable; index.ts calls this before everything else (before DB, server, bridge, sessions).
//
// Flow on the first start of the new version:
// 1. If the new folder contains the marker MIGRATION_MARKER, it is used. Likewise if the old folder does not exist (new installation).
// 2. Otherwise the old folder is COPIED (not moved) completely into an intermediate folder. SQLite databases
//    go in via VACUUM INTO (consistent including WAL, even if something were still open), Chromium caches do not.
// 3. Check: same files and sizes (except databases), integrity_check and same row counts per table.
// 4. Absolute paths to the old folder in the main database are rewritten to the new one (worktrees, attachments …),
//    then `git worktree repair` tells every copied worktree where it now lives.
// 5. Only then rename the intermediate folder to the new name, write the marker, then repair worktrees and
//    copy Claude Code sessions, a notice file into the old folder.
// On an error only the own intermediate folder is removed, the app keeps running with the old folder. After
// MAX_ATTEMPTS failed attempts no more automatic attempts (delete the counter ATTEMPTS_FILE in the old folder = try again).
//
// Keychain/safeStorage: the entry is called "<app name> Safe Storage". The app name stays INTERNAL_NAME (index.ts),
// only the path changes – encrypted values (connector secrets, cookies of the partitions) stay readable.
import { execFileSync } from 'node:child_process'
import { closeSync, constants, copyFileSync, cpSync, existsSync, lstatSync, openSync, readSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { homedir } from 'node:os'
import Database from 'better-sqlite3'
import { claudeProjectDirName } from './handoff/paths'

export const MIGRATION_MARKER = '.umzug-von-leitstand.json'
export const OLD_FOLDER_NOTE = 'ALRAUNE-UMZUG.txt'
/** Failed attempts (in the old folder): after MAX_ATTEMPTS no more automatic attempts, otherwise every start copies again */
export const ATTEMPTS_FILE = '.umzug-versuche.json'
export const MAX_ATTEMPTS = 3
/** Worktrees of the projects: copy files in them byte for byte, including checked-in databases (no VACUUM) */
const WORKTREES_REL = join('data', 'worktrees') + sep

/** Chromium caches: they are recreated, copying would only cost time and space. */
const SKIP_TOP = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GraphiteDawnCache', 'GPUPersistentCache', 'ShaderCache', 'Crashpad', 'run'])
/** Runtime files that belong to the old instance. */
const SKIP_NAMES = new Set(['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'DevToolsActivePort', '.DS_Store', 'RunningChromeVersion'])
/** SQLite companion files: VACUUM INTO writes the database completely, these are not part of it. */
const SQLITE_SIDE = /-(wal|shm|journal)$/

export interface MigrationResult {
  userData: string
  /**
   * migrated = just migrated; current = already migrated or new installation; failed = old folder stays in use;
   * deferred = an old instance is still running with the old folder – do not migrate this time, old folder stays in use
   */
  status: 'migrated' | 'current' | 'failed' | 'deferred'
  error?: string
  /** failed: was not even attempted this time (too many failed attempts) */
  gaveUp?: boolean
  /** failed: how many automatic attempts are still to come */
  attemptsLeft?: number
}

export interface MigrationOptions {
  /** Parent folder (app.getPath('appData')) */
  appData: string
  from: string
  to: string
  now?: () => Date
  /** Main database relative to the data folder, in which paths are rewritten */
  mainDb?: string
  /** Tests: trigger an error in the middle of copying */
  failAfterFiles?: number
  /** git for `worktree repair`; null = do not repair */
  git?: string | null
  /** Home folder for Claude Code sessions (~/.claude/projects); null = do not copy */
  home?: string | null
  /** Is an instance running with the old folder? Default: Chromium's SingletonLock ("host-pid") points to a live process */
  oldInstanceRunning?: (oldDir: string) => boolean
}

/** On macOS/Linux SingletonLock is a symlink to "<host>-<pid>". */
export function singletonLockAlive(dir: string): boolean {
  try {
    const target = readlinkSync(join(dir, 'SingletonLock'))
    const pid = Number(/-(\d+)$/.exec(target)?.[1])
    if (!pid || pid === process.pid) return false
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: the process exists, but belongs to someone else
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
        // APFS/btrfs: clone instead of copy (instant, no space); otherwise a normal copy
        copyFileSync(s, d, constants.COPYFILE_FICLONE)
        st.files.set(rel, info.size)
      }
      st.count++
    }
    // Sockets, FIFOs and the like belong to the running instance and are not copied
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
    if (!existsSync(p) || statSync(p).size !== size) throw new Error(`Copy incomplete: ${rel}`)
  }
  for (const rel of st.dbs) {
    const db = new Database(join(newDir, rel), { readonly: true, fileMustExist: true })
    try {
      const r = db.pragma('integrity_check', { simple: true })
      if (r !== 'ok') throw new Error(`Database ${rel} damaged: ${String(r)}`)
    } finally {
      db.close()
    }
    const a = tableCounts(join(oldDir, rel))
    const b = tableCounts(join(newDir, rel))
    for (const [t, n] of Object.entries(a)) if (b[t] !== n) throw new Error(`Datenbank ${rel}: Tabelle ${t} hat ${b[t]} statt ${n} Zeilen`)
  }
}

/** Rewrite absolute paths to the old folder in all text columns of ordinary tables. */
export function rewritePaths(dbFile: string, oldPrefix: string, newPrefix: string): number {
  const db = new Database(dbFile, { fileMustExist: true })
  let changed = 0
  try {
    const tables = db
      .prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .all() as { name: string; sql: string | null }[]
    // Do not touch virtual tables (FTS) and their shadow tables directly; triggers of the base tables keep them up to date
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

/** Tell every copied worktree where it now lives (updates the administrative file in the repo). */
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
          /* repo missing (e.g. deleted): the worktree stays as it is */
        }
      } else walk(p, depth + 1)
    }
  }
  walk(base, 0)
}

/**
 * Claude Code finds sessions via the working folder (~/.claude/projects/<encoded path>). So that threads in worktrees can
 * continue their session after the migration, these folders are COPIED under the new path (the old ones stay).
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

/** Which data folder the app should use; migrates the first time. Never throws. */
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
  // Count before the attempt: a crash or a forced quit in the middle of copying is also a failed attempt
  const writeAttempts = (error?: string) => {
    try {
      writeFileSync(attemptsFile, JSON.stringify({ count: attempts.count + 1, error: error ?? attempts.error ?? 'Umzug abgebrochen (App beendet?)', at: now.toISOString() }))
    } catch {
      /* then just without a counter */
    }
  }
  writeAttempts()
  const stamp = now.toISOString().replace(/[:.]/g, '-')
  const tmp = join(o.appData, `${o.to}.umzug-${stamp}`)
  try {
    // Intermediate folders of earlier attempts (crash, forced quit) belong to us and are never the real data
    for (const name of safeReaddir(o.appData)) if (name.startsWith(`${o.to}.umzug-`)) rmSync(join(o.appData, name), { recursive: true, force: true })
    // A new folder without a marker comes from an aborted attempt or from somewhere else: set it aside, do not delete it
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
    // Only after the marker: make Git and Claude Code point to the new location (if the marker fails, everything stays as it was)
    if (o.git !== null) {
      try {
        repairWorktrees(newDir, o.git ?? 'git')
      } catch {
        /* the worktree administration then still points to the backup; git worktree repair in the project fixes it */
      }
    }
    if (o.home !== null) {
      try {
        copyClaudeSessions(o.home ?? homedir(), oldDir, newDir)
      } catch {
        /* sessions are then missing: Alraune restarts the thread with a history summary */
      }
    }
    try {
      writeFileSync(
        join(oldDir, OLD_FOLDER_NOTE),
        `Backup since the move to “${o.to}” on ${now.toLocaleString('en-US')}.\n\n` +
          `The app now uses ${newDir}.\nThis folder is no longer used and can be deleted once everything works.\n` +
          `Worktrees in data/worktrees belong to the new folder after the move; the copies here are only a backup.\n`
      )
    } catch {
      /* the notice is a convenience */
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
