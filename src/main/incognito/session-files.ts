// Cleanup after an incognito chat: deletes the session files the harness CLI created itself.
//
// Principle: only what unambiguously belongs to this chat.
// - Files and folders whose name is exactly a remembered session ID (or carries it as a fixed name part).
// - Folders a harness names after the work folder: each incognito chat runs in its own, freshly
//   created folder <tmp>/leitstand-incognito/ink_<id>. A storage folder named that way thus belongs only to this chat.
// Nothing is guessed: no wildcards over foreign folders, no partial matches, no shared databases.
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, rmdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { HarnessId } from '@shared/types'

export const INCOGNITO_DIR_NAME = 'leitstand-incognito'
const CHAT_DIR_RE = /^ink_[A-Za-z0-9]{6,40}$/
/** Session IDs of the CLIs are UUIDs or similar identifiers – never path parts like ".." or "/". */
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$/

export interface IncognitoLeftover {
  chatId: string
  harness: HarnessId
  /** Work folder of the chat (canonical path, as the CLI sees it) */
  cwd: string
  sessionIds: string[]
}

export interface CleanupEnv {
  home?: string
  env?: Record<string, string | undefined>
  /** Folders of additional accounts */
  accountDirs?: string[]
}

/** Root of the work folders of incognito chats. */
export function incognitoRoot(base = tmpdir()): string {
  return join(base, INCOGNITO_DIR_NAME)
}

/** Is this a work folder of an incognito chat (…/leitstand-incognito/ink_<id>)? Only such are ever deleted. */
export function isIncognitoCwd(cwd: string): boolean {
  return !!cwd && cwd.startsWith('/') && CHAT_DIR_RE.test(basename(cwd)) && basename(dirname(cwd)) === INCOGNITO_DIR_NAME
}

export const isSafeSessionId = (id: string): boolean => SESSION_ID_RE.test(id)

/** Folder name under which Claude Code stores a work folder's sessions (~/.claude/projects/<name>). */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-')
}

const list = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
const isDir = (p: string): boolean => {
  try {
    return lstatSync(p).isDirectory()
  } catch {
    return false
  }
}

/** All paths that belong to this chat (not yet deleted). Order: files first, then folders. */
export function incognitoLeftoverPaths(t: IncognitoLeftover, opts: CleanupEnv = {}): string[] {
  const home = opts.home ?? homedir()
  const env = opts.env ?? process.env
  const ids = t.sessionIds.filter(isSafeSessionId)
  const cwdOk = isIncognitoCwd(t.cwd)
  const out: string[] = []
  const add = (p: string) => existsSync(p) && !out.includes(p) && out.push(p)

  if (t.harness === 'claude-code') {
    for (const base of [env.CLAUDE_CONFIG_DIR || join(home, '.claude'), ...(opts.accountDirs ?? [])]) {
      const projects = join(base, 'projects')
      for (const dir of list(projects)) {
        for (const id of ids) {
          add(join(projects, dir, `${id}.jsonl`))
          if (isDir(join(projects, dir, id))) add(join(projects, dir, id))
        }
      }
      for (const id of ids) {
        for (const sub of ['session-env', 'file-history', 'tasks']) add(join(base, sub, id))
        add(join(base, 'debug', `${id}.txt`))
        for (const f of list(join(base, 'todos'))) if (f.startsWith(`${id}-`) && f.endsWith('.json')) add(join(base, 'todos', f))
      }
      // Storage folder of exactly this work folder (the folder is unique, everything in it comes from the chat)
      if (cwdOk) add(join(projects, claudeProjectDirName(t.cwd)))
    }
  }

  if (t.harness === 'codex') {
    const walk = (dir: string, depth: number) => {
      for (const n of list(dir)) {
        const p = join(dir, n)
        if (isDir(p)) {
          if (depth < 4) walk(p, depth + 1)
        } else if (n.startsWith('rollout-') && ids.some((id) => n.endsWith(`-${id}.jsonl`))) add(p)
      }
    }
    for (const base of [env.CODEX_HOME || join(home, '.codex'), ...(opts.accountDirs ?? [])]) {
      walk(join(base, 'sessions'), 0)
      walk(join(base, 'archived_sessions'), 0)
    }
  }

  if (t.harness === 'gemini') {
    const base = join(home, '.gemini')
    for (const area of ['tmp', 'history']) {
      for (const dir of list(join(base, area))) {
        const p = join(base, area, dir)
        // Gemini names the storage after the project and records the path in .project_root
        let root = ''
        try {
          root = readFileSync(join(p, '.project_root'), 'utf8').trim()
        } catch {
          /* older version or no project folder */
        }
        if (cwdOk && root === t.cwd) {
          add(p)
          continue
        }
        // Saved chats individually too: the name carries the start of the ID, the content the whole ID
        if (area !== 'tmp') continue
        for (const f of list(join(p, 'chats'))) {
          if (!f.endsWith('.json')) continue
          const hit = ids.find((id) => f.includes(id.slice(0, 8)))
          if (!hit) continue
          try {
            const j = JSON.parse(readFileSync(join(p, 'chats', f), 'utf8')) as { sessionId?: unknown }
            if (j.sessionId === hit) add(join(p, 'chats', f))
          } catch {
            /* unreadable: don't touch */
          }
        }
      }
    }
  }

  if (t.harness === 'grok') {
    const base = env.GROK_HOME || join(home, '.grok')
    const sessions = join(base, 'sessions')
    for (const dir of list(sessions)) for (const id of ids) add(join(sessions, dir, id))
    // Grok creates a folder per work folder (URL-encoded path) with sessions and input history
    if (cwdOk) add(join(sessions, encodeURIComponent(t.cwd)))
  }

  if (cwdOk) add(t.cwd)
  return out
}

/** Deletes everything from incognitoLeftoverPaths. failed: paths that aren't gone (kept for the next attempt). */
export function removeIncognitoLeftovers(t: IncognitoLeftover, opts: CleanupEnv = {}): { removed: string[]; failed: string[] } {
  const removed: string[] = []
  const failed: string[] = []
  for (const p of incognitoLeftoverPaths(t, opts)) {
    try {
      rmSync(p, { recursive: true, force: true })
      removed.push(p)
    } catch {
      failed.push(p)
    }
  }
  // Claude Code storage folders that became empty (only if really empty; never recursive)
  if (t.harness === 'claude-code') {
    for (const p of removed) {
      if (!p.endsWith('.jsonl')) continue
      try {
        rmdirSync(dirname(p))
      } catch {
        /* not empty: also belongs to other sessions */
      }
    }
  }
  return { removed, failed: failed.filter((p) => existsSync(p)) }
}
