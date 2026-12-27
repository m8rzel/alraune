// Default folder for projects: setting, where clones and the phone start, where a taken-over project lands.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { defaultCloneDir } from '../src/main/github/service'
import { exportBundle, planImport } from '../src/main/handoff/bundle'
import { chosenProjectsDir, projectsDirSetting, setProjectsDir } from '../src/main/projects/default-dir'
import { createFolderTools } from '../src/main/projects/folders'
import { makeDevice, setupSource, tempRoot } from './handoff-fixture'

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'projects-dir-')))

describe('setting', () => {
  let dir: string
  beforeAll(() => initContext({ dataDir: tmp(), deviceName: 'Test' }))
  beforeEach(() => {
    dir = join(tmp(), 'Projects')
    mkdirSync(dir)
  })
  const set = (p: string | null) => setProjectsDir(getRepo(), getCtx().dataDir, p)

  it('is used for clones and can be reset', () => {
    expect(projectsDirSetting(getRepo())).toEqual({ path: null, missing: false })
    expect(set(dir)).toEqual({ path: dir, missing: false })
    expect(defaultCloneDir()).toBe(dir)
    expect(set(null)).toEqual({ path: null, missing: false })
    expect(defaultCloneDir()).not.toBe(dir)
  })

  it('pauses while the folder is missing', () => {
    set(dir)
    renameSync(dir, `${dir}-weg`)
    expect(projectsDirSetting(getRepo())).toEqual({ path: dir, missing: true })
    expect(chosenProjectsDir(getRepo())).toBeNull()
    renameSync(`${dir}-weg`, dir)
    expect(chosenProjectsDir(getRepo())).toBe(dir)
  })

  it('refuses missing folders and the app data', () => {
    expect(() => set(join(dir, 'fehlt'))).toThrow('existiert nicht')
    expect(() => set('relativ')).toThrow('existiert nicht')
    expect(() => set(getCtx().dataDir)).toThrow('eigenen Daten')
  })

  it('the phone may browse it even outside the home folder', async () => {
    const deps = { repo: getRepo(), dataDir: getCtx().dataDir, home: tmp(), volumes: null }
    await expect(createFolderTools(deps).list(dir)).rejects.toThrow('nur direkt am Rechner')
    const f = createFolderTools({ ...deps, start: () => dir, projectsDir: () => dir })
    expect(await f.list(null)).toMatchObject({ path: dir, parent: null })
  })
})

describe('taking over a project', () => {
  it('puts a new project into the default folder, a known one stays', async () => {
    const root = tempRoot()
    const A = makeDevice(root, 'A')
    const B = makeDevice(root, 'B')
    const src = setupSource(A) // ~/Projekte/demo
    const { data } = await exportBundle({ repo: A.repo, projectId: src.projectId, dataDir: A.dataDir, home: A.home, deviceName: 'A' })
    const path = (projectsDir: string | null) => planImport(data, { home: B.home, dataDir: B.dataDir, projectsDir }, B.repo).projectPath
    const projects = join(B.home, 'Projects')

    expect(path(null)).toBe(join(B.home, 'Projekte', 'demo'))
    expect(path(projects)).toBe(join(projects, 'demo'))
    // Subfolders below the default folder stay (home folder as default: ~/Projekte/demo)
    expect(path(B.home)).toBe(join(B.home, 'Projekte', 'demo'))
    // Never into a folder that is already in use
    mkdirSync(join(projects, 'demo', 'x'), { recursive: true })
    expect(path(projects)).toBe(join(projects, 'demo-2'))
    expect(existsSync(join(projects, 'demo-2'))).toBe(false)

    B.repo.createProject({ id: src.projectId, name: 'Demo', path: join(B.home, 'alt', 'demo') })
    expect(path(projects)).toBe(join(B.home, 'alt', 'demo'))
  })
})
