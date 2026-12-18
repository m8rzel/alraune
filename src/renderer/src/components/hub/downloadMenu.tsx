// Ein Menüpunkt „Herunterladen“ mit allen Formaten – derselbe in Artefaktseite, Bibliothek und Design-Ansicht
import { Download, FileArchive, FileCode2, FileImage, FileText, FolderDown, File as FileIcon } from 'lucide-react'
import { downloadOptions, type DownloadFormat } from '@shared/download'
import type { Artifact } from '@shared/types'
import type { MenuEntry } from '../Menu'
import { friendlyError, invoke } from '../../lib/api'
import { toast } from '../../lib/toast'

const ICON: Record<DownloadFormat, React.ReactNode> = {
  html: <FileCode2 size={14} />,
  zip: <FileArchive size={14} />,
  pdf: <FileText size={14} />,
  png: <FileImage size={14} />,
  png2x: <FileImage size={14} />,
  md: <FileText size={14} />,
  original: <FileIcon size={14} />
}

export async function downloadArtifact(id: string, format: DownloadFormat | null, opts: { version?: number; toProjectFolder?: boolean } = {}): Promise<void> {
  if (format === 'pdf' || format === 'png' || format === 'png2x') toast.info('Wird vorbereitet …')
  try {
    const path = await invoke('hub.artifacts.download', id, format, opts)
    if (path) toast.success(opts.toProjectFolder ? `Im Projektordner abgelegt: Exporte/${path.split('/').pop()}` : 'Heruntergeladen')
  } catch (e) {
    toast.error(friendlyError(e))
  }
}

/** Menüpunkt mit Untermenü; null, wenn es nichts herunterzuladen gibt (Links). */
export function downloadMenuEntry(a: { id: string; kind: Artifact['kind']; isDesign?: boolean }, version?: number, iconSize = 14): MenuEntry | null {
  const opts = downloadOptions(a.kind, !!a.isDesign)
  if (!opts.length) return null
  const hasZip = opts.some((o) => o.format === 'zip')
  return {
    id: 'download',
    label: 'Herunterladen',
    icon: <Download size={iconSize} />,
    submenu: [
      ...opts.map(
        (o): MenuEntry => ({
          id: `dl-${o.format}`,
          label: o.label,
          description: o.description,
          icon: ICON[o.format],
          disabled: o.format === 'original' && version !== undefined ? 'Nur von der aktuellen Version' : undefined,
          onSelect: () => void downloadArtifact(a.id, o.format, { version })
        })
      ),
      { kind: 'separator' },
      {
        id: 'dl-folder',
        label: 'In den Projektordner legen',
        description: hasZip ? 'Als ZIP mit allem in den Ordner „Exporte“' : 'Die Originaldatei in den Ordner „Exporte“',
        disabled: !hasZip && version !== undefined ? 'Nur von der aktuellen Version' : undefined,
        icon: <FolderDown size={14} />,
        onSelect: () => void downloadArtifact(a.id, null, { version, toProjectFolder: true })
      }
    ]
  }
}
