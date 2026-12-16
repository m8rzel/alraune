// Gemeinsamer Zustand des Hauptprozesses (ohne Electron-Abhängigkeit, damit Tests ihn nutzen können).
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from './db/db'
import { Repo } from './db/repo'

export interface AppContext {
  dataDir: string
  repo: Repo
  /** Name dieses Geräts (für Sperren beim Gerätewechsel). */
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
  if (!ctx) throw new Error('Kontext nicht initialisiert')
  return ctx
}
export const getRepo = () => getCtx().repo
