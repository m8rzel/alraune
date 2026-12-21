// Aufräumen nach einem Inkognito-Chat: löscht die Sitzungsdateien, die die Harness-CLI selbst angelegt hat.
//
// Grundsatz: nur, was eindeutig zu diesem Chat gehört.
// - Dateien und Ordner, deren Name genau eine gemerkte Sitzungs-ID ist (bzw. sie als festes Namensteil trägt).
// - Ordner, die eine Harness nach dem Arbeitsordner benennt: Jeder Inkognito-Chat läuft in einem eigenen, frisch
//   angelegten Ordner <tmp>/leitstand-incognito/ink_<id>. Ein so benannter Ablage-Ordner gehört also nur diesem Chat.
// Nichts wird geraten: keine Platzhalter über fremde Ordner, keine Teiltreffer, keine gemeinsamen Datenbanken.
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, rmdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { HarnessId } from '@shared/types'

export const INCOGNITO_DIR_NAME = 'leitstand-incognito'
const CHAT_DIR_RE = /^ink_[A-Za-z0-9]{6,40}$/
/** Sitzungs-IDs der CLIs sind UUIDs oder ähnliche Kennungen – nie Pfadteile wie „..“ oder „/“. */
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$/

export interface IncognitoLeftover {
  chatId: string
  harness: HarnessId
  /** Arbeitsordner des Chats (kanonischer Pfad, wie die CLI ihn sieht) */
  cwd: string
  sessionIds: string[]
}

export interface CleanupEnv {
  home?: string
  env?: Record<string, string | undefined>
}

/** Wurzel der Arbeitsordner von Inkognito-Chats. */
export function incognitoRoot(base = tmpdir()): string {
  return join(base, INCOGNITO_DIR_NAME)
}

/** Ist das ein Arbeitsordner eines Inkognito-Chats (…/leitstand-incognito/ink_<id>)? Nur solche werden je gelöscht. */
export function isIncognitoCwd(cwd: string): boolean {
  return !!cwd && cwd.startsWith('/') && CHAT_DIR_RE.test(basename(cwd)) && basename(dirname(cwd)) === INCOGNITO_DIR_NAME
}

export const isSafeSessionId = (id: string): boolean => SESSION_ID_RE.test(id)

/** Ordnername, unter dem Claude Code die Sitzungen eines Arbeitsordners ablegt (~/.claude/projects/<name>). */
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

/** Alle Pfade, die zu diesem Chat gehören (noch nicht gelöscht). Reihenfolge: erst Dateien, dann Ordner. */
export function incognitoLeftoverPaths(t: IncognitoLeftover, opts: CleanupEnv = {}): string[] {
  const home = opts.home ?? homedir()
  const env = opts.env ?? process.env
  const ids = t.sessionIds.filter(isSafeSessionId)
  const cwdOk = isIncognitoCwd(t.cwd)
  const out: string[] = []
  const add = (p: string) => existsSync(p) && !out.includes(p) && out.push(p)

  if (t.harness === 'claude-code') {
    const base = env.CLAUDE_CONFIG_DIR || join(home, '.claude')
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
    // Ablage-Ordner genau dieses Arbeitsordners (der Ordner ist einmalig, alles darin stammt aus dem Chat)
    if (cwdOk) add(join(projects, claudeProjectDirName(t.cwd)))
  }

  if (t.harness === 'codex') {
    const base = env.CODEX_HOME || join(home, '.codex')
    const walk = (dir: string, depth: number) => {
      for (const n of list(dir)) {
        const p = join(dir, n)
        if (isDir(p)) {
          if (depth < 4) walk(p, depth + 1)
        } else if (n.startsWith('rollout-') && ids.some((id) => n.endsWith(`-${id}.jsonl`))) add(p)
      }
    }
    walk(join(base, 'sessions'), 0)
    walk(join(base, 'archived_sessions'), 0)
  }

  if (t.harness === 'gemini') {
    const base = join(home, '.gemini')
    for (const area of ['tmp', 'history']) {
      for (const dir of list(join(base, area))) {
        const p = join(base, area, dir)
        // Gemini benennt die Ablage nach dem Projekt und hält den Pfad in .project_root fest
        let root = ''
        try {
          root = readFileSync(join(p, '.project_root'), 'utf8').trim()
        } catch {
          /* ältere Fassung oder kein Projekt-Ordner */
        }
        if (cwdOk && root === t.cwd) {
          add(p)
          continue
        }
        // Gespeicherte Chats auch einzeln: Name trägt den Anfang der ID, der Inhalt die ganze ID
        if (area !== 'tmp') continue
        for (const f of list(join(p, 'chats'))) {
          if (!f.endsWith('.json')) continue
          const hit = ids.find((id) => f.includes(id.slice(0, 8)))
          if (!hit) continue
          try {
            const j = JSON.parse(readFileSync(join(p, 'chats', f), 'utf8')) as { sessionId?: unknown }
            if (j.sessionId === hit) add(join(p, 'chats', f))
          } catch {
            /* unlesbar: nicht anfassen */
          }
        }
      }
    }
  }

  if (t.harness === 'grok') {
    const base = env.GROK_HOME || join(home, '.grok')
    const sessions = join(base, 'sessions')
    for (const dir of list(sessions)) for (const id of ids) add(join(sessions, dir, id))
    // Grok legt je Arbeitsordner einen Ordner (URL-kodierter Pfad) mit Sitzungen und Eingabeverlauf an
    if (cwdOk) add(join(sessions, encodeURIComponent(t.cwd)))
  }

  if (cwdOk) add(t.cwd)
  return out
}

/** Löscht alles aus incognitoLeftoverPaths. failed: Pfade, die nicht weg sind (bleiben für den nächsten Versuch). */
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
  // Leer gewordene Ablage-Ordner von Claude Code (nur, wenn wirklich leer; nie rekursiv)
  if (t.harness === 'claude-code') {
    for (const p of removed) {
      if (!p.endsWith('.jsonl')) continue
      try {
        rmdirSync(dirname(p))
      } catch {
        /* nicht leer: gehört auch anderen Sitzungen */
      }
    }
  }
  return { removed, failed: failed.filter((p) => existsSync(p)) }
}
