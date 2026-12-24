// Own image as the project icon. It lies in the project folder (.leitstand/icon.png), so it moves along with the project
// and is not an artifact. The UI scales every format down to a small PNG before saving (renderer lib/projectIcons.ts).
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getRepo } from '../context'
import { excludeLeitstandDir } from '../threads/worktree'
import { PROJECT_ICON_MAX_BYTES } from '@shared/api/project-tools'
import { t } from '@shared/i18n'

const PREFIX = 'data:image/png;base64,'
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const isPng = (b: Buffer): boolean => b.length > PNG.length && b.subarray(0, PNG.length).equals(PNG)

const storageDir = (projectPath: string): string => join(projectPath, '.leitstand')
const iconFile = (projectPath: string): string => join(storageDir(projectPath), 'icon.png')

// The list is read on every project change: only read a file again when it changed
const cache = new Map<string, { key: string; url: string | null }>()

/** Icon as a data URL; null without an icon. A cloned repo may bring .leitstand along: never follow links, only small real PNGs. */
export function readProjectIcon(projectPath: string): string | null {
  const file = iconFile(projectPath)
  try {
    if (!lstatSync(storageDir(projectPath)).isDirectory()) return null
    const st = lstatSync(file)
    if (!st.isFile() || st.size > PROJECT_ICON_MAX_BYTES) return null
    const key = `${st.ino}:${st.size}:${st.mtimeMs}`
    const hit = cache.get(file)
    if (hit?.key === key) return hit.url
    const data = readFileSync(file)
    const url = isPng(data) ? PREFIX + data.toString('base64') : null
    cache.set(file, { key, url })
    return url
  } catch {
    return null
  }
}

/** Icons of all projects that have one (including archived ones): project id → data URL. */
export function projectIcons(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of getRepo().listProjects(true)) {
    const url = readProjectIcon(p.path)
    if (url) out[p.id] = url
  }
  return out
}

/** Save the image (PNG as a data URL) in the project folder, or remove it with null. */
export async function setProjectIcon(projectId: string, dataUrl: string | null): Promise<void> {
  const project = getRepo().getProject(projectId)
  if (!project) throw new Error(t('Project not found'))
  const file = iconFile(project.path)
  const dir = storageDir(project.path)
  if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw new Error(t('The .leitstand folder in the project is a link. The image was not changed.'))
  if (dataUrl === null) {
    rmSync(file, { force: true })
    return
  }
  const data = dataUrl.startsWith(PREFIX) ? Buffer.from(dataUrl.slice(PREFIX.length), 'base64') : Buffer.alloc(0)
  if (!isPng(data) || data.length > PROJECT_ICON_MAX_BYTES) throw new Error(t('This image can’t be used as an icon.'))
  if (!existsSync(project.path) || !statSync(project.path).isDirectory()) throw new Error(t('The project folder is not available on this device.'))
  mkdirSync(dir, { recursive: true })
  await excludeLeitstandDir(project.path)
  // Replace in one step; the rename also replaces a link instead of writing through it
  const tmp = join(dir, `.icon-${process.pid}-${Date.now()}.tmp`)
  try {
    writeFileSync(tmp, data, { flag: 'wx' })
    renameSync(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
  }
}
