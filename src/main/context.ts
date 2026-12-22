// Shared state of the main process (without an Electron dependency, so that tests can use it).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from './db/db'
import { Repo } from './db/repo'

export interface AppContext {
  dataDir: string
  repo: Repo
  /** Name of this device (for locks when switching devices). */
  deviceName: string
}

let ctx: AppContext | null = null

export function initContext(opts: { dataDir: string; deviceName: string }): AppContext {
  mkdirSync(opts.dataDir, { recursive: true })
  for (const d of ['artifacts', 'worktrees', 'handoff']) mkdirSync(join(opts.dataDir, d), { recursive: true })
  const repo = new Repo(openDatabase(join(opts.dataDir, 'leitstand.db')))
  ctx = { dataDir: opts.dataDir, repo, deviceName: opts.deviceName }
  return ctx
}

export function getCtx(): AppContext {
  if (!ctx) throw new Error('Context not initialized')
  return ctx
}
export const getRepo = () => getCtx().repo
