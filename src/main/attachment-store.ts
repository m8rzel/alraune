// Where attachments are kept in the data folder. Without Electron, so that the thread tools can use it too.
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { getCtx } from './context'

/** Storage: <dataDir>/attachments/<project>/<YYYY-MM>; without a project "_". The project takes them along on a device switch. */
export function attachmentsDir(projectId?: string | null): string {
  const now = new Date()
  const pid = projectId && /^[A-Za-z0-9_-]{1,80}$/.test(projectId) ? projectId : '_'
  const dir = join(getCtx().dataDir, 'attachments', pid, `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Storage path: own random folder against collisions, containing the original name (without path parts and control characters) – so the tile shows the real name. */
export function storedPath(name: string, projectId?: string | null): string {
  const clean = basename(name).replace(/[\u0000-\u001f/\\:]/g, '_').slice(-120) || 'anhang'
  const dir = join(attachmentsDir(projectId), randomBytes(6).toString('hex'))
  mkdirSync(dir, { recursive: true })
  return join(dir, clean)
}
