// The phone shows projects like the desktop: same rules (copied file), same symbols, and one list for several Macs.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { INBOX_PROJECT_ID, type Project, type SidebarView } from '../mobile/src/api/contract'
import { projectTint } from '../mobile/src/lib/projectTint'
import { buildSidebar, firstLook, inProjectOrder, orderedProjects, uniqueProjects, type MacProjects } from '../mobile/src/lib/sidebar'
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

  it('shows a project of another Mac that is only pinned on this one once and leaves the order of the others alone', () => {
    // The desktop reports its order including "b", but "b" is not among its own projects
    const one = mac('one', [project('a', { pinned: true }), project('c', { pinned: true })], view({ order: ['c', 'b', 'a'] }))
    const alone = buildSidebar([one], none)
    expect(ids(alone.pinned)).toEqual(['c', 'a'])
    expect(recentKeys(alone)).toEqual([])
    const both = buildSidebar([one, mac('two', [project('b')])], none)
    expect(ids(both.pinned)).toEqual(['c', 'a'])
    expect(recentKeys(both)).toEqual(['b'])
  })

  it('shows projects of another computer among the pinned ones where the Mac shows them', () => {
    const one = mac('one', [project('a', { pinned: true }), project('b', { pinned: true })], view({ order: ['a', 'z', 'b'], peerPins: ['z', 'unknown'] }))
    const two = mac('two', [project('z'), project('y')])
    const s = buildSidebar([one, two], none)
    expect(s.pinned.map((x) => [x.project.id, x.macId])).toEqual([['a', 'one'], ['z', 'two'], ['b', 'one']])
    expect(recentKeys(s)).toEqual(['y'])
    expect(ids(orderedProjects([one, two], 'en'))).toEqual(['a', 'z', 'b', 'y'])
    // Moved by hand alone does not pin (Macs that do not tell their pins of other computers)
    expect(ids(buildSidebar([mac('one', one.projects, view({ order: ['a', 'z', 'b'] })), two], none).pinned)).toEqual(['a', 'b'])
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

describe('lists of all projects and choosing one', () => {
  const at = (day: number) => ({ updatedAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00Z` })
  const book = (days: number[]) =>
    mac(
      'book',
      [project('alraune', { pinned: true, ...at(days[0]) }), project('zwumi', { pinned: true, ...at(days[1]) }), project('spacelane', { pinned: true, ...at(days[2]) }), project('robot', at(days[3])), project('carcutter', at(days[4]))],
      view({ order: ['spacelane', 'alraune', 'zwumi'] })
    )
  const wanted = ['spacelane', 'alraune', 'zwumi', 'carcutter', 'robot']

  it('shows pinned projects in the own order like the sidebar, then the rest, whatever is active', () => {
    expect(ids(orderedProjects([book([9, 8, 1, 7, 2])]))).toEqual(wanted)
    expect(ids(orderedProjects([book([1, 2, 9, 3, 8])]))).toEqual(wanted)
  })

  it('starts with the same projects as the sidebar', () => {
    const macs = [mac('mini', [project('m', { pinned: true })], null), book([9, 8, 1, 7, 2])]
    const pinned = ids(buildSidebar(macs, none).pinned)
    expect(ids(orderedProjects(macs)).slice(0, pinned.length)).toEqual(pinned)
  })

  it('keeps the order of one Mac when an older one does not tell its own, also if that one was added first', () => {
    // zwumi and robot are on both Macs: they appear once, at the place the telling Mac gives them
    const mini = (day: number) => mac('mini', [project('zwumi', { pinned: true, ...at(day) }), project('robot', at(day)), project('beta', { pinned: true, ...at(day) }), project('attic', at(day))], null)
    const expected = ['spacelane', 'alraune', 'zwumi', 'beta', 'carcutter', 'robot', 'attic']
    for (const day of [1, 28]) {
      expect(ids(orderedProjects([mini(day), book([9, 8, 1, 7, 2])]))).toEqual(expected)
      expect(ids(orderedProjects([book([9, 8, 1, 7, 2]), mini(day)]))).toEqual(expected)
    }
    expect(ids(buildSidebar([mini(1), book([9, 8, 1, 7, 2])], none).pinned)).toEqual(['spacelane', 'alraune', 'zwumi', 'beta'])
  })

  it('brings the projects one Mac offers into the same order, unknown ones last', () => {
    const offered = ['new', 'robot', 'zwumi', 'spacelane']
    expect(inProjectOrder([book([9, 8, 1, 7, 2])], offered, (x) => x)).toEqual(['spacelane', 'zwumi', 'robot', 'new'])
  })

  it('is the only rule the screens use', () => {
    for (const path of ['app/(tabs)/projects.tsx', 'app/(tabs)/index.tsx']) expect(read(`mobile/src/${path}`), path).toContain('orderedProjects(macs')
    for (const path of ['app/new-thread.tsx', 'app/runa-task.tsx', 'components/ThreadSheets.tsx']) expect(read(`mobile/src/${path}`), path).toContain('inProjectOrder(macs')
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
