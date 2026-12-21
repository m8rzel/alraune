// Herunterladen: welche Formate es je Artefakt-Art gibt (eine Liste für Menüs, IPC und das Harness-Werkzeug)
import type { Artifact } from './types'
import { t } from './i18n'

export type DownloadFormat = 'html' | 'zip' | 'pdf' | 'png' | 'png2x' | 'md' | 'original'

export interface DownloadOption {
  format: DownloadFormat
  label: string
  description: string
  ext: string
}

export const DOWNLOAD_FORMATS: readonly DownloadFormat[] = ['html', 'zip', 'pdf', 'png', 'png2x', 'md', 'original']

export function downloadOptions(kind: Artifact['kind'], isDesign: boolean): DownloadOption[] {
  if (isDesign)
    return [
      { format: 'html', label: t('HTML file'), description: t('One file with all boards, arrow keys to page'), ext: 'html' },
      { format: 'zip', label: t('ZIP with everything'), description: t('Source files, images, index.html and README'), ext: 'zip' },
      { format: 'pdf', label: 'PDF', description: t('One board per page'), ext: 'pdf' },
      { format: 'png', label: 'PNG (1×)', description: t('Each board as an image at original size, together in a ZIP'), ext: 'zip' },
      { format: 'png2x', label: 'PNG (2×)', description: t('Double resolution, sharp on Retina displays'), ext: 'zip' }
    ]
  if (kind === 'html')
    return [
      { format: 'html', label: t('HTML file'), description: t('One file, own images and styles embedded'), ext: 'html' },
      { format: 'zip', label: t('ZIP with everything'), description: t('Page with all files and README'), ext: 'zip' },
      { format: 'pdf', label: 'PDF', description: t('The page for printing'), ext: 'pdf' },
      { format: 'png', label: 'PNG (1×)', description: t('The whole page as an image, 1280 px wide'), ext: 'png' },
      { format: 'png2x', label: 'PNG (2×)', description: t('Double resolution, 2560 px wide'), ext: 'png' }
    ]
  if (kind === 'markdown')
    return [
      { format: 'md', label: 'Markdown', description: t('The source text'), ext: 'md' },
      { format: 'html', label: t('HTML file'), description: t('Typeset, one file'), ext: 'html' },
      { format: 'pdf', label: 'PDF', description: t('For printing or sending'), ext: 'pdf' },
      { format: 'zip', label: t('ZIP with everything'), description: t('Markdown, HTML and README'), ext: 'zip' }
    ]
  if (kind === 'link') return []
  return [{ format: 'original', label: t('Original file'), description: t('As it was stored'), ext: '' }]
}
