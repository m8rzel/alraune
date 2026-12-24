// Own project image: lies in the project folder, stays out of Git, never follows links, only small PNGs.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { projectIcons, setProjectIcon } from '../src/main/projects/icon'
import { PROJECT_ICON_MAX_BYTES } from '../src/shared/api/project-tools'

const tmp = () => mkdtempSync(join(tmpdir(), 'project-icon-'))
const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
const bytes = (url: string) => Buffer.from(url.split(',')[1], 'base64')
const project = (path = tmp()) => getRepo().createProject({ name: 'Logo', path })

describe('own project image', () => {
  beforeAll(() => initContext({ dataDir: tmp(), deviceName: 'Test' }))

  it('is saved in the project folder, listed and removed again', async () => {
    const p = project()
    expect(projectIcons()[p.id]).toBeUndefined()
    await setProjectIcon(p.id, RED)
    expect(readFileSync(join(p.path, '.leitstand', 'icon.png'))).toEqual(bytes(RED))
    expect(readdirSync(join(p.path, '.leitstand'))).toEqual(['icon.png'])
    expect(projectIcons()[p.id]).toBe(RED)
    await setProjectIcon(p.id, null)
    expect(existsSync(join(p.path, '.leitstand', 'icon.png'))).toBe(false)
    expect(projectIcons()[p.id]).toBeUndefined()
  })

  it('shows a replaced image, not the remembered one', async () => {
    const p = project()
    await setProjectIcon(p.id, RED)
    projectIcons()
    const other = 'data:image/png;base64,' + Buffer.concat([bytes(RED), Buffer.from('x')]).toString('base64')
    await setProjectIcon(p.id, other)
    expect(projectIcons()[p.id]).toBe(other)
  })

  it('does not show up in git status', async () => {
    const p = project()
    execFileSync('git', ['init', '-q'], { cwd: p.path })
    await setProjectIcon(p.id, RED)
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: p.path, encoding: 'utf8' })).toBe('')
  })

  it('rejects anything that is not a small PNG', async () => {
    const p = project()
    const big = 'data:image/png;base64,' + Buffer.concat([bytes(RED), Buffer.alloc(PROJECT_ICON_MAX_BYTES)]).toString('base64')
    for (const bad of ['data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,PHN2Zy8+', big]) await expect(setProjectIcon(p.id, bad)).rejects.toThrow('kann nicht als Symbol')
    expect(existsSync(join(p.path, '.leitstand'))).toBe(false)
  })

  it('never reads or writes through links', async () => {
    const outside = tmp()
    writeFileSync(join(outside, 'icon.png'), bytes(RED))
    const linkedDir = project()
    symlinkSync(outside, join(linkedDir.path, '.leitstand'))
    expect(projectIcons()[linkedDir.id]).toBeUndefined()
    await expect(setProjectIcon(linkedDir.id, null)).rejects.toThrow('Link')
    expect(existsSync(join(outside, 'icon.png'))).toBe(true)

    const linkedFile = project()
    mkdirSync(join(linkedFile.path, '.leitstand'))
    const secret = join(outside, 'secret')
    writeFileSync(secret, 'secret')
    symlinkSync(secret, join(linkedFile.path, '.leitstand', 'icon.png'))
    expect(projectIcons()[linkedFile.id]).toBeUndefined()
    await setProjectIcon(linkedFile.id, RED)
    expect(readFileSync(secret, 'utf8')).toBe('secret')
    expect(projectIcons()[linkedFile.id]).toBe(RED)
  })

  it('a missing project folder is not created', async () => {
    const p = project(join(tmp(), 'gone'))
    await expect(setProjectIcon(p.id, RED)).rejects.toThrow('nicht verfügbar')
    expect(existsSync(p.path)).toBe(false)
  })
})
