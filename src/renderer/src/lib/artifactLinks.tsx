// References to artifacts in the history: artifact links from replies and mentioned titles open the artifact in the app.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ARTIFACT_LINK_ID_RE, ARTIFACT_LINK_PREFIX, artifactLink } from '@shared/artifact-links'
import { useOpenContent } from './contentTabs'
import { invoke } from './api'
import { useStore } from './store'
import { toast } from './toast'
import { t } from '@shared/i18n'

export interface ArtifactLinkApi {
  /** Opens the artifact (on the right in the content panel; from another project in the library), optionally a board. */
  open: (artifactId: string, boardId?: string | null) => void
  /** Titles of this project's artifacts – mentioned titles in the reply text become clickable. */
  titles: { id: string; title: string }[]
}

const Ctx = createContext<ArtifactLinkApi | null>(null)

export function useArtifactLinks(): ArtifactLinkApi | null {
  return useContext(Ctx)
}

export function ArtifactLinkProvider({ projectArtifacts, children }: { projectArtifacts: { id: string; title: string }[]; children: ReactNode }) {
  const openContent = useOpenContent()
  const store = useStore()
  const key = projectArtifacts.map((a) => a.id + '\u0000' + a.title).join('\u0001')
  const api = useMemo<ArtifactLinkApi>(
    () => ({
      open: (artifactId, boardId) => {
        const a = projectArtifacts.find((x) => x.id === artifactId)
        // Not (or no longer) in this project → the library shows it, wherever it lives now
        if (a && openContent({ kind: 'artifact', artifactId, title: a.title, boardId: boardId ?? undefined, boardNonce: boardId ? Date.now() : undefined })) return
        // Only switch to the library if the artifact still exists – otherwise just let the user know quietly
        void invoke('hub.artifacts.card', artifactId)
          .then((info) => (info ? store.openArtifact(artifactId) : toast.info(t('This artifact no longer exists.'))))
          .catch(() => toast.info(t('This artifact no longer exists.')))
      },
      titles: projectArtifacts.map((a) => ({ id: a.id, title: a.title }))
    }),
    [key] // eslint-disable-line react-hooks/exhaustive-deps
  )
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}

// ---------- Link titles in the text (remark) ----------

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] }
/** Nothing gets linked inside these nodes (code, existing links, images). */
const SKIP = new Set(['link', 'linkReference', 'inlineCode', 'code', 'image', 'imageReference', 'html', 'definition'])
const MIN_TITLE = 4

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * remark plugin: if the text mentions the title of an artifact, the first mention per title becomes a reference.
 * Whole words only, longer titles first (so that "Login neu" matches before "Login").
 */
export function remarkArtifactTitles(options: { titles: { id: string; title: string; boardId?: string }[] }) {
  // Board names only come from linked designs (4+ characters); artifact titles only from 8 characters or two words,
  // so that generic titles like "Konzept" don't make every word with the same spelling clickable
  const linkable = (t: { title: string; boardId?: string }) => {
    const x = t.title.trim()
    return t.boardId ? x.length >= MIN_TITLE : x.length >= 8 || (/\s/.test(x) && x.length >= MIN_TITLE)
  }
  const titles = options.titles.filter(linkable).sort((a, b) => b.title.length - a.title.length)
  return (tree: MdNode) => {
    if (!titles.length) return
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${titles.map((t) => escapeRe(t.title.trim())).join('|')})(?![\\p{L}\\p{N}])`, 'u')
    const used = new Set<string>()
    // Artifacts already linked via an artifact link are not linked a second time
    const walkLinks = (n: MdNode) => {
      if (n.type === 'link' && n.url?.startsWith(ARTIFACT_LINK_PREFIX)) used.add(n.url.slice(ARTIFACT_LINK_PREFIX.length).split('?')[0])
      n.children?.forEach(walkLinks)
    }
    walkLinks(tree)
    const visit = (n: MdNode) => {
      if (!n.children || SKIP.has(n.type)) return
      const out: MdNode[] = []
      for (const c of n.children) {
        if (c.type !== 'text' || !c.value) {
          visit(c)
          out.push(c)
          continue
        }
        let rest = c.value
        for (;;) {
          const m = re.exec(rest)
          const hit = m && titles.find((t) => t.title.trim() === m[1])
          const key = hit ? (hit.boardId ? `${hit.id}#${hit.boardId}` : hit.id) : ''
          if (!m || !hit || used.has(key)) {
            if (m && hit && used.has(key)) {
              // already linked: take the text up to past the mention and keep searching
              out.push({ type: 'text', value: rest.slice(0, m.index + m[1].length) })
              rest = rest.slice(m.index + m[1].length)
              continue
            }
            out.push({ type: 'text', value: rest })
            break
          }
          used.add(key)
          if (m.index > 0) out.push({ type: 'text', value: rest.slice(0, m.index) })
          out.push({ type: 'link', url: artifactLink(hit.id, hit.boardId), children: [{ type: 'text', value: m[1] }] })
          rest = rest.slice(m.index + m[1].length)
        }
      }
      n.children = out.filter((x) => x.type !== 'text' || x.value)
    }
    visit(tree)
  }
}

/**
 * Boards of the designs a text refers to (artifact links): their names may jump to the board – only if the
 * name is unique among these designs and has at least four characters ("Login" yes, "Bar" no).
 */
export function useLinkedBoards(text: string, enabled: boolean): { id: string; title: string; boardId: string }[] {
  const ids = useMemo(() => {
    if (!enabled) return []
    const out = new Set<string>()
    for (const m of text.matchAll(ARTIFACT_LINK_ID_RE)) out.add(m[1])
    return [...out].slice(0, 5)
  }, [text, enabled])
  const [boards, setBoards] = useState<{ id: string; title: string; boardId: string }[]>([])
  const key = ids.join(',')
  useEffect(() => {
    if (!ids.length) return setBoards([])
    let alive = true
    Promise.all(ids.map((id) => invoke('hub.artifacts.card', id).catch(() => null))).then((infos) => {
      if (!alive) return
      const all = infos.flatMap((a) => (a?.isDesign ? a.boards.map((b) => ({ id: a.id, title: b.name, boardId: b.id })) : []))
      const count = new Map<string, number>()
      for (const b of all) count.set(b.title.trim().toLowerCase(), (count.get(b.title.trim().toLowerCase()) ?? 0) + 1)
      setBoards(all.filter((b) => count.get(b.title.trim().toLowerCase()) === 1))
    })
    return () => {
      alive = false
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return boards
}
