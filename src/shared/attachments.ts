// Attachments to messages. Transport to the harness stays text (paths or context content at the end of the message),
// so every harness reads them; the UI splits the block off again and shows tiles instead of raw text.
// The format also applies to older messages that are already stored this way.

import { splitTags } from './tags'

export const ATTACHMENTS_HEADER = 'Anhänge (lokale Pfade):'
const IMAGE_MARK = ' (Bild)'
const CONTEXT_RE = /\n\n---\nKontext aus „([^“\n]*)“:\n\n/
// Attachments have no fixed size limit: copying, sync and handover to the harness work via paths or in
// parts (src/main/ipc/attachments.ts, src/main/sync/files.ts). Only the hosted service sets limits per tier.
/** Chunk size in which data without a path (paste, drag from the browser) goes to the main process */
export const ATTACHMENT_DATA_CHUNK = 4 * 1024 * 1024
/** Context documents are sent along truncated to this length. */
export const CONTEXT_LIMIT = 12_000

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

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|svg|bmp|tiff?)$/i
export const isImagePath = (p: string): boolean => IMAGE_EXT.test(p)
export const fileName = (p: string): string => p.split('/').pop() || p

/** Appends attachments as text: paths for files and images (the harness reads them itself), content for context docs. */
export function joinAttachments(text: string, list: MessageAttachment[]): string {
  const files = list.filter((a): a is FileAttachment => a.kind !== 'doc')
  const docs = list.filter((a): a is ContextAttachment => a.kind === 'doc')
  let out = text
  if (files.length) out += `\n\n${ATTACHMENTS_HEADER}\n` + files.map((a) => `- ${a.path}${a.kind === 'image' ? IMAGE_MARK : ''}`).join('\n')
  for (const d of docs) {
    const body = d.content.length > CONTEXT_LIMIT ? d.content.slice(0, CONTEXT_LIMIT) + '\n…(gekürzt)' : d.content
    out += `\n\n---\nKontext aus „${d.label}“:\n\n${body}`
  }
  return out
}

/**
 * Separates visible text and attachments. Only recognizes the block at the end, as joinAttachments writes it;
 * if the heading is in the middle of the text, everything stays text.
 */
export function splitAttachments(content: string): { text: string; attachments: MessageAttachment[] } {
  let rest = content
  const docs: ContextAttachment[] = []
  // Context blocks come after the file block; split them off from front to back
  const firstCtx = rest.search(CONTEXT_RE)
  if (firstCtx >= 0) {
    const tail = rest.slice(firstCtx)
    rest = rest.slice(0, firstCtx)
    const parts = tail.split(CONTEXT_RE) // ['', label1, body1, label2, body2, …]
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
  // Make the placeholder 'Siehe Anhänge.' (only attachments sent) disappear – also after task blocks (pills)
  const visible = splitTags(rest).text
  const text = visible.trim() === 'Siehe Anhänge.' && (files.length || docs.length) ? rest.slice(0, rest.length - visible.length) : rest
  return { text, attachments: [...files, ...docs] }
}

/** Images among the attachments of a task (for harnesses that accept images natively). */
export function imagePathsOf(prompt: string): string[] {
  return splitAttachments(prompt)
    .attachments.filter((a): a is FileAttachment => a.kind === 'image')
    .map((a) => a.path)
}

/** Text without the block of local file paths (attachments stay on the computer); context texts stay in */
export function withoutLocalPaths(content: string): string {
  const { text, attachments } = splitAttachments(content)
  if (!attachments.some((a) => a.kind !== 'doc')) return content
  return joinAttachments(text, attachments.filter((a): a is ContextAttachment => a.kind === 'doc'))
}

/** Characters at which a path in running text ends (whitespace, quotation marks, brackets, punctuation separators) */
const PATH_END = `\\s"'\`<>()\\[\\]{}|,;“”„`
/** Roots of local paths (only these are shortened – "/api/v1/users", regex literals or routes stay as they are) */
const UNIX_ROOTS = '~|\\/(?:Users|home|Volumes|private|var\\/folders|tmp|root|mnt|media|srv|opt)'
const WIN_ROOTS = 'Users|Documents and Settings|ProgramData|Program Files'

const LOCAL_PATH_RES: RegExp[] = [
  // file:// addresses (also file:///C:/…)
  new RegExp(`file:\\/\\/[^${PATH_END}]*\\/([^${PATH_END}/]+)`, 'gi'),
  // Windows: C:\x\datei.txt (also double backslashes as in JSON), C:/Users/x/datei.txt, \\server\freigabe\datei
  new RegExp(`(?:\\b[A-Za-z]:\\\\{1,2}|\\b[A-Za-z]:\\/(?=${WIN_ROOTS})|\\\\{2,4}[^${PATH_END}\\\\/]+\\\\{1,2})(?:[^${PATH_END}\\\\/]+(?:\\\\{1,2}|\\/))*([^${PATH_END}\\\\/]+)`, 'g'),
  // Unix: ~/… or under a known root; not in the middle of a word, a URL ("//") or after "."
  new RegExp(`(?<![A-Za-z0-9.~/-])(?:${UNIX_ROOTS})(?:\\/[^${PATH_END}/]+)*\\/([^${PATH_END}/]+)`, 'g')
]

/** Shorten local paths in the text to the file name (the location is dropped); until a fixed point, so idempotent */
export function neutralizePaths(text: string): string {
  let out = text
  let prev: string
  do {
    prev = out
    for (const re of LOCAL_PATH_RES) out = out.replace(re, (_m, name: string) => name)
  } while (out !== prev)
  return out
}

/**
 * Version of a message for shared spaces (other people): without the attachment block with local paths, tool lines
 * without command lines, and local paths everywhere (Unix, Windows, file://) shortened to the file name. Idempotent – the
 * author signature covers exactly this version. Not covered: paths with spaces (only the part after the last
 * space remains as the name, the location before it may remain).
 */
export function sharedContent(kind: string, content: string): string {
  if (kind === 'tool_use' && content.startsWith('$')) return 'Befehl ausgeführt'
  return neutralizePaths(kind === 'tool_use' ? content : withoutLocalPaths(content))
}
