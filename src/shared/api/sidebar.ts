// What the sidebar of this Mac looks like, for the phone app: the own order, chosen symbols and what was opened live in the
// window (localStorage, renderer/src/lib/prefs.ts). The window reports them, the main process keeps the last state
// (main/projects/sidebar.ts) and hands it to the phone.
import type { ProjectSort } from '../sidebar-order'

export interface SidebarArtifact {
  key: string
  title: string
  projectId: string
  type: string
  /** Pinned at or first opened at: the sidebar sorts by it. */
  at: string
}

/** Reported by the window. */
export interface SidebarReport {
  /** Own order of the pinned projects (ids). */
  order: string[]
  /** Project id → chosen symbol, or 'initials'. */
  symbols: Record<string, string>
  /** Sorting of the projects page. */
  sort: ProjectSort
  /** Marked as unread by hand. */
  unread: string[]
  /** Project id → latest unread thread that was already there while the project was open. */
  seen: Record<string, string>
  /** Opened artifacts for "Recent items". */
  opened: SidebarArtifact[]
}

export interface SidebarView extends SidebarReport {
  /** Pinned artifacts in their order. */
  pins: SidebarArtifact[]
  /** Projects of another computer that are pinned here (ids); their place is in `order`. Older phone apps ignore it. */
  peerPins: string[]
  /** Project id → version of its own image; changes with the image, so the phone only loads what is new. */
  images: Record<string, string>
}

export interface SidebarApi {
  'sidebar.report': (report: SidebarReport) => void
  'sidebar.view': () => SidebarView
  /** Own images scaled down for the phone (PNG data URLs), only for the given projects that have one. */
  'sidebar.images': (projectIds: string[]) => Record<string, string>
}
