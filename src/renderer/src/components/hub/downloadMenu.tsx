// One "Download" menu item with all formats – the same in artifact page, library and design view
import { Box, Download, FileArchive, FileCode2, FileImage, FileText, FolderDown, File as FileIcon } from 'lucide-react'
import { downloadOptions, type DownloadFormat } from '@shared/download'
import type { Artifact } from '@shared/types'
import type { MenuEntry } from '../Menu'
import { friendlyError, invoke } from '../../lib/api'
import { toast } from '../../lib/toast'
import { t } from '@shared/i18n'

const ICON: Record<DownloadFormat, React.ReactNode> = {
  html: <FileCode2 size={14} />,
  zip: <FileArchive size={14} />,
  pdf: <FileText size={14} />,
  png: <FileImage size={14} />,
  png2x: <FileImage size={14} />,
  md: <FileText size={14} />,
  original: <FileIcon size={14} />,
  step: <Box size={14} />,
  stl: <Box size={14} />,
  '3mf': <Box size={14} />
}

export async function downloadArtifact(id: string, format: DownloadFormat | null, opts: { version?: number; toProjectFolder?: boolean } = {}): Promise<void> {
  if (format && ['pdf', 'png', 'png2x', 'step', 'stl', '3mf'].includes(format)) toast.info(t('Preparing …'))
  try {
    const path = await invoke('hub.artifacts.download', id, format, opts)
    if (path) toast.success(opts.toProjectFolder ? t('Saved to the project folder: Exporte/{file}', { file: path.split('/').pop() }) : t('Downloaded'))
  } catch (e) {
    toast.error(friendlyError(e))
  }
}

/** Menu item with a submenu; null if there is nothing to download (links). */
export function downloadMenuEntry(a: { id: string; kind: Artifact['kind']; isDesign?: boolean; isModel?: boolean }, version?: number, iconSize = 14): MenuEntry | null {
  const opts = downloadOptions(a.kind, !!a.isDesign, !!a.isModel)
  if (!opts.length) return null
  const hasZip = opts.some((o) => o.format === 'zip')
  return {
    id: 'download',
    label: t('Download'),
    icon: <Download size={iconSize} />,
    submenu: [
      ...opts.map(
        (o): MenuEntry => ({
          id: `dl-${o.format}`,
          label: o.label,
          description: o.description,
          icon: ICON[o.format],
          disabled: o.format === 'original' && version !== undefined ? t('Only from the current version') : undefined,
          onSelect: () => void downloadArtifact(a.id, o.format, { version })
        })
      ),
      { kind: 'separator' },
      {
        id: 'dl-folder',
        label: t('Save to project folder'),
        description: a.isModel ? t('As a STEP file in the “Exporte” folder') : hasZip ? t('Everything as a ZIP in the “Exporte” folder') : t('The original file in the “Exporte” folder'),
        disabled: !hasZip && !a.isModel && version !== undefined ? t('Only from the current version') : undefined,
        icon: <FolderDown size={14} />,
        onSelect: () => void downloadArtifact(a.id, null, { version, toProjectFolder: true })
      }
    ]
  }
}
