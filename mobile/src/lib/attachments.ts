// Attachments to messages as on the desktop (src/shared/attachments.ts): paths on the Mac travel as a text block at the end of the
// message; the UI splits it off again and shows tiles instead of raw text.
import { ATTACHMENTS_HEADER } from '@/api/contract'

const IMAGE_MARK = ' (Bild)'
const CONTEXT_RE = /\n\n---\nKontext aus „([^“\n]*)“:\n\n/
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|svg|bmp|tiff?)$/i

/** Placeholder when only attachments are sent (as on the desktop). */
export const ONLY_ATTACHMENTS_TEXT = 'Siehe Anhänge.'

export interface FileAttachment {
  kind: 'file' | 'image'
  path: string
  /** Display name; if not given, the file name from the path. */
  name?: string
}

export interface ContextAttachment {
  kind: 'doc'
  label: string
  content: string
}

export type MessageAttachment = FileAttachment | ContextAttachment

export const isImagePath = (p: string): boolean => IMAGE_EXT.test(p)
export const fileName = (p: string): string => p.split('/').pop() || p

/** Appends file attachments as a path list; " (Bild)" only for images. */
export function joinAttachments(text: string, files: FileAttachment[]): string {
  if (!files.length) return text
  return `${text}\n\n${ATTACHMENTS_HEADER}\n` + files.map((a) => `- ${a.path}${a.kind === 'image' ? IMAGE_MARK : ''}`).join('\n')
}

/** Separates visible text and attachments. Only recognizes the block at the end, as joinAttachments writes it. */
export function splitAttachments(content: string): { text: string; attachments: MessageAttachment[] } {
  let rest = content
  const docs: ContextAttachment[] = []
  const firstCtx = rest.search(CONTEXT_RE)
  if (firstCtx >= 0) {
    const tail = rest.slice(firstCtx)
    rest = rest.slice(0, firstCtx)
    const parts = tail.split(CONTEXT_RE)
    for (let i = 1; i < parts.length; i += 2) docs.push({ kind: 'doc', label: parts[i], content: parts[i + 1] ?? '' })
  }
  const files: FileAttachment[] = []
  const at = rest.lastIndexOf(`\n\n${ATTACHMENTS_HEADER}\n`)
  const atStart = rest.startsWith(`${ATTACHMENTS_HEADER}\n`)
  if (at >= 0 || atStart) {
    const block = rest.slice(atStart && at < 0 ? ATTACHMENTS_HEADER.length + 1 : at + ATTACHMENTS_HEADER.length + 3)
    const lines = block.split('\n')
    if (lines.length && lines.every((l) => l.startsWith('- /') || l.trim() === '')) {
      for (const l of lines) {
        if (!l.trim()) continue
        let p = l.slice(2)
        const image = p.endsWith(IMAGE_MARK)
        if (image) p = p.slice(0, -IMAGE_MARK.length)
        files.push({ kind: image || isImagePath(p) ? 'image' : 'file', path: p })
      }
      rest = atStart && at < 0 ? '' : rest.slice(0, at)
    }
  }
  const text = rest.trim() === ONLY_ATTACHMENTS_TEXT && (files.length || docs.length) ? '' : rest
  return { text, attachments: [...files, ...docs] }
}
