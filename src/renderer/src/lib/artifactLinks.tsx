// Verweise auf Artefakte im Verlauf: Artefakt-Links aus Antworten und genannte Titel öffnen das Artefakt in der App.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ARTIFACT_LINK_ID_RE, ARTIFACT_LINK_PREFIX, artifactLink } from '@shared/artifact-links'
import { useOpenContent } from './contentTabs'
import { invoke } from './api'
import { useStore } from './store'
import { toast } from './toast'
import { t } from '@shared/i18n'

export interface ArtifactLinkApi {
  /** Öffnet das Artefakt (rechts im Inhalts-Panel; aus einem anderen Projekt in der Bibliothek), optional ein Board. */
  open: (artifactId: string, boardId?: string | null) => void
  /** Titel der Artefakte dieses Projekts – genannte Titel im Antworttext werden klickbar. */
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
        // Nicht (mehr) in diesem Projekt → Bibliothek zeigt es, egal wo es jetzt liegt
        if (a && openContent({ kind: 'artifact', artifactId, title: a.title, boardId: boardId ?? undefined, boardNonce: boardId ? Date.now() : undefined })) return
        // Nur in die Bibliothek wechseln, wenn es das Artefakt noch gibt – sonst ruhig Bescheid geben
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

// ---------- Titel im Text verlinken (remark) ----------

type MdNode = { type: string; value?: string; url?: string; children?: MdNode[] }
/** In diesen Knoten wird nichts verlinkt (Code, bestehende Links, Bilder). */
const SKIP = new Set(['link', 'linkReference', 'inlineCode', 'code', 'image', 'imageReference', 'html', 'definition'])
const MIN_TITLE = 4

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * remark-Plugin: Nennt der Text den Titel eines Artefakts, wird die erste Nennung je Titel ein Verweis.
 * Nur ganze Wörter, längere Titel zuerst (damit „Login neu“ vor „Login“ greift).
 */
export function remarkArtifactTitles(options: { titles: { id: string; title: string; boardId?: string }[] }) {
  // Board-Namen kommen nur aus verlinkten Designs (ab 4 Zeichen); Artefakt-Titel erst ab 8 Zeichen oder zwei Wörtern,
  // damit allgemeine Titel wie „Konzept“ nicht jedes gleichlautende Wort klickbar machen
  const linkable = (t: { title: string; boardId?: string }) => {
    const x = t.title.trim()
    return t.boardId ? x.length >= MIN_TITLE : x.length >= 8 || (/\s/.test(x) && x.length >= MIN_TITLE)
  }
  const titles = options.titles.filter(linkable).sort((a, b) => b.title.length - a.title.length)
  return (tree: MdNode) => {
    if (!titles.length) return
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${titles.map((t) => escapeRe(t.title.trim())).join('|')})(?![\\p{L}\\p{N}])`, 'u')
    const used = new Set<string>()
    // Schon per Artefakt-Link verlinkte Artefakte nicht ein zweites Mal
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
              // schon verlinkt: Text bis hinter die Nennung übernehmen und weitersuchen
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
 * Boards der Designs, auf die ein Text verweist (Artefakt-Links): ihre Namen dürfen zum Board springen – nur wenn der
 * Name unter diesen Designs eindeutig ist und mindestens vier Zeichen hat („Login“ ja, „Bar“ nein).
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
