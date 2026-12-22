// Done/error notices of a thread (project chat, system notification): calm sentences without bold in the middle.
// The thread title often comes from a model and may contain Markdown ("Revise the **start page**") – here it
// becomes plain text and is put in quotation marks.
import { t as tr } from './i18n'

/** Remove Markdown from a line (bold, italic, code, links, heading/quote markers), collapse whitespace */
export function plainInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[^\p{L}\p{N}*])[*_]([^*_\n]+?)[*_](?=[^\p{L}\p{N}*]|$)/gu, '$1$2')
    // leftover, unclosed markers
    .replace(/\*{1,3}|~~/g, '')
    .replace(/^\s*(#{1,6}|>)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Thread title as plain text (empty → "Thread"); quotation marks at the edges are dropped because the sentence adds its own */
export function plainTitle(title: string): string {
  const t = plainInline(title).replace(/^[„"“'‚‘»«]+|[“"”'‘’«»]+$/g, '').trim()
  return t || 'Thread'
}

/** Clean up a title for display only (old titles with **Markdown** stay stored as they are) */
export function displayTitle(title: string): string {
  return plainInline(title).trim() || title
}

/** Head line of the done notice: "Revise start page" is done. */
export function finishedHead(title: string): string {
  return tr('“{title}” is done.', { title: plainTitle(title) })
}

/** Head of the error notice (the reason follows after the colon) */
export function failedHead(title: string): string {
  return tr('“{title}” failed:', { title: plainTitle(title) })
}

// Old notices (stored before this change): **Titel** ist fertig. / **Titel** ist fehlgeschlagen:
const LEGACY_HEAD = /^\*\*(.+?)\*\* ist (fertig\.|fehlgeschlagen:)/
// German („…“ ist fertig.) and English (“…” is done.) heads
const HEAD = /^(?:\*\*.+?\*\*|„[^\n]*?“|“[^\n]*?”) (?:ist fertig|is done)\.\s*/

/** Text of a done notice without the head line (old and new form) */
export function stripFinishedHead(content: string): string {
  return content.replace(HEAD, '').trim()
}

/** Bring a stored notice into the calm form (old notices with bold in the sentence) */
export function calmNotice(content: string): string {
  const m = LEGACY_HEAD.exec(content)
  if (!m) return content
  const head = m[2] === 'fertig.' ? finishedHead(m[1]) : failedHead(m[1])
  return head + content.slice(m[0].length)
}

/**
 * Remove internal IDs (thr_…, prj_…, always 12 characters a–z0–9) from coordinator text: despite instructions, models
 * occasionally mention them in parentheses, e.g. ""Title" (thr_abc123def456)". Only parentheses consisting solely of IDs
 * – code (``` and `…`), links and bare IDs stay untouched. Display only, the text stays stored.
 */
export function hideInternalIds(text: string): string {
  const ID = '(?:thr|prj)_[0-9a-z]{12}'
  const re = new RegExp(`[ \\t]*\\(\\s*${ID}(?:\\s*,\\s*${ID})*\\s*\\)`, 'g')
  // Skip code: split at fences or inline code, only process the text in between
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(re, '')))
    .join('')
}
