// Create projects from the phone app and the user's other computers: browse folders of this computer, make a new folder, turn a folder into a project.
// Only names of folders leave the computer, and only below the home folder, external drives and the places where projects
// already lie. Everything is resolved via realpath, so links cannot lead out of there.
import { lstat, mkdir, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import type { FolderListing } from '@shared/api/project-tools'
import { INBOX_PROJECT_ID, type Project } from '@shared/types'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'
import type { Repo } from '../db/repo'

export interface FolderDeps {
  repo: Repo
  /** Data folder of the app: never offered (worktrees, chat folders). */
  dataDir: string
  home?: string
  /** Where macOS mounts drives; null = none. */
  volumes?: string | null
  /** Where to start without a path. */
  start?: () => string | Promise<string>
  /** Default folder for projects chosen on this computer: may be browsed even outside the home folder. */
  projectsDir?: () => string | null
  timeoutMs?: number
}

export interface NewProjectFolder {
  path: string
  name: string
  id?: string
  color?: string
  signal?: AbortSignal
}

const MAX_FOLDERS = 500
/** Shorter than the app's own limit (15 s), so the reason arrives. */
const TIMEOUT_MS = 10_000

const inside = (p: string, root: string): boolean => {
  const rel = relative(root, p)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))
}
const real = (p: string): Promise<string | null> => realpath(p).catch(() => null)
const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })

/** macOS asks on the Mac before an app may read e.g. Documents; until someone answers there, the call hangs. */
function limited<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(t('The computer does not answer for this folder. It may be asking for permission on its screen – allow it there, then try again.'))), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

export function createFolderTools(deps: FolderDeps) {
  const { repo, dataDir } = deps
  const volumes = deps.volumes === undefined ? (process.platform === 'darwin' ? '/Volumes' : null) : deps.volumes
  const ms = deps.timeoutMs ?? TIMEOUT_MS

  const localProjects = (): Project[] => repo.listProjects(true).filter((p) => p.location === 'local' && p.id !== INBOX_PROJECT_ID && isAbsolute(p.path))

  interface Scope {
    home: string
    data: string | null
    /** Everything at or below these may be browsed. */
    roots: string[]
    drives: string[]
    /** Folders that directly contain projects. */
    parents: string[]
    /** Real path → project (an active one wins). */
    projects: Map<string, Project>
  }

  async function scope(): Promise<Scope> {
    const home = (await real(deps.home ?? homedir())) ?? homedir()
    const data = await real(dataDir)
    const names = volumes ? await readdir(volumes, { withFileTypes: true }).catch(() => []) : []
    // The start disk is only a link there, so it is left out
    const drives = names.filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => join(volumes!, d.name))
    const projects = new Map<string, Project>()
    const parents = new Set<string>()
    for (const p of localProjects()) {
      const path = await real(p.path)
      if (!path || (data && inside(path, data))) continue
      if (!projects.has(path) || !p.archived) projects.set(path, p)
      const parent = dirname(path)
      // Never the whole disk or a folder that contains the home folder
      if (!p.archived && dirname(parent) !== parent && !(parent !== home && inside(home, parent))) parents.add(parent)
    }
    const chosen = deps.projectsDir?.()
    const chosenReal = chosen ? await real(chosen) : null
    if (chosenReal) parents.add(chosenReal)
    return { home, data, drives, parents: [...parents], projects, roots: [home, ...drives, ...parents] }
  }

  const hidden = (s: Scope, path: string): boolean =>
    (s.data !== null && inside(path, s.data)) ||
    (process.platform === 'darwin' && inside(path, join(s.home, 'Library'))) ||
    // Hidden folders on the way down count as well (~/.ssh/x)
    s.roots.filter((r) => inside(path, r)).every((r) => relative(r, path).split(sep).some((part) => part.startsWith('.')))

  const allowed = (s: Scope, path: string): boolean => s.roots.some((r) => inside(path, r)) && !hidden(s, path)

  /** Real path of an existing folder that may be shown; otherwise an error. */
  async function check(s: Scope, path: string): Promise<string> {
    const p = isAbsolute(path) ? await real(path) : null
    if (!p || !(await stat(p).catch(() => null))?.isDirectory()) throw new Error(t('The selected folder does not exist.'))
    if (!allowed(s, p)) throw new Error(t('This folder can only be chosen on the computer itself.'))
    return p
  }

  /** The home folder or a whole drive is too much for a project. */
  const tooWide = (s: Scope, path: string): boolean => path === s.home || s.drives.includes(path) || inside(s.home, path)

  async function list(path: string | null): Promise<FolderListing> {
    const s = await scope()
    let dir: string
    if (path === null) {
      const start = deps.start ? await real(await deps.start()) : null
      dir = start && allowed(s, start) ? start : s.home
    } else dir = await check(s, path)

    const entries = await readdir(dir, { withFileTypes: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'EPERM' || err.code === 'EACCES') throw new Error(t('{product} may not read this folder. Allow it on the computer in the privacy settings.', { product: PRODUCT_NAME }))
      throw err
    })
    const folders: FolderListing['folders'] = []
    for (const e of entries) {
      if (e.name.startsWith('.') || /\.(app|bundle|photoslibrary|musiclibrary|tvlibrary)$/i.test(e.name)) continue
      const shown = join(dir, e.name)
      let target: string | null = shown
      if (e.isSymbolicLink()) {
        target = await real(shown)
        if (!target || !(await stat(target).catch(() => null))?.isDirectory()) continue
      } else if (!e.isDirectory()) continue
      if (!allowed(s, target)) continue
      const p = s.projects.get(target)
      folders.push({ name: e.name, path: target, project: p && !p.archived ? p.name : null })
    }
    folders.sort(byName)

    const parent = dirname(dir)
    const own = s.projects.get(dir)
    const place = (p: string, name = basename(p)) => ({ name, path: p })
    const places = [place(s.home), ...s.parents.filter((p) => p !== s.home && allowed(s, p)).map((p) => place(p)).sort(byName), ...s.drives.filter((d) => !s.parents.includes(d)).map((p) => place(p)).sort(byName)]
    return {
      path: dir,
      name: basename(dir),
      parent: parent !== dir && allowed(s, parent) ? parent : null,
      project: own && !own.archived ? own.name : null,
      selectable: !tooWide(s, dir),
      folders: folders.slice(0, MAX_FOLDERS),
      more: Math.max(0, folders.length - MAX_FOLDERS),
      places
    }
  }

  async function make(parent: string, rawName: string): Promise<string> {
    const name = rawName.trim()
    // No paths, nothing hidden, nothing Windows or Finder cannot handle
    if (!name || name.length > 100 || name.startsWith('.') || name.endsWith('.') || /[/\\:*?"<>|\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name))
      throw new Error(t('This folder name does not work. Leave out characters such as / \\ : * ? and a dot at the start or end.'))
    const s = await scope()
    const dir = join(await check(s, parent), name)
    if (!allowed(s, dir)) throw new Error(t('This folder can only be chosen on the computer itself.'))
    if (await lstat(dir).catch(() => null)) throw new Error(t('“{name}” already exists here.', { name }))
    try {
      await mkdir(dir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(t('“{name}” already exists here.', { name }))
      throw new Error(t('The folder could not be created: {error}', { error: (err as Error).message }))
    }
    return (await real(dir)) ?? dir
  }

  async function add(input: NewProjectFolder): Promise<Project> {
    // Only the looking can hang; whoever was told that it failed must not find a project later on
    const { s, path } = await limited(
      scope().then(async (s) => ({ s, path: await check(s, input.path) })),
      ms
    )
    input.signal?.throwIfAborted()
    if (tooWide(s, path)) throw new Error(t('Choose a folder inside it, not the whole “{name}”.', { name: basename(path) }))
    const own = s.projects.get(path) ?? localProjects().find((p) => p.path === path)
    if (own) throw new Error(own.archived ? t('This folder already belongs to the archived project “{name}”. Restore it on the computer.', { name: own.name }) : t('This folder is already the project “{name}”.', { name: own.name }))
    const p = repo.createProject({ id: input.id, name: input.name.trim() || basename(path), path, color: input.color })
    repo.addEvent('project.created', { name: p.name, path: p.path }, p.id)
    return p
  }

  return {
    list: (path: string | null) => limited(list(path), ms),
    make: (parent: string, name: string) => limited(make(parent, name), ms),
    add,
    /** Real path of a folder something may be put into, e.g. a clone */
    check: (path: string) => limited(scope().then((s) => check(s, path)), ms)
  }
}
