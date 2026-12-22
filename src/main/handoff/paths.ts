// Path tools of the device handoff. Purely functional, so that later a remote work location
// (WorkLocation ssh/cloud) can use the same rules: only strings, no file system.
import { isAbsolute, posix, relative, resolve, sep } from 'node:path'
import { t } from '@shared/i18n'

export interface PathRule {
  from: string
  to: string
}

/** Removes trailing separators (except for "/"). */
export function normalizeDir(p: string): string {
  const r = resolve(p)
  return r.length > 1 && r.endsWith(sep) ? r.slice(0, -1) : r
}

/** Is `p` inside `dir` (or equal to it)? */
export function isInside(p: string, dir: string): boolean {
  const rel = relative(normalizeDir(dir), normalizeDir(p))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Sorts rules: longest source first, duplicates removed. */
export function sortRules(rules: PathRule[]): PathRule[] {
  const seen = new Set<string>()
  const out: PathRule[] = []
  for (const r of rules) {
    const from = normalizeDir(r.from)
    if (seen.has(from)) continue
    seen.add(from)
    out.push({ from, to: normalizeDir(r.to) })
  }
  return out.sort((a, b) => b.from.length - a.from.length)
}

/** Rewrites an absolute path by the first matching rule; otherwise unchanged. */
export function rewritePath(p: string, rules: PathRule[]): string {
  if (!isAbsolute(p)) return p
  for (const r of rules) {
    if (p === r.from) return r.to
    if (p.startsWith(r.from + '/')) return r.to + p.slice(r.from.length)
  }
  return p
}

/**
 * Replaces path occurrences in free text (transcripts, git references). Only at word boundaries:
 * a path end must follow (/, quote, whitespace, end of line …).
 */
export function rewriteText(text: string, rules: PathRule[]): string {
  if (!rules.length) return text
  const active = rules.filter((r) => r.from !== r.to)
  if (!active.length) return text
  // Group around the alternatives: the boundary check applies to every rule, not just the last one
  const pattern = new RegExp('(?:' + active.map((r) => escapeRegExp(r.from)).join('|') + ')(?=$|[/"\'\\s\\\\:,;)\\]}])', 'g')
  const map = new Map(active.map((r) => [r.from, r.to]))
  return text.replace(pattern, (m) => map.get(m) ?? m)
}

/** Rewrites all strings in a JSON value that start with a source path. */
export function rewriteDeep(v: unknown, rules: PathRule[]): unknown {
  if (typeof v === 'string') return rewritePath(v, rules)
  if (Array.isArray(v)) return v.map((x) => rewriteDeep(x, rules))
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = rewriteDeep(x, rules)
    return out
  }
  return v
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Claude Code's folder name under ~/.claude/projects for a working folder:
 * every character except letters/digits becomes "-" (/Users/a/.x → -Users-a--x).
 */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/** Checks a manifest path (`<key>/<rel>`) and splits it. Throws on escape attempts. */
export function splitManifestPath(p: string): { key: string; rel: string } {
  if (!p || p.includes('\0') || p.startsWith('/') || p.includes('\\')) throw new Error(t('Invalid path in the manifest: {path}', { path: p }))
  const norm = posix.normalize(p)
  if (norm !== p || norm.split('/').some((s) => s === '..' || s === '.' || s === '')) throw new Error(t('Invalid path in the manifest: {path}', { path: p }))
  const i = p.indexOf('/')
  return i < 0 ? { key: p, rel: '' } : { key: p.slice(0, i), rel: p.slice(i + 1) }
}

/** Joins root and relative POSIX path and ensures the result stays inside it. */
export function safeJoin(root: string, rel: string): string {
  const out = rel ? resolve(root, ...rel.split('/')) : resolve(root)
  if (!isInside(out, root)) throw new Error(t('Path leaves the root: {path}', { path: rel }))
  return out
}
