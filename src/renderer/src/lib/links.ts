// Web addresses in message text: the input field and your own messages show them as small tags instead of the raw address.
// The text itself never changes – the harness always gets the full address.
import { runaMentions } from '@shared/api/runa'
import { t } from '@shared/i18n'

export interface TextLink {
  start: number
  end: number
  url: string
}

const URL_RE = /https?:\/\/[^\s<>"“”„`]+/gi
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

const count = (s: string, c: string): number => s.split(c).length - 1

/** Punctuation after an address belongs to the sentence; a closing bracket only if it was opened before the address. */
function trimEnd(url: string): string {
  let out = url
  for (;;) {
    const last = out.at(-1) ?? ''
    if (/[.,;:!?'’*_…]/.test(last) || (PAIRS[last] && count(out, last) > count(out, PAIRS[last]))) out = out.slice(0, -1)
    else return out
  }
}

export function findLinks(text: string): TextLink[] {
  const out: TextLink[] = []
  for (const m of text.matchAll(URL_RE)) {
    const url = trimEnd(m[0])
    if (!URL.canParse(url)) continue
    out.push({ start: m.index, end: m.index + url.length, url })
  }
  return out
}

export type LinkIcon = 'github' | 'claude' | 'web'

const MAX_PATH = 28

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Icon and short name. The host stays visible, except for known pages whose name says more. */
export function linkLook(url: string): { icon: LinkIcon; label: string } {
  const u = new URL(url)
  const host = u.host.replace(/^www\./, '')
  const parts = u.pathname.split('/').filter(Boolean).map(decode)
  if (host === 'github.com' && parts.length >= 2) {
    const repo = `${parts[0]}/${parts[1]}`
    if (parts.length === 2) return { icon: 'github', label: repo }
    if (/^(pull|issues)$/.test(parts[2]) && /^\d+$/.test(parts[3] ?? '')) return { icon: 'github', label: `${repo}#${parts[3]}` }
  }
  const icon: LinkIcon = host === 'github.com' ? 'github' : host === 'claude.ai' ? 'claude' : 'web'
  if (host === 'claude.ai' && /^\/(code\/|public\/)?artifacts?\/[^/]/.test(u.pathname)) return { icon, label: t('Claude artifact') }
  const path = parts.join('/')
  if (!path) return { icon, label: host }
  if (path.length <= MAX_PATH) return { icon, label: `${host}/${path}` }
  const last = parts[parts.length - 1]
  const short = last.length > MAX_PATH ? `${last.slice(0, MAX_PATH - 1)}…` : last
  return { icon, label: `${host}/${parts.length > 1 ? '…/' : ''}${short}` }
}

export type Segment = { kind: 'text' | 'link'; text: string }

/** A tag that is no address but "@Runa" (only in the project chat, where it calls her in). */
export const isMention = (tag: string): boolean => tag.startsWith('@')

/**
 * Splits text into plain parts and tags; `raw` leaves an address as text (it is still being typed). With `mentions`,
 * "@Runa" is a tag too, right after its last letter: there is no address that could still go on.
 */
export function linkSegments(text: string, raw: (l: TextLink) => boolean = () => false, mentions = false): Segment[] {
  const out: Segment[] = []
  let at = 0
  const tags = findLinks(text).filter((l) => !raw(l))
  if (mentions) for (const m of runaMentions(text)) if (!tags.some((l) => m.start < l.end && l.start < m.end)) tags.push({ ...m, url: text.slice(m.start, m.end) })
  for (const l of tags.sort((a, b) => a.start - b.start)) {
    if (l.start > at) out.push({ kind: 'text', text: text.slice(at, l.start) })
    out.push({ kind: 'link', text: l.url })
    at = l.end
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) })
  return out
}
