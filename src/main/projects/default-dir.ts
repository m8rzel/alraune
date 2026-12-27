// Default folder for projects (Settings → General), per device: new projects start there, clones and projects
// taken over from another device land there. Not set = automatic, as before.
import { existsSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { ProjectsDirSetting } from '@shared/api/project-tools'
import { t } from '@shared/i18n'
import type { Repo } from '../db/repo'
import { isInside, normalizeDir } from '../handoff/paths'

/** Device setting; plain settings keys never move along in a device handoff. */
const KEY = 'projects.defaultDir'

const isDir = (p: string): boolean => existsSync(p) && statSync(p).isDirectory()

export function projectsDirSetting(repo: Repo): ProjectsDirSetting {
  const path = repo.getSetting<string | null>(KEY, null)
  return { path, missing: !!path && !isDir(path) }
}

/** The chosen folder; null if none is chosen or it is currently missing (e.g. external drive not connected). */
export function chosenProjectsDir(repo: Repo): string | null {
  const s = projectsDirSetting(repo)
  return s.missing ? null : s.path
}

export function setProjectsDir(repo: Repo, dataDir: string, path: string | null): ProjectsDirSetting {
  if (path !== null) {
    if (typeof path !== 'string' || !isAbsolute(path) || !isDir(path)) throw new Error(t('The selected folder does not exist.'))
    if (isInside(path, dataDir)) throw new Error(t('This folder belongs to the app’s own data. Choose another one.'))
  }
  repo.setSetting(KEY, path === null ? null : normalizeDir(path))
  return projectsDirSetting(repo)
}
