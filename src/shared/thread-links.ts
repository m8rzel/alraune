// The app's own references to threads. Stored messages keep the plain thread title (readable on the phone, when copied
// and in notifications); the project chat turns mentioned titles into these links only for display.
export const THREAD_LINK_PREFIX = 'leitstand://thread/'

const SAFE = /^[A-Za-z0-9_-]{1,80}$/

export const threadLink = (threadId: string): string => `${THREAD_LINK_PREFIX}${threadId}`

/** Reads a reference; everything else (foreign addresses, broken IDs) → null. */
export function parseThreadLink(href: string | null | undefined): string | null {
  if (!href?.startsWith(THREAD_LINK_PREFIX)) return null
  const id = href.slice(THREAD_LINK_PREFIX.length)
  return SAFE.test(id) ? id : null
}

export interface ThreadRef {
  id: string
  title: string
}

/** Threads a coordinator message names itself (meta.threadIds/threadTitles: the titles at the time of writing). */
export function threadRefsOf(meta: Record<string, unknown> | null | undefined): ThreadRef[] {
  const ids = Array.isArray(meta?.threadIds) ? meta.threadIds : []
  const titles = Array.isArray(meta?.threadTitles) ? meta.threadTitles : []
  return ids.flatMap((id, i) => (typeof id === 'string' && typeof titles[i] === 'string' && titles[i] ? [{ id, title: titles[i] as string }] : []))
}

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] }
/** Nothing gets linked inside these nodes (code, existing links, images). */
const SKIP = new Set(['link', 'linkReference', 'inlineCode', 'code', 'image', 'imageReference', 'html', 'definition'])

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * remark plugin: mentioned thread titles become links. Whole words only, longer titles first. Short one-word titles
 * ("Logo") only count in quotation marks or as the start of a line ("Logo: …"), otherwise every such word would be a link.
 */
export function remarkThreadTitles(options: { threads: ThreadRef[] }) {
  const byTitle = new Map<string, string>()
  for (const x of options.threads) {
    const title = x.title.trim()
    if (title && !byTitle.has(title)) byTitle.set(title, x.id)
  }
  const titles = [...byTitle.keys()].sort((a, b) => b.length - a.length)
  const alternatives = titles.map((title) => {
    const e = escapeRe(title)
    const distinct = title.length >= 8 || (/\s/.test(title) && title.length >= 4)
    return distinct ? e : `(?<=[„“"«»‚‘'])${e}(?=[“”"«»‘’'])|(?<=^\\s*)${e}(?=:|\\s*$)`
  })
  const re = titles.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`, 'gu') : null
  return (tree: MdNode) => {
    if (!re) return
    const visit = (n: MdNode) => {
      if (!n.children || SKIP.has(n.type)) return
      n.children = n.children.flatMap((c) => {
        if (c.type !== 'text' || !c.value) {
          visit(c)
          return [c]
        }
        const out: MdNode[] = []
        let at = 0
        for (const m of c.value.matchAll(re)) {
          if (m.index > at) out.push({ type: 'text', value: c.value.slice(at, m.index) })
          out.push({ type: 'link', url: threadLink(byTitle.get(m[0])!), children: [{ type: 'text', value: m[0] }] })
          at = m.index + m[0].length
        }
        if (!out.length) return [c]
        if (at < c.value.length) out.push({ type: 'text', value: c.value.slice(at) })
        return out
      })
    }
    visit(tree)
  }
}
