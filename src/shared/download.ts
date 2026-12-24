// Downloading: which formats exist per artifact kind (one list for menus, IPC and the harness tool)
import type { Artifact } from './types'
import { t } from './i18n'

export type DownloadFormat = 'html' | 'zip' | 'pdf' | 'png' | 'png2x' | 'md' | 'original' | 'step' | 'stl' | '3mf'

export interface DownloadOption {
  format: DownloadFormat
  label: string
  description: string
  ext: string
}

export const DOWNLOAD_FORMATS: readonly DownloadFormat[] = ['html', 'zip', 'pdf', 'png', 'png2x', 'md', 'original', 'step', 'stl', '3mf']

export function downloadOptions(kind: Artifact['kind'], isDesign: boolean, isModel = false): DownloadOption[] {
  if (isModel)
    return [
      { format: 'step', label: 'STEP', description: t('Exact shape for CAD programs and workshops'), ext: 'step' },
      { format: '3mf', label: '3MF', description: t('For 3D printing, with parts and colors'), ext: '3mf' },
      { format: 'stl', label: 'STL', description: t('For 3D printing, all parts in one mesh'), ext: 'stl' },
      { format: 'pdf', label: t('Drawing (PDF)'), description: t('Technical drawing in A3, with the building instructions if there are any'), ext: 'pdf' },
      { format: 'png', label: t('Picture (PNG)'), description: t('Four views of the model'), ext: 'png' },
      { format: 'html', label: t('HTML file'), description: t('3D view that opens in any browser'), ext: 'html' }
    ]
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
