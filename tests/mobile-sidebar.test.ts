// The phone shows projects like the desktop: same rules (copied file), same symbols, and one list for several Macs.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { INBOX_PROJECT_ID, type Project, type SidebarView } from '../mobile/src/api/contract'
import { projectTint } from '../mobile/src/lib/projectTint'
import { buildSidebar, chosenSort, firstLook, uniqueProjects, type MacProjects } from '../mobile/src/lib/sidebar'
import { GROUP_ORDER, projectDot, sortProjects, STATUS_GROUP, summarizeThreads } from '../src/shared/sidebar-order'

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')
const project = (id: string, p: Partial<Project> = {}): Project => ({ id, name: id, color: '#3e63ff', pinned: false, archived: false, lockedByDevice: null, updatedAt: '2026-12-01T00:00:00Z', ...p })
const view = (v: Partial<SidebarView> = {}): SidebarView => ({ order: [], symbols: {}, sort: 'updated', unread: [], seen: {}, opened: [], pins: [], images: {}, ...v })
const mac = (macId: string, projects: Project[], v: SidebarView | null = view()): MacProjects => ({ macId, deviceName: macId, projects, view: v })
const none = () => false
const ids = (list: { project: Project }[]) => list.map((x) => x.project.id)
const recentKeys = (s: ReturnType<typeof buildSidebar>) => s.recent.map((x) => (x.kind === 'project' ? x.item.project.id : x.item.artifact.key))

describe('same rules and symbols as the desktop', () => {
  it('uses an exact copy of the sorting rules', () => {
    expect(read('mobile/src/lib/sidebarOrder.ts'), 'run: cp src/shared/sidebar-order.ts mobile/src/lib/sidebarOrder.ts').toBe(read('src/shared/sidebar-order.ts'))
  })

  it('knows the same project symbols', () => {
    const table = (path: string) => /PROJECT_SYMBOLS[^{]*\{([^}]*)\}/.exec(read(path))![1].replace(/[\s,]+/g, ' ').trim()
    expect(table('mobile/src/lib/projectSymbols.ts')).toContain('rocket: Rocket')
    expect(table('mobile/src/lib/projectSymbols.ts')).toBe(table('src/renderer/src/components/project-symbols.ts'))
  })

  it('mixes the project color like the desktop', () => {
    expect(projectTint('#000000', '#ffffff', false)).toEqual({ bg: '#d6d6d6', fg: '#000000' })
    expect(projectTint('#000', '#ffffff', true).fg).toBe('#737373')
    expect(projectTint('nonsense', '#ffffff', false).fg).toBe('#B8433A')
    expect(projectTint(null, '#ffffff', false).fg).toBe('#B8433A')
  })
})

describe('one Mac', () => {
  it('shows pinned projects in the own order, the rest by last activity', () => {
    const list = [
      project('a', { pinned: true }),
      project('b', { pinned: true }),
      project('c', { pinned: true }),
      project('old', { updatedAt: '2026-12-02T00:00:00Z' }),
      project('new', { updatedAt: '2026-12-03T00:00:00Z' }),
      project('gone', { pinned: true, archived: true }),
      project(INBOX_PROJECT_ID)
    ]
    const s = buildSidebar([mac('m', list, view({ order: ['c', 'a'] }))], none)
    expect(ids(s.pinned)).toEqual(['c', 'a', 'b'])
    expect(recentKeys(s)).toEqual(['new', 'old'])
  })

  it('gives projects with a task their own group, pinned ones stay pinned', () => {
    const s = buildSidebar([mac('m', [project('a', { pinned: true }), project('b'), project('c')])], (p) => p.project.id !== 'c')
    expect(ids(s.pinned)).toEqual(['a'])
    expect(ids(s.tasked)).toEqual(['b'])
    expect(recentKeys(s)).toEqual(['c'])
  })

  it('mixes opened artifacts in, pinned ones only once, none of unknown projects', () => {
    const art = (key: string, at: string, projectId = 'a') => ({ key, title: key, projectId, type: 'design', at })
    const opened = [art('x', '2026-12-05T00:00:00Z'), art('p', '2026-12-06T00:00:00Z'), art('lost', '2026-12-07T00:00:00Z', 'zzz')]
    const s = buildSidebar([mac('m', [project('a')], view({ opened, pins: [art('p', '2026-12-06T00:00:00Z')] }))], none)
    expect(s.pinnedArtifacts.map((x) => x.artifact.key)).toEqual(['p'])
    expect(recentKeys(s)).toEqual(['x', 'a'])
  })

  it('works with an older Mac that does not tell its order', () => {
    const s = buildSidebar([mac('m', [project('b', { pinned: true }), project('a', { pinned: true })], null)], none)
    expect(ids(s.pinned)).toEqual(['a', 'b'])
    expect(chosenSort([mac('m', [], null)])).toBe('updated')
    expect(chosenSort([mac('m', [], null), mac('n', [], view({ sort: 'alpha' }))])).toBe('alpha')
  })
})

describe('several Macs', () => {
  it('keeps the place of a project that runs on the other Mac now and opens it there', () => {
    const one = mac('one', [project('a', { pinned: true }), project('b', { pinned: true, lockedByDevice: 'two' }), project('c', { pinned: true })], view({ order: ['b', 'a', 'c'] }))
    const two = mac('two', [project('z', { pinned: true }), project('b')])
    const s = buildSidebar([one, two], none)
    expect(s.pinned.map((x) => [x.project.id, x.macId])).toEqual([['b', 'two'], ['a', 'one'], ['c', 'one'], ['z', 'two']])
    expect(s.recent).toEqual([])
  })

  it('goes by the order of the Macs, not by who answers first', () => {
    const two = mac('two', [project('z', { pinned: true })])
    expect(ids(buildSidebar([mac('one', [], null), two], none).pinned)).toEqual(['z'])
    expect(ids(buildSidebar([mac('one', [project('a', { pinned: true })]), two], none).pinned)).toEqual(['a', 'z'])
  })

  it('takes symbol and image from the same Mac, its own first', () => {
    expect(firstLook([{ image: 'logo' }, { symbol: 'rocket' }])).toEqual({ symbol: null, image: 'logo' })
    expect(firstLook([{ symbol: 'initials', image: 'logo' }, { image: 'other' }])).toEqual({ symbol: 'initials', image: null })
    expect(firstLook([{}, { image: 'other' }])).toEqual({ symbol: null, image: 'other' })
    expect(firstLook([])).toEqual({ symbol: null, image: null })
  })

  it('shows a project once that is locked on the only Mac that answers', () => {
    expect(ids(uniqueProjects([mac('one', [project('a', { lockedByDevice: 'two' })])]))).toEqual(['a'])
  })
})

describe('shared rules', () => {
  it('sorts the projects page as chosen, without pinned ones on top', () => {
    const list = [project('b', { pinned: true, createdAt: '2026-01-01' }), project('a', { updatedAt: '2026-12-09T00:00:00Z', createdAt: '2026-02-01' })]
    expect(sortProjects(list, 'updated').map((p) => p.id)).toEqual(['a', 'b'])
    expect(sortProjects(list, 'alpha').map((p) => p.id)).toEqual(['a', 'b'])
    expect(sortProjects(list, 'created').map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('puts failed threads into "Needs you" and stopped ones into "In progress"', () => {
    expect([STATUS_GROUP.failed, STATUS_GROUP.stopped, GROUP_ORDER[0]]).toEqual(['needs', 'running', 'needs'])
  })

  it('gives a project one dot, the most important one', () => {
    const th = (status: 'running' | 'needs_you' | 'done', unread = false) => ({ status, unread, updatedAt: '2026-12-01' })
    const p = { lockedByDevice: null }
    expect(projectDot(p, summarizeThreads([th('running'), th('needs_you')], false), true)).toBe('needs_you')
    expect(projectDot(p, summarizeThreads([th('done')], true), true)).toBe('running')
    expect(projectDot({ lockedByDevice: 'x' }, summarizeThreads([], false), true)).toBe('elsewhere')
    expect(projectDot(p, summarizeThreads([th('done', true)], false), true)).toBe('unread')
  })
})
