// New project from the phone app: which folders are shown, creating a folder, turning it into a project.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { createFolderTools } from '../src/main/projects/folders'

const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'project-folders-')))

describe('folders for a new project', () => {
  let root: string
  let home: string
  let dataDir: string
  const tools = (o: Partial<Parameters<typeof createFolderTools>[0]> = {}) => createFolderTools({ repo: getRepo(), dataDir, home, volumes: join(root, 'Volumes'), ...o })
  const names = (l: { folders: { name: string }[] }) => l.folders.map((f) => f.name)

  beforeAll(() => initContext({ dataDir: tmp(), deviceName: 'Test' }))
  beforeEach(() => {
    root = tmp()
    home = join(root, 'home')
    dataDir = join(home, 'alraune-data')
    for (const d of ['Projekte/b', 'Projekte/a10', 'Projekte/a9', '.ssh/keys', 'alraune-data/worktrees', 'Foo.app']) mkdirSync(join(home, d), { recursive: true })
    for (const d of ['Volumes/USB/work', 'secret/inner']) mkdirSync(join(root, d), { recursive: true })
    writeFileSync(join(home, 'note.txt'), 'x')
    symlinkSync(join(root, 'secret'), join(home, 'escape'))
    symlinkSync(join(root, 'Volumes', 'USB', 'work'), join(home, 'work-link'))
  })

  it('shows only folders, without hidden ones, app data, packages and links that lead out', async () => {
    const l = await tools().list(home)
    expect(names(l)).toEqual(['Projekte', 'work-link'])
    expect(l).toMatchObject({ path: home, parent: null, selectable: false, more: 0 })
    expect(names(await tools().list(join(home, 'Projekte')))).toEqual(['a9', 'a10', 'b'])
    expect(l.places.map((p) => p.name)).toEqual(['home', 'USB'])
  })

  it('refuses everything outside, also through links and ..', async () => {
    for (const p of [root, '/', join(root, 'secret'), join(home, 'escape'), join(home, 'escape', 'inner'), join(home, '.ssh', 'keys'), dataDir, `${home}/Projekte/../../secret`]) {
      await expect(tools().list(p), p).rejects.toThrow('nur direkt am Rechner')
      await expect(tools().add({ path: p, name: 'x' }), p).rejects.toThrow('nur direkt am Rechner')
      await expect(tools().make(p, 'neu'), p).rejects.toThrow('nur direkt am Rechner')
    }
    await expect(tools().list('Projekte')).rejects.toThrow('existiert nicht')
    await expect(tools().list(join(home, 'note.txt'))).rejects.toThrow('existiert nicht')
  })

  it('starts where the projects lie, otherwise in the home folder', async () => {
    expect((await tools({ start: () => join(home, 'Projekte') }).list(null)).path).toBe(join(home, 'Projekte'))
    expect((await tools({ start: () => join(root, 'secret') }).list(null)).path).toBe(home)
  })

  it('creates a folder and turns it into a project once', async () => {
    const f = tools()
    const path = await f.make(join(home, 'Projekte'), ' Mein Laden ')
    expect(path).toBe(join(home, 'Projekte', 'Mein Laden'))
    expect(existsSync(path)).toBe(true)
    await expect(f.make(join(home, 'Projekte'), 'Mein Laden')).rejects.toThrow('gibt es hier schon')
    const p = await f.add({ path, name: ' Laden ' })
    expect(getRepo().getProject(p.id)).toMatchObject({ name: 'Laden', path })
    await expect(f.add({ path, name: 'Noch mal' })).rejects.toThrow('schon das Projekt „Laden“')
    expect((await f.list(join(home, 'Projekte'))).folders.find((x) => x.path === path)?.project).toBe('Laden')
    expect(await f.list(path)).toMatchObject({ project: 'Laden', parent: join(home, 'Projekte') })
    getRepo().updateProject(p.id, { archived: true })
    await expect(f.add({ path, name: 'x' })).rejects.toThrow('archivierten Projekt')
  })

  it('rejects folder names that are paths, hidden or not portable', async () => {
    for (const n of ['', '  ', '..', '.git', 'a/b', 'a\\b', 'a:b', 'con', 'x.', 'a\u202eb', 'x'.repeat(101)]) await expect(tools().make(home, n), n).rejects.toThrow('Ordnername')
  })

  it('does not make the home folder or a whole drive a project', async () => {
    await expect(tools().add({ path: home, name: 'x' })).rejects.toThrow('Wähle einen Ordner darin')
    await expect(tools().add({ path: join(root, 'Volumes', 'USB'), name: 'x' })).rejects.toThrow('Wähle einen Ordner darin')
  })

  it('also offers folders outside the home folder that already contain projects', async () => {
    getRepo().createProject({ name: 'S', path: join(root, 'secret', 'inner') })
    const l = await tools().list(join(root, 'secret'))
    expect(l.folders).toEqual([{ name: 'inner', path: join(root, 'secret', 'inner'), project: 'S' }])
    expect(l.parent).toBeNull()
  })

  it('gives up with a hint when the computer does not answer', async () => {
    await expect(tools({ timeoutMs: 20, start: () => new Promise<string>(() => undefined) }).list(null)).rejects.toThrow('fragt er auf seinem Bildschirm')
  })
})
