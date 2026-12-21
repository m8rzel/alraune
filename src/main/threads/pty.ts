// Terminal je Thread: Login-Shell ($SHELL -l) im Arbeitsordner des Threads (node-pty).
// Docker-Ort: `docker exec -it <container>` (bash oder sh), SSH-Ort: `ssh -t <host>` mit cd in den Arbeitsordner am Ziel.
// Ausgabe geht an alle Fenster über PTY_DATA_CHANNEL; ein Backlog (~200 KB) liefert pty.open beim erneuten Öffnen.
import { BrowserWindow } from 'electron'
import { homedir } from 'node:os'
import type { IPty } from 'node-pty'
import { PTY_DATA_CHANNEL, type PtyDataEvent } from '@shared/ipc'
import { newId } from '../db/db'
import { getRepo } from '../context'
import { workLocationFor } from '../harness/types'
import { childPathEnv } from '../harness/util'
import { terminalCommand } from '../locations/remote'
import { spawnWithoutLeak } from './pty-leak'
import { t as tr } from '@shared/i18n'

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

/** Shell des Terminals: macOS/Linux die Login-Shell des Nutzers, Windows PowerShell (sonst cmd.exe). */
export function localShell(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { cmd: string; args: string[] } {
  if (platform === 'win32') return { cmd: 'powershell.exe', args: ['-NoLogo'] }
  return { cmd: env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash'), args: ['-l'] }
}

export async function openPty(threadId: string): Promise<{ ptyId: string; backlog: string }> {
  const existing = byThread.get(threadId)
  if (existing) {
    const s = sessions.get(existing)
    if (s && !s.exited) return { ptyId: s.id, backlog: s.backlog }
  }
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) throw new Error(tr('Thread not found'))
  const project = repo.getProject(t.projectId)
  const cwd = t.worktreePath ?? project?.path ?? homedir()
  const { spawn } = await import('node-pty')
  const env = { ...process.env, PATH: childPathEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor', LEITSTAND_THREAD_ID: threadId } as Record<string, string>
  const remote = terminalCommand(workLocationFor(project?.location ?? 'local', cwd))
  // node-pty 1.1.0 lässt unter macOS je Start ein /dev/ptmx offen – spawnWithoutLeak schließt es (siehe pty-leak.ts)
  const proc = spawnWithoutLeak(() =>
    remote
      ? spawn(remote.cmd, remote.args, { name: 'xterm-256color', cols: 100, rows: 30, cwd: homedir(), env })
      : spawn(localShell().cmd, localShell().args, { name: 'xterm-256color', cols: 100, rows: 30, cwd, env })
  )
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

/** Terminal eines Threads schließen (z. B. bevor sein Worktree entfernt wird). */
export function closeThreadPty(threadId: string): void {
  const id = byThread.get(threadId)
  if (id) closePty(id)
}

export function closeAllPtys(): void {
  for (const id of [...sessions.keys()]) closePty(id)
}
