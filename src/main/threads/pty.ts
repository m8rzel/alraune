// Terminal je Thread: Login-Shell ($SHELL -l) im Arbeitsordner des Threads (node-pty).
// Ausgabe geht an alle Fenster über PTY_DATA_CHANNEL; ein Backlog (~200 KB) liefert pty.open beim erneuten Öffnen.
import { BrowserWindow } from 'electron'
import type { IPty } from 'node-pty'
import { PTY_DATA_CHANNEL, type PtyDataEvent } from '@shared/ipc'
import { newId } from '../db/db'
import { getRepo } from '../context'
import { childPathEnv } from '../harness/util'

const BACKLOG_MAX = 200 * 1024

interface PtySession {
  id: string
  threadId: string
  proc: IPty
  backlog: string
  exited: boolean
}

const sessions = new Map<string, PtySession>()
const byThread = new Map<string, string>()

function broadcast(e: PtyDataEvent): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(PTY_DATA_CHANNEL, e)
  }
}

export async function openPty(threadId: string): Promise<{ ptyId: string; backlog: string }> {
  const existing = byThread.get(threadId)
  if (existing) {
    const s = sessions.get(existing)
    if (s && !s.exited) return { ptyId: s.id, backlog: s.backlog }
  }
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) throw new Error('Thread nicht gefunden')
  const cwd = t.worktreePath ?? repo.getProject(t.projectId)?.path ?? process.env.HOME ?? '/'
  const { spawn } = await import('node-pty')
  const shell = process.env.SHELL || '/bin/zsh'
  const env = { ...process.env, PATH: childPathEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor', LEITSTAND_THREAD_ID: threadId } as Record<string, string>
  const proc = spawn(shell, ['-l'], { name: 'xterm-256color', cols: 100, rows: 30, cwd, env })
  const s: PtySession = { id: newId('pty'), threadId, proc, backlog: '', exited: false }
  sessions.set(s.id, s)
  byThread.set(threadId, s.id)
  proc.onData((data) => {
    s.backlog += data
    if (s.backlog.length > BACKLOG_MAX) s.backlog = s.backlog.slice(s.backlog.length - BACKLOG_MAX)
    broadcast({ ptyId: s.id, data })
  })
  proc.onExit(() => {
    s.exited = true
    broadcast({ ptyId: s.id, data: '', exited: true })
    sessions.delete(s.id)
    if (byThread.get(threadId) === s.id) byThread.delete(threadId)
  })
  return { ptyId: s.id, backlog: '' }
}

export function writePty(ptyId: string, data: string): void {
  sessions.get(ptyId)?.proc.write(data)
}

export function resizePty(ptyId: string, cols: number, rows: number): void {
  const s = sessions.get(ptyId)
  if (!s || s.exited) return
  try {
    s.proc.resize(Math.max(2, Math.floor(cols)), Math.max(1, Math.floor(rows)))
  } catch {
    /* Prozess gerade beendet */
  }
}

export function closePty(ptyId: string): void {
  const s = sessions.get(ptyId)
  if (!s) return
  try {
    s.proc.kill()
  } catch {
    /* schon weg */
  }
}

export function closeAllPtys(): void {
  for (const id of [...sessions.keys()]) closePty(id)
}
