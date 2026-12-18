// Konrad-eigene Verweise auf Artefakte (optional auf ein Board eines Designs). Harnesses bekommen sie in den
// Werkzeug-Antworten und setzen sie als Markdown-Link; die Oberfläche öffnet sie in der App statt im Browser.

// Intern statt mit dem sichtbaren Namen: Die Verweise stehen dauerhaft in Nachrichten und überleben Umbenennungen.
export const ARTIFACT_LINK_PREFIX = 'leitstand://artifact/'

const SAFE = /^[A-Za-z0-9_-]{1,80}$/

export function artifactLink(artifactId: string, boardId?: string | null): string {
  return `${ARTIFACT_LINK_PREFIX}${artifactId}${boardId ? `?board=${encodeURIComponent(boardId)}` : ''}`
}

/** Liest einen Verweis; alles andere (fremde Adressen, kaputte Kennungen) → null. */
export function parseArtifactLink(href: string | null | undefined): { artifactId: string; boardId: string | null } | null {
  if (!href || !href.startsWith(ARTIFACT_LINK_PREFIX)) return null
  const rest = href.slice(ARTIFACT_LINK_PREFIX.length)
  const [id, query = ''] = rest.split('?', 2)
  if (!SAFE.test(id)) return null
  const board = new URLSearchParams(query).get('board')
  return { artifactId: id, boardId: board && SAFE.test(board) ? board : null }
}

const P = ARTIFACT_LINK_PREFIX.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
/** Kennungen aller Artefakt-Links eines Textes (Gruppe 1). */
export const ARTIFACT_LINK_ID_RE = new RegExp(`${P}([A-Za-z0-9_-]{1,80})`, 'g')

/** Für Stellen ohne Markdown-Ansicht (Mitteilung, Koordinator-Notiz, PR-Text): [Titel](leitstand://artifact/…) → Titel. */
export function stripArtifactLinks(text: string): string {
  return text.replace(new RegExp(`\\[([^\\]]*)\\]\\(${P}[^)\\s]*\\)`, 'g'), '$1').replace(new RegExp(`<?${P}[A-Za-z0-9_?=&%-]*>?`, 'g'), '')
}
