// Herunterladen: welche Formate es je Artefakt-Art gibt (eine Liste für Menüs, IPC und das Harness-Werkzeug)
import type { Artifact } from './types'

export type DownloadFormat = 'html' | 'zip' | 'pdf' | 'png' | 'md' | 'original'

export interface DownloadOption {
  format: DownloadFormat
  label: string
  description: string
  ext: string
}

export const DOWNLOAD_FORMATS: readonly DownloadFormat[] = ['html', 'zip', 'pdf', 'png', 'md', 'original']

export function downloadOptions(kind: Artifact['kind'], isDesign: boolean): DownloadOption[] {
  if (isDesign)
    return [
      { format: 'html', label: 'HTML-Datei', description: 'Eine Datei mit allen Boards, Pfeiltasten blättern', ext: 'html' },
      { format: 'zip', label: 'ZIP mit allem', description: 'Quelldateien, Bilder, index.html und README', ext: 'zip' },
      { format: 'pdf', label: 'PDF', description: 'Ein Board je Seite', ext: 'pdf' },
      { format: 'png', label: 'PNG', description: 'Jedes Board als Bild, zusammen in einem ZIP', ext: 'zip' }
    ]
  if (kind === 'html')
    return [
      { format: 'html', label: 'HTML-Datei', description: 'Eine Datei, eigene Bilder und Stile eingebettet', ext: 'html' },
      { format: 'zip', label: 'ZIP mit allem', description: 'Seite mit allen Dateien und README', ext: 'zip' },
      { format: 'pdf', label: 'PDF', description: 'Die Seite zum Drucken', ext: 'pdf' },
      { format: 'png', label: 'PNG', description: 'Die ganze Seite als Bild', ext: 'png' }
    ]
  if (kind === 'markdown')
    return [
      { format: 'md', label: 'Markdown', description: 'Der Quelltext', ext: 'md' },
      { format: 'html', label: 'HTML-Datei', description: 'Fertig gesetzt, eine Datei', ext: 'html' },
      { format: 'pdf', label: 'PDF', description: 'Zum Drucken oder Verschicken', ext: 'pdf' },
      { format: 'zip', label: 'ZIP mit allem', description: 'Markdown, HTML und README', ext: 'zip' }
    ]
  if (kind === 'link') return []
  return [{ format: 'original', label: 'Originaldatei', description: 'So, wie sie abgelegt wurde', ext: '' }]
}
