// Gemeinsames Menü eines Artefakts: Titel-Menü der Artefakt-Seite, „···“ im Inhalts-Panel neben dem Thread.
// Teilen (ganzes Projekt oder nur dieses Stück, ohne Projekt immer einzeln), Lese-Link, Kopieren, Herunterladen,
// Finder, Projekt öffnen, Verschieben, Löschen. Der Lese-Link-Dialog hängt am Aufrufer (dialogs).
import { useState, type ReactNode } from 'react'
import { Copy, FolderInput, FolderKanban, FolderOpen, Link2, Trash2, Users } from 'lucide-react'
import type { HubArtifact } from '@shared/api/hub'
import type { Artifact } from '@shared/types'
import type { MenuEntry } from '../Menu'
import { confirmDialog } from '../controls'
import { ArtifactLinkDialog } from '../share/ArtifactLink'
import { act } from '../../lib/api'
import { pieceOf, useStore } from '../../lib/store'
import { toast } from '../../lib/toast'
import { downloadMenuEntry } from './downloadMenu'

type MenuArtifact = Pick<Artifact, 'id' | 'kind' | 'title' | 'projectId' | 'threadId'> & { isDesign?: boolean }

export function useArtifactMenu(
  artifact: MenuArtifact,
  opts: {
    /** angezeigte Version (Herunterladen) */
    version?: number
    onMoved?: (a: HubArtifact) => void
    onDeleted?: () => void
    onChanged?: () => void
    /** Lese-Link-Dialog von außen gesteuert (Artefakt-Seite: Knopf „Link“ und Menü teilen sich einen) */
    link?: { open: boolean; setOpen: (v: boolean) => void }
  } = {}
): { entries: MenuEntry[]; dialogs: ReactNode } {
  const s = useStore()
  const [linkInside, setLinkInside] = useState(false)
  const linkOpen = opts.link?.open ?? linkInside
  const setLinkOpen = opts.link?.setOpen ?? setLinkInside
  // Einzeln geteiltes Artefakt: gehört zu seiner Stelle (Projekt bzw. „Ohne Projekt“), nicht zur Hülle
  const at = pieceOf(s, artifact.projectId)?.shownIn ?? artifact.projectId
  const project = s.projects.find((p) => p.id === at)
  const others = s.projects.filter((p) => p.id !== at && !p.archived)
  const download = downloadMenuEntry(artifact, opts.version)
  const entries: MenuEntry[] = [
    {
      label: 'Teilen …',
      icon: <Users size={14} />,
      onSelect: () => s.setDialog({ kind: 'share', projectId: artifact.projectId, threadId: artifact.threadId, piece: { kind: 'artifact', itemId: artifact.id, title: artifact.title } })
    },
    ...(artifact.kind !== 'link' ? [{ label: 'Lese-Link kopieren …', description: 'Nur dieses Artefakt, ohne Konto lesbar', icon: <Link2 size={14} />, onSelect: () => setLinkOpen(true) }] : []),
    {
      label: artifact.kind === 'link' ? 'Link kopieren' : 'Inhalt kopieren',
      icon: <Copy size={14} />,
      onSelect: async () => {
        const kind = await act('hub.artifacts.copy', artifact.id)
        if (kind) toast.success(kind === 'image' ? 'Bild kopiert' : kind === 'link' ? 'Link kopiert' : 'Inhalt kopiert')
      }
    },
    ...(download ? [download] : []),
    {
      label: 'Im Finder zeigen',
      icon: <FolderOpen size={14} />,
      disabled: artifact.kind === 'link' ? 'Links liegen nicht als Datei vor' : undefined,
      onSelect: () => void act('hub.artifacts.reveal', artifact.id)
    },
    ...(project ? [{ label: `Im Projekt „${project.name}“ öffnen`, icon: <FolderKanban size={14} />, onSelect: () => s.openProject(project.id) }] : []),
    {
      label: 'In Projekt verschieben',
      icon: <FolderInput size={14} />,
      disabled: others.length ? undefined : 'Kein anderes Projekt',
      submenu: others.map((p) => ({
        label: p.name,
        onSelect: async () => {
          const moved = await act('hub.artifacts.move', artifact.id, p.id)
          if (!moved) return
          opts.onMoved?.(moved)
          opts.onChanged?.()
          toast.success(`Nach „${p.name}“ verschoben`)
        }
      }))
    },
    { kind: 'separator' },
    {
      label: 'Löschen …',
      icon: <Trash2 size={14} />,
      danger: true,
      onSelect: async () => {
        if (!(await confirmDialog(`„${artifact.title}“ mit allen Versionen und Kommentaren löschen? Das lässt sich nicht rückgängig machen.`, { title: 'Artefakt löschen', confirmLabel: 'Löschen', danger: true }))) return
        const r = await act('hub.artifacts.delete', artifact.id)
        if (r === undefined) return
        opts.onChanged?.()
        toast.success('Gelöscht')
        opts.onDeleted?.()
      }
    }
  ]
  const dialogs =
    linkOpen && artifact.kind !== 'link' ? (
      <ArtifactLinkDialog projectId={artifact.projectId} target={{ kind: 'artifact', id: artifact.id }} title={artifact.title} onClose={() => setLinkOpen(false)} />
    ) : null
  return { entries, dialogs }
}
