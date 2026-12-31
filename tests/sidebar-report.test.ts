// What the phone gets to know about the sidebar: kept from the window's last report, images small and only when they changed.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const resized = vi.hoisted(() => ({ sizes: [] as { width: number; height: number }[], source: { width: 480, height: 240 } }))
vi.mock('electron', () => ({
  nativeImage: {
    createFromDataURL: () => ({
      getSize: () => resized.source,
      resize: (o: { width: number; height: number }) => {
        resized.sizes.push({ width: o.width, height: o.height })
        return { toDataURL: () => 'data:image/png;base64,small' }
      }
    })
  }
}))

import { addUiSink } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { setProjectIcon } from '../src/main/projects/icon'
import { createPeerPins } from '../src/main/handoff/peer-pins'
import { saveSidebarReport, sidebarView, smallProjectImages } from '../src/main/projects/sidebar'
import type { SidebarReport } from '../src/shared/api/sidebar'

const tmp = () => mkdtempSync(join(tmpdir(), 'sidebar-report-'))
const RED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='
const report = (r: Partial<SidebarReport> = {}): SidebarReport => ({ order: [], symbols: {}, sort: 'updated', unread: [], seen: {}, opened: [], ...r })

describe('sidebar for the phone', () => {
  beforeAll(() => initContext({ dataDir: tmp(), deviceName: 'Test' }))

  it('is usable before the window has reported anything', () => {
    expect(sidebarView()).toEqual({ ...report(), pins: [], peerPins: [], images: {} })
  })

  it('keeps the last report and tells the phone only about real changes', () => {
    const events: string[] = []
    const off = addUiSink((e) => events.push(e.type))
    saveSidebarReport(report({ order: ['b', 'a'], symbols: { a: 'rocket' }, sort: 'alpha' }))
    saveSidebarReport(report({ order: ['b', 'a'], symbols: { a: 'rocket' }, sort: 'alpha' }))
    off()
    expect(events.filter((x) => x === 'sidebar.updated')).toHaveLength(1)
    expect(sidebarView()).toMatchObject({ order: ['b', 'a'], symbols: { a: 'rocket' }, sort: 'alpha' })
  })

  it('leaves out artifacts that no longer exist and docs', () => {
    saveSidebarReport(report({ opened: [{ key: 'gone', title: 'Gone', projectId: 'p', type: 'design', at: '2026-01-01' }, { key: 'doc:1', title: 'Doc', projectId: 'p', type: 'document', at: '2026-01-01' }] }))
    expect(sidebarView().opened).toEqual([])
  })

  it('tells which projects of another computer are pinned here, and when that changes', () => {
    const repo = getRepo()
    let changes = 0
    const pins = createPeerPins(repo, () => void changes++)
    const own = repo.createProject({ name: 'Handed off', path: tmp() })
    const there = (id: string, more = {}) => ({ project: { ...own, id, ...more }, device: { id: 'n-mini', name: 'mini' } })
    pins.save(there('z'), null)
    pins.save(there(own.id), null)
    saveSidebarReport(report({ order: ['a', 'z'] }))
    // One with an own row here counts with the pin of that row
    expect(sidebarView()).toMatchObject({ order: ['a', 'z'], peerPins: ['z'] })
    // Archived here it only counts while it runs over there, as in the sidebar
    repo.updateProject(own.id, { archived: true })
    expect(sidebarView().peerPins).toEqual(['z'])
    repo.db.prepare('UPDATE projects SET locked_by_device = ? WHERE id = ?').run('mini', own.id)
    expect(sidebarView().peerPins).toEqual(['z', own.id])
    pins.remove(own.id)
    expect(changes).toBe(3)
    // A new name is no change for the phone, archiving over there is
    pins.save(there('z', { name: 'Renamed' }), null)
    expect(changes).toBe(3)
    pins.save(there('z', { archived: true }), null)
    expect(sidebarView().peerPins).toEqual([])
    pins.save(there('z'), null)
    expect(sidebarView().peerPins).toEqual(['z'])
    pins.remove('z')
    pins.remove('z')
    expect(sidebarView().peerPins).toEqual([])
    expect(changes).toBe(6)
  })

  it('hands out images scaled down, with a new version for a new image', async () => {
    const p = getRepo().createProject({ name: 'Logo', path: tmp() })
    expect(smallProjectImages([p.id])).toEqual({})
    await setProjectIcon(p.id, RED)
    const first = sidebarView().images[p.id]
    expect(first).toMatch(/^[0-9a-f]{12}$/)
    expect(smallProjectImages([p.id, 'unknown'])).toEqual({ [p.id]: 'data:image/png;base64,small' })
    smallProjectImages([p.id])
    expect(resized.sizes).toEqual([{ width: 120, height: 60 }])
    await setProjectIcon(p.id, `data:image/png;base64,${Buffer.concat([Buffer.from(RED.split(',')[1], 'base64'), Buffer.from('x')]).toString('base64')}`)
    expect(sidebarView().images[p.id]).not.toBe(first)
    await setProjectIcon(p.id, null)
    expect(sidebarView().images).toEqual({})
  })
})
