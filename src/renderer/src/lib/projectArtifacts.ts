// Artifacts of one project: carousel in the Threads tab and list in the Context tab – without DOM so it is testable.
import type { Artifact } from '@shared/types'
import { titleMatches, type LibraryRef } from './library'

/** Tiles in the carousel; the last tile ("Show all") leads to the full list. */
export const CAROUSEL_MAX = 8
/** Rows in the Context overview before "Show all". */
export const OVERVIEW_MAX = 5
const NEW_DAYS = 7

export type ArtifactSort = 'newest' | 'oldest' | 'title'

/** "New": from the last few days and never opened on this computer. */
export function isNewArtifact(a: Pick<Artifact, 'id' | 'createdAt'>, opened: Pick<LibraryRef, 'key'>[], now = Date.now()): boolean {
  if (now - new Date(a.createdAt).getTime() > NEW_DAYS * 86_400_000) return false
  return !opened.some((r) => r.key === a.id)
}

export function listArtifacts<T extends Pick<Artifact, 'title' | 'kind' | 'createdAt'>>(items: T[], opts: { q?: string; sort?: ArtifactSort; kind?: Artifact['kind'] | null } = {}): T[] {
  const q = opts.q?.trim() ?? ''
  const out = items.filter((a) => (!opts.kind || a.kind === opts.kind) && (!q || titleMatches(a.title, q)))
  const newest = (a: T, b: T) => b.createdAt.localeCompare(a.createdAt)
  if (opts.sort === 'title') return out.sort((a, b) => a.title.localeCompare(b.title) || newest(a, b))
  return out.sort(opts.sort === 'oldest' ? (a, b) => newest(b, a) : newest)
}
