// Reads the latest Codex fill level from ~/.codex/sessions (read-only, only the end of the newest logs).
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { lastCodexSnapshot, type QuotaSnapshot } from './parse'

const TAIL_BYTES = 512 * 1024
/** The logs are named after their start; one that began much earlier may still be running and hold the newest reading. */
const LOGS = 500
/** So many of them are read, the ones written to last. */
const READ = 40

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
export function newestCodexLogs(codexHome: string, max: number): string[] {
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

/** Readings by file, so that logs without one are not read again on every call. */
let seen = new Map<string, { written: number; snap: QuotaSnapshot | null }>()

function readingOf(file: string, written: number): QuotaSnapshot | null {
  const known = seen.get(file)
  if (known && known.written === written) return known.snap
  const snap = lastCodexSnapshot(tail(file))
  if (seen.size > 2 * READ) seen = new Map()
  seen.set(file, { written, snap })
  return snap
}

function writtenAt(file: string): number {
  try {
    return statSync(file).mtimeMs
  } catch {
    return 0
  }
}

export function codexHomeDir(): string {
  return process.env.CODEX_HOME || join(homedir(), '.codex')
}

/**
 * Newest fill level from the last logs; null if nothing reliable is there.
 * accept: with several accounts all sessions are in one folder; decides whether a log and its reading belong to the wanted account.
 */
export function readCodexQuota(codexHome = codexHomeDir(), accept?: (sessionId: string, snap: QuotaSnapshot) => boolean): QuotaSnapshot | null {
  if (!existsSync(codexHome)) return null
  const logs = newestCodexLogs(codexHome, LOGS)
    .map((file) => ({ file, written: writtenAt(file) }))
    .sort((a, b) => b.written - a.written)
    .slice(0, READ)
  let newest: QuotaSnapshot | null = null
  for (const { file: f, written } of logs) {
    // Nothing written before the best reading can hold a newer one
    if (newest && written <= Date.parse(newest.observedAt)) break
    try {
      const s = readingOf(f, written)
      if (s && (!accept || accept(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/.exec(f)?.[1] ?? '', s)) && (!newest || Date.parse(s.observedAt) > Date.parse(newest.observedAt))) newest = s
    } catch {
      /* file gone or locked */
    }
  }
  return newest
}
