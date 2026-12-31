// The sidebar as this Mac shows it, for the phone app (contract: shared/api/sidebar.ts). Own order, symbols and opened artifacts
// come from the window and are kept in the settings, so the phone also gets them while no window is open.
import { createHash } from 'node:crypto'
import { nativeImage } from 'electron'
import { displayTitle } from '@shared/notice-text'
import type { SidebarArtifact, SidebarReport, SidebarView } from '@shared/api/sidebar'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { shownPeerPins } from '../handoff/peer-pins'
import { getLibraryPrefs } from '../hub/library-prefs'
import { projectIcons } from './icon'

const KEY = 'sidebar.report'
const EMPTY: SidebarReport = { order: [], symbols: {}, sort: 'updated', unread: [], seen: {}, opened: [] }
/** More never fit into "Recent items", even if a few of them no longer exist. */
const MAX_OPENED = 40
/** Largest place on the phone is 40 pt, at three pixels per point. */
const EDGE = 120

export function saveSidebarReport(report: SidebarReport): void {
  const next: SidebarReport = {
    order: report.order,
    symbols: report.symbols,
    sort: report.sort,
    unread: report.unread,
    seen: report.seen,
    opened: [...report.opened].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_OPENED)
  }
  const repo = getRepo()
  if (JSON.stringify(repo.getSetting<SidebarReport>(KEY, EMPTY)) === JSON.stringify(next)) return
  repo.setSetting(KEY, next)
  emitUi({ type: 'sidebar.updated' })
}

/** Project id → image and its version; hashed again only when the image changed. */
const versions = new Map<string, { url: string; version: string; small?: string }>()
function images(): Map<string, { url: string; version: string; small?: string }> {
  const icons = projectIcons()
  for (const id of versions.keys()) if (!icons[id]) versions.delete(id)
  for (const [id, url] of Object.entries(icons)) if (versions.get(id)?.url !== url) versions.set(id, { url, version: createHash('sha1').update(url).digest('hex').slice(0, 12) })
  return versions
}

export function sidebarView(): SidebarView {
  const repo = getRepo()
  // Only artifacts that still exist, with their current title and project. The phone cannot open docs ("doc:<id>")
  const existing = (list: SidebarArtifact[]): SidebarArtifact[] =>
    list.flatMap(({ key, type, at }) => {
      const a = key.startsWith('doc:') ? null : repo.getArtifact(key)
      return a ? [{ key, title: displayTitle(a.title), projectId: a.projectId, type, at }] : []
    })
  const report = { ...EMPTY, ...repo.getSetting<Partial<SidebarReport>>(KEY, {}) }
  return {
    ...report,
    opened: existing(report.opened),
    pins: existing(getLibraryPrefs().pins),
    peerPins: shownPeerPins(repo),
    images: Object.fromEntries([...images()].map(([id, x]) => [id, x.version]))
  }
}

export function smallProjectImages(projectIds: string[]): Record<string, string> {
  const all = images()
  const out: Record<string, string> = {}
  for (const id of projectIds) {
    const image = all.get(id)
    if (!image) continue
    if (!image.small) {
      const img = nativeImage.createFromDataURL(image.url)
      const { width, height } = img.getSize()
      const side = Math.max(width, height)
      image.small = side > EDGE ? img.resize({ width: Math.round((width * EDGE) / side), height: Math.round((height * EDGE) / side), quality: 'best' }).toDataURL() : image.url
    }
    out[id] = image.small
  }
  return out
}

/** The project's own image as saved, null without one. */
export const projectImage = (projectId: string): string | null => images().get(projectId)?.url ?? null
