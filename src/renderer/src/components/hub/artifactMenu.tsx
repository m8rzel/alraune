// Shared menu of an artifact: title menu of the artifact page, "···" in the content panel next to the thread.
// Share (whole project or only this piece, always individually without a project), read link, copy, download,
// Finder, open project, move, delete. The read link dialog is attached to the caller (dialogs).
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
import { t } from '@shared/i18n'

type MenuArtifact = Pick<Artifact, 'id' | 'kind' | 'title' | 'projectId' | 'threadId'> & { isDesign?: boolean; isModel?: boolean }

export function useArtifactMenu(
  artifact: MenuArtifact,
  opts: {
    /** displayed version (download) */
    version?: number
    onMoved?: (a: HubArtifact) => void
    onDeleted?: () => void
    onChanged?: () => void
    /** Read link dialog controlled from outside (artifact page: the "Link" button and the menu share one) */
    link?: { open: boolean; setOpen: (v: boolean) => void }
  } = {}
): { entries: MenuEntry[]; dialogs: ReactNode } {
  const s = useStore()
  const [linkInside, setLinkInside] = useState(false)
  const linkOpen = opts.link?.open ?? linkInside
  const setLinkOpen = opts.link?.setOpen ?? setLinkInside
  // Individually shared artifact: belongs to its location (project or "Ohne Projekt"), not to the shell
  const at = pieceOf(s, artifact.projectId)?.shownIn ?? artifact.projectId
  const project = s.projects.find((p) => p.id === at)
  const others = s.projects.filter((p) => p.id !== at && !p.archived)
  const download = downloadMenuEntry(artifact, opts.version)
  const entries: MenuEntry[] = [
    {
      label: t('Share …'),
      icon: <Users size={14} />,
      onSelect: () => s.setDialog({ kind: 'share', projectId: artifact.projectId, threadId: artifact.threadId, piece: { kind: 'artifact', itemId: artifact.id, title: artifact.title } })
    },
    ...(artifact.kind !== 'link' ? [{ label: t('Copy read link …'), description: t('Only this artifact, readable without an account'), icon: <Link2 size={14} />, onSelect: () => setLinkOpen(true) }] : []),
    {
      label: artifact.kind === 'link' ? t('Copy link') : t('Copy content'),
      icon: <Copy size={14} />,
      onSelect: async () => {
        const kind = await act('hub.artifacts.copy', artifact.id)
        if (kind) toast.success(kind === 'image' ? t('Image copied') : kind === 'link' ? t('Link copied') : t('Content copied'))
      }
    },
    ...(download ? [download] : []),
    {
      label: t('Show in Finder'),
      icon: <FolderOpen size={14} />,
      disabled: artifact.kind === 'link' ? t('Links are not stored as files') : undefined,
      onSelect: () => void act('hub.artifacts.reveal', artifact.id)
    },
    ...(project ? [{ label: t('Open in project “{name}”', { name: project.name }), icon: <FolderKanban size={14} />, onSelect: () => s.openProject(project.id) }] : []),
    {
      label: t('Move to project'),
      icon: <FolderInput size={14} />,
      disabled: others.length ? undefined : t('No other project', undefined, 'move'),
      submenu: others.map((p) => ({
        label: p.name,
        onSelect: async () => {
          const moved = await act('hub.artifacts.move', artifact.id, p.id)
          if (!moved) return
          opts.onMoved?.(moved)
          opts.onChanged?.()
          toast.success(t('Moved to “{name}”', { name: p.name }))
        }
      }))
    },
    { kind: 'separator' },
    {
      label: t('Delete …'),
      icon: <Trash2 size={14} />,
      danger: true,
      onSelect: async () => {
        if (!(await confirmDialog(t('Delete “{title}” with all versions and comments? This can’t be undone.', { title: artifact.title }), { title: t('Delete artifact'), confirmLabel: t('Delete'), danger: true }))) return
        const r = await act('hub.artifacts.delete', artifact.id)
        if (r === undefined) return
        opts.onChanged?.()
        toast.success(t('Deleted'))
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
