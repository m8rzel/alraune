// The Macs' sidebars as one list. Rules for a single Mac: sidebarOrder.ts (shared with the desktop). For several Macs:
// - Macs count in the order in which they were added to the app; that never changes by itself. Those that do not tell their
//   order (older version) come after the others, so they cannot upset the order of a Mac that does.
// - Pinned: first the pinned projects of the first Mac in its own order, then those of the next one. A Mac can also pin
//   projects of another computer (peerPins); they stand where that Mac shows them.
// - Lists of all projects and choosing one (orderedProjects): the pinned ones as above, then the rest Mac by Mac, by name.
//   Activity never moves anything there.
// - Recent items and tasks: all Macs together, last activity first.
// - A project that is on several Macs appears once, from the Mac on which it runs.
// No app imports, so the tests of the Mac app can load it.
import { INBOX_PROJECT_ID, type Project, type SidebarArtifact, type SidebarView } from '../api/contract'
import { mixRecents, newestFirst, RECENT_ROWS, sortPinned, sortProjects } from './sidebarOrder'

export interface ProjectRef {
  project: Project
  macId: string
  deviceName: string
}

export interface ArtifactRef {
  artifact: SidebarArtifact
  macId: string
}

export interface MacProjects {
  macId: string
  deviceName: string
  projects: Project[]
  /** null = this Mac does not tell (older version): then pinned ones go by name, as on a desktop where nothing was moved */
  view: SidebarView | null
}

/** Each project once. One that is locked here (lockedByDevice) runs on another Mac: the one where it is free wins. */
export function uniqueProjects(macs: Omit<MacProjects, 'view'>[]): ProjectRef[] {
  const byId = new Map<string, ProjectRef>()
  for (const m of macs)
    for (const p of m.projects) {
      // 'Ohne Projekt' is not a project for the lists, its chats have their own group
      if (p.archived || p.id === INBOX_PROJECT_ID) continue
      const prev = byId.get(p.id)
      if (!prev || (prev.project.lockedByDevice && !p.lockedByDevice)) byId.set(p.id, { project: p, macId: m.macId, deviceName: m.deviceName })
    }
  return [...byId.values()]
}

/** Each entry once, at its first place. */
function once<T>(list: T[], keyOf: (x: T) => string): T[] {
  const seen = new Set<string>()
  return list.filter((x) => !seen.has(keyOf(x)) && seen.add(keyOf(x)))
}

/** Macs that tell their order first; among themselves they stay as added. */
const tellingFirst = (macs: MacProjects[]): MacProjects[] => [...macs.filter((m) => m.view), ...macs.filter((m) => !m.view)]

/** What is pinned on this Mac: its own projects and those of another computer that it has in its sidebar. */
function pinnedOn(m: MacProjects, byId: Map<string, ProjectRef>): Project[] {
  const guests = new Set(m.view?.peerPins ?? [])
  const others = [...guests].flatMap((id) => (m.projects.some((p) => p.id === id) ? [] : (byId.get(id)?.project ?? [])))
  return sortPinned([...m.projects, ...others].map((p) => (guests.has(p.id) ? { ...p, pinned: true } : p)), m.view?.order ?? [])
}

function pinnedProjects(macs: MacProjects[], byId: Map<string, ProjectRef>): ProjectRef[] {
  return once(
    tellingFirst(macs).flatMap((m) => pinnedOn(m, byId).flatMap((p) => byId.get(p.id) ?? [])),
    (r) => r.project.id
  )
}

/** All projects in one fixed order: pinned as in the sidebar, then the rest. For every list of projects outside the sidebar. */
export function orderedProjects(macs: MacProjects[], locale?: string): ProjectRef[] {
  const byId = new Map(uniqueProjects(macs).map((r) => [r.project.id, r]))
  const rest = tellingFirst(macs).flatMap((m) => sortProjects(m.projects, 'alpha', locale).flatMap((p) => byId.get(p.id) ?? []))
  // once() keeps the first place, so a pinned project does not appear again in the rest
  return once([...pinnedProjects(macs, byId), ...rest], (r) => r.project.id)
}

/** Entries that belong to projects (for example the ones free on one Mac) in the order of orderedProjects; unknown ones last. */
export function inProjectOrder<T>(macs: MacProjects[], items: T[], idOf: (x: T) => string, locale?: string): T[] {
  const rank = new Map(orderedProjects(macs, locale).map((r, i) => [r.project.id, i]))
  const at = (x: T) => rank.get(idOf(x)) ?? rank.size
  return [...items].sort((a, b) => at(a) - at(b))
}

export type RecentItem = { kind: 'project'; item: ProjectRef } | { kind: 'artifact'; item: ArtifactRef }

export interface Sidebar {
  /** Projects Runa looks after; pinned ones stay under "Pinned". */
  tasked: ProjectRef[]
  pinned: ProjectRef[]
  pinnedArtifacts: ArtifactRef[]
  recent: RecentItem[]
  /** There are more projects than "Recent items" shows. */
  more: boolean
}

/** `hasTask`: Runa looks after this project. */
export function buildSidebar(macs: MacProjects[], hasTask: (p: ProjectRef) => boolean): Sidebar {
  const refs = uniqueProjects(macs)
  const byId = new Map(refs.map((r) => [r.project.id, r]))
  const pinned = pinnedProjects(macs, byId)
  const pinnedIds = new Set(pinned.map((r) => r.project.id))
  const rest = refs.filter((r) => !pinnedIds.has(r.project.id)).sort((a, b) => newestFirst(a.project, b.project))
  const tasked = rest.filter(hasTask)
  const recent = rest.filter((r) => !tasked.includes(r))

  // Artifacts only from projects that are in the list, plus those of chats without a project
  const artifacts = (pick: (v: SidebarView) => SidebarArtifact[]) =>
    once(
      macs.flatMap((m) => (m.view ? pick(m.view) : []).filter((a) => a.projectId === INBOX_PROJECT_ID || byId.has(a.projectId)).map((artifact) => ({ artifact, macId: m.macId }))),
      (x) => x.artifact.key
    )
  const pinnedArtifacts = artifacts((v) => v.pins)
  const pinnedKeys = new Set(pinnedArtifacts.map((x) => x.artifact.key))
  const mixed = mixRecents(
    recent.map((ref) => ({ id: ref.project.id, at: ref.project.updatedAt, ref })),
    artifacts((v) => v.opened).filter((x) => !pinnedKeys.has(x.artifact.key)).map((ref) => ({ key: ref.artifact.key, at: ref.artifact.at, ref })),
    RECENT_ROWS
  ).map((x): RecentItem => (x.kind === 'project' ? { kind: 'project', item: x.item.ref } : { kind: 'artifact', item: x.item.ref }))
  return { tasked, pinned, pinnedArtifacts, recent: mixed, more: recent.length > RECENT_ROWS }
}

/** Symbol and image come from the same Mac, the first one that has either; a chosen symbol hides the image there. */
export function firstLook(looks: { symbol?: string; image?: string }[]): { symbol: string | null; image: string | null } {
  const look = looks.find((l) => l.symbol || l.image)
  return { symbol: look?.symbol ?? null, image: look?.symbol ? null : (look?.image ?? null) }
}
