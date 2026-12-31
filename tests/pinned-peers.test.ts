// "Pinned" in the sidebar, ⌘1–⌘9 and the menu with projects of other computers.
import { resolve } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as unknown[][])
vi.mock('../src/renderer/src/lib/api', () => ({
  act: async (...a: unknown[]) => (calls.push(a), {}),
  run: async (...a: unknown[]) => (calls.push(a), true),
  invoke: async (...a: unknown[]) => (calls.push(a), []),
  onUiEvent: () => () => undefined
}))

import { PREF, setPref } from '../src/renderer/src/lib/prefs'
import { pinnable, pinnedOrder } from '../src/renderer/src/lib/shortcuts'
import type { PeerProject } from '../src/shared/api/peers'
import type { Project } from '../src/shared/types'

const own = (id: string, p: Partial<Project> = {}): Project => ({ id, name: id, pinned: true, archived: false, lockedByDevice: null, updatedAt: '', instructions: '', path: '', ...p }) as Project
const there = (id: string, p: Partial<Project> = {}, offline = false): PeerProject => ({ ...own(id, p), device: { id: 'n', name: 'Mac mini', offline } }) as PeerProject
type Entry = { label?: string; onSelect?: () => void; disabled?: boolean | string }
type Ctx = { setDialog: () => void; reloadProjects: () => void }
// A component file: tests are type-checked without JSX, so it is loaded by its path
let menu: { peerProjectMenuItems: (p: Project, ctx: Ctx) => Entry[]; togglePin: (p: Project, reload: () => void) => Promise<void> }
beforeAll(async () => {
  menu = await import(resolve('src/renderer/src/components/projectMenu.tsx'))
})
const ctx = { setDialog: () => undefined, reloadProjects: () => undefined }

afterEach(() => {
  setPref(PREF.projectOrder, [])
  calls.length = 0
})

describe('pinned projects of other computers', () => {
  it('stand in the own order between the own ones, also while offline', () => {
    setPref(PREF.projectOrder, ['b', 'far', 'a'])
    for (const offline of [false, true]) expect(pinnedOrder(pinnable([own('a'), own('b')], [there('far', {}, offline), there('loose', { pinned: false })]))).toEqual(['b', 'far', 'a'])
  })

  it('appear once if the project was handed off from here, with the pin of the own row', () => {
    const list = pinnable([own('x', { lockedByDevice: 'Mac mini', pinned: false })], [there('x')])
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ pinned: false, device: { name: 'Mac mini' } })
  })

  it('are pinned here, not over there', async () => {
    await menu.togglePin(there('far', { pinned: false }), ctx.reloadProjects)
    await menu.togglePin(own('a'), ctx.reloadProjects)
    expect(calls).toEqual([['peers.pin', 'far', true], ['projects.update', 'a', { pinned: false }]])
  })

  it('have "Pin" in the menu; offline only what works without the other computer', () => {
    const entries = (p: Project) => menu.peerProjectMenuItems(p, ctx).flatMap((e) => (e.onSelect ? [[e.label, !!e.disabled]] : []))
    expect(entries(there('far', { pinned: false }))).toEqual([['Anheften', false], ['Als ungelesen markieren', false], ['Neuer Thread', false], ['Auf diesem Computer weiterarbeiten', false]])
    expect(entries(there('far', {}, true))).toEqual([['Loslösen', false], ['Als ungelesen markieren', false], ['Neuer Thread', true], ['Auf diesem Computer weiterarbeiten', true]])
  })
})
