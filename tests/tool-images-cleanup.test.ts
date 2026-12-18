// Werkzeug-Bilder (Datenordner/tool-images/<Projekt>/<Thread>) verschwinden mit dem Projekt: auch die eines
// hereinverschobenen Threads (liegen noch im Ordner des alten Projekts).
// Bilder anderer Projekte und hinausverschobener Threads bleiben.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { removeToolImages, saveToolImages, toolImagesDir } from '../src/main/threads/tool-images'

const handlers = new Map<string, (...a: unknown[]) => unknown>()
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: {},
  nativeTheme: {},
  shell: {},
  ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn) }
}))
vi.mock('../src/main/threads/manager', () => ({ discardWarmRuns: async () => undefined, runningThreadIds: () => [] }))
vi.mock('../src/main/coordinator/coordinator', () => ({ isCoordinatorBusy: () => false }))

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const save = (dataDir: string, projectId: string, threadId: string): string => {
  const d = toolImagesDir(dataDir, projectId, threadId)
  return saveToolImages(d, 'toolu_1', [{ mediaType: 'image/png', data: PNG }]).files[0].path
}

describe('removeToolImages', () => {
  it('entfernt die Ordner der genannten Threads unter allen Projekten, sonst nichts', () => {
    const data = mkdtempSync(join(tmpdir(), 'alraune-toolimg-rm-'))
    const a1 = save(data, 'prj_a', 'thr_1')
    const a2 = save(data, 'prj_a', 'thr_2')
    const movedOut = save(data, 'prj_a', 'thr_out')
    const movedIn = save(data, 'prj_old', 'thr_in')
    const other = save(data, 'prj_b', 'thr_9')
    expect(removeToolImages(data, 'prj_a', ['thr_1', 'thr_2', 'thr_in'])).toBe(3)
    expect([a1, a2, movedIn].map(existsSync)).toEqual([false, false, false])
    expect([movedOut, other].map(existsSync)).toEqual([true, true])
    // Projektordner bleibt, solange noch ein hinausverschobener Thread darin liegt
    expect(existsSync(join(data, 'tool-images', 'prj_a'))).toBe(true)
    expect(removeToolImages(data, 'prj_a', ['thr_out'])).toBe(1)
    expect(existsSync(join(data, 'tool-images', 'prj_a'))).toBe(false)
    expect(readdirSync(join(data, 'tool-images')).sort()).toEqual(['prj_b', 'prj_old'])
  })

  it('ohne Ordner kein Fehler; Thread-IDs können den Ordner nicht verlassen; Symlinks werden nicht verfolgt', () => {
    const data = mkdtempSync(join(tmpdir(), 'alraune-toolimg-rm-'))
    expect(removeToolImages(data, 'prj_x', ['thr_1'])).toBe(0)
    // Ziel außerhalb, über einen Link im Projektordner erreichbar
    const outside = mkdtempSync(join(tmpdir(), 'alraune-outside-'))
    writeFileSync(join(outside, 'wichtig.txt'), 'bleibt')
    mkdirSync(join(data, 'tool-images', 'prj_x'), { recursive: true })
    symlinkSync(outside, join(data, 'tool-images', 'prj_x', 'thr_link'))
    save(data, 'prj_x', 'thr_1')
    removeToolImages(data, 'prj_x', ['../../..', '..', 'thr_link', 'thr_1'])
    expect(readdirSync(outside)).toEqual(['wichtig.txt'])
    expect(existsSync(data)).toBe(true)
    expect(existsSync(join(data, 'tool-images'))).toBe(true)
  })
})

describe('projects.delete räumt die Werkzeug-Bilder mit weg', () => {
  let data: string
  beforeAll(async () => {
    data = mkdtempSync(join(tmpdir(), 'alraune-projdel-'))
    const { initContext } = await import('../src/main/context')
    initContext({ dataDir: data, deviceName: 'Testgerät' })
    const { registerUiIpc } = await import('../src/main/ipc/ui')
    registerUiIpc()
  })

  it('alle Threads des Projekts; anderes Projekt bleibt', async () => {
    const { getRepo } = await import('../src/main/context')
    const repo = getRepo()
    const p = repo.createProject({ name: 'Weg damit', path: join(data, 'p1') })
    const keep = repo.createProject({ name: 'Bleibt', path: join(data, 'p2') })
    const t1 = repo.createThread({ projectId: p.id, title: 'Eins', harness: 'claude-code' })
    const t2 = repo.createThread({ projectId: p.id, title: 'Zwei', harness: 'claude-code' })
    const tk = repo.createThread({ projectId: keep.id, title: 'Andere', harness: 'claude-code' })
    // frisch angelegte Threads gelten als wartend; gelöscht wird nur, was nicht läuft
    repo.db.prepare("UPDATE threads SET status = 'done' WHERE project_id = ?").run(p.id)
    const f1 = save(data, p.id, t1.id)
    const f2 = save(data, p.id, t2.id)
    const fk = save(data, keep.id, tk.id)

    await handlers.get('projects.delete')!({}, p.id)
    expect(repo.getProject(p.id)).toBeFalsy()
    expect(existsSync(f1)).toBe(false)
    expect(existsSync(f2)).toBe(false)
    expect(existsSync(join(data, 'tool-images', p.id))).toBe(false)
    expect(existsSync(fk)).toBe(true)
  })
})
