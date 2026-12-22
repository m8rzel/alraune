// The app's own references to artifacts (optionally to a board of a design). Harnesses get them in the
// tool responses and set them as Markdown links; the UI opens them in the app instead of the browser.

// Internal instead of the visible name: the references stay in messages permanently and survive renames.
export const ARTIFACT_LINK_PREFIX = 'leitstand://artifact/'

const SAFE = /^[A-Za-z0-9_-]{1,80}$/

export function artifactLink(artifactId: string, boardId?: string | null): string {
  return `${ARTIFACT_LINK_PREFIX}${artifactId}${boardId ? `?board=${encodeURIComponent(boardId)}` : ''}`
}

/** Reads a reference; everything else (foreign addresses, broken IDs) → null. */
export function parseArtifactLink(href: string | null | undefined): { artifactId: string; boardId: string | null } | null {
  if (!href || !href.startsWith(ARTIFACT_LINK_PREFIX)) return null
  const rest = href.slice(ARTIFACT_LINK_PREFIX.length)
  const [id, query = ''] = rest.split('?', 2)
  if (!SAFE.test(id)) return null
  const board = new URLSearchParams(query).get('board')
  return { artifactId: id, boardId: board && SAFE.test(board) ? board : null }
}

const P = ARTIFACT_LINK_PREFIX.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
/** IDs of all artifact links in a text (group 1). */
export const ARTIFACT_LINK_ID_RE = new RegExp(`${P}([A-Za-z0-9_-]{1,80})`, 'g')

/** For places without a Markdown view (notification, coordinator note, PR text): [Title](leitstand://artifact/…) → Title. */
export function stripArtifactLinks(text: string): string {
  return text.replace(new RegExp(`\\[([^\\]]*)\\]\\(${P}[^)\\s]*\\)`, 'g'), '$1').replace(new RegExp(`<?${P}[A-Za-z0-9_?=&%-]*>?`, 'g'), '')
}
