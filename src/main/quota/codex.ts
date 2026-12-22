// Reads the latest Codex fill level from ~/.codex/sessions (read-only, only the end of the newest logs).
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { lastCodexSnapshot, type QuotaSnapshot } from './parse'

const TAIL_BYTES = 512 * 1024

function tail(file: string, bytes = TAIL_BYTES): string {
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const len = Math.min(size, bytes)
    const buf = Buffer.alloc(len)
    readSync(fd, buf, 0, len, size - len)
    return buf.toString('utf8')
  } finally {
    closeSync(fd)
  }
}

const desc = (dir: string) => {
  try {
    return readdirSync(dir).sort().reverse()
  } catch {
    return []
  }
}

/** Newest rollout files (sessions/YYYY/MM/DD/rollout-*.jsonl), at most max of them. */
export function newestCodexLogs(codexHome: string, max = 6): string[] {
  const root = join(codexHome, 'sessions')
  const out: string[] = []
  for (const y of desc(root)) {
    for (const m of desc(join(root, y))) {
      for (const d of desc(join(root, y, m))) {
        for (const f of desc(join(root, y, m, d))) {
          if (f.startsWith('rollout-') && f.endsWith('.jsonl')) out.push(join(root, y, m, d, f))
          if (out.length >= max) return out
        }
      }
    }
  }
  return out
}

export function codexHomeDir(): string {
  return process.env.CODEX_HOME || join(homedir(), '.codex')
}

/**
 * Last fill level from the newest logs; null if nothing reliable is there.
 * accept: with several accounts all sessions are in one folder; decides whether a log and its reading belong to the wanted account.
 */
export function readCodexQuota(codexHome = codexHomeDir(), accept?: (sessionId: string, snap: QuotaSnapshot) => boolean): QuotaSnapshot | null {
  if (!existsSync(codexHome)) return null
  for (const f of newestCodexLogs(codexHome, accept ? 40 : 6)) {
    try {
      const s = lastCodexSnapshot(tail(f))
      if (s && (!accept || accept(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/.exec(f)?.[1] ?? '', s))) return s
    } catch {
      /* file gone or locked */
    }
  }
  return null
}
