// Pfad-Werkzeuge des Gerätewechsels. Rein funktional, damit später auch ein entfernter Arbeitsort
// (WorkLocation ssh/cloud) dieselben Regeln nutzen kann: nur Zeichenketten, kein Dateisystem.
import { isAbsolute, posix, relative, resolve, sep } from 'node:path'
import { t } from '@shared/i18n'

export interface PathRule {
  from: string
  to: string
}

/** Entfernt abschließende Trenner (außer bei "/"). */
export function normalizeDir(p: string): string {
  const r = resolve(p)
  return r.length > 1 && r.endsWith(sep) ? r.slice(0, -1) : r
}

/** Liegt `p` in `dir` (oder ist gleich)? */
export function isInside(p: string, dir: string): boolean {
  const rel = relative(normalizeDir(dir), normalizeDir(p))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Sortiert Regeln: längste Quelle zuerst, doppelte raus. */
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

/** Schreibt einen absoluten Pfad nach der ersten passenden Regel um; sonst unverändert. */
export function rewritePath(p: string, rules: PathRule[]): string {
  if (!isAbsolute(p)) return p
  for (const r of rules) {
    if (p === r.from) return r.to
    if (p.startsWith(r.from + '/')) return r.to + p.slice(r.from.length)
  }
  return p
}

/**
 * Ersetzt Pfadvorkommen in freiem Text (Transkripte, git-Verweise). Nur an Wortgrenzen:
 * Danach muss ein Pfadende folgen (/, Anführungszeichen, Leerraum, Zeilenende …).
 */
export function rewriteText(text: string, rules: PathRule[]): string {
  if (!rules.length) return text
  const active = rules.filter((r) => r.from !== r.to)
  if (!active.length) return text
  // Gruppe um die Alternativen: die Grenzprüfung gilt für jede Regel, nicht nur für die letzte
  const pattern = new RegExp('(?:' + active.map((r) => escapeRegExp(r.from)).join('|') + ')(?=$|[/"\'\\s\\\\:,;)\\]}])', 'g')
  const map = new Map(active.map((r) => [r.from, r.to]))
  return text.replace(pattern, (m) => map.get(m) ?? m)
}

/** Schreibt alle Zeichenketten in einem JSON-Wert um, die mit einem Quellpfad beginnen. */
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
 * Ordnername von Claude Code unter ~/.claude/projects für einen Arbeitsordner:
 * jedes Zeichen außer Buchstaben/Ziffern wird zu "-" (/Users/a/.x → -Users-a--x).
 */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/** Prüft einen Manifest-Pfad (`<key>/<rel>`) und zerlegt ihn. Wirft bei Ausbruchsversuchen. */
export function splitManifestPath(p: string): { key: string; rel: string } {
  if (!p || p.includes('\0') || p.startsWith('/') || p.includes('\\')) throw new Error(t('Invalid path in the manifest: {path}', { path: p }))
  const norm = posix.normalize(p)
  if (norm !== p || norm.split('/').some((s) => s === '..' || s === '.' || s === '')) throw new Error(t('Invalid path in the manifest: {path}', { path: p }))
  const i = p.indexOf('/')
  return i < 0 ? { key: p, rel: '' } : { key: p.slice(0, i), rel: p.slice(i + 1) }
}

/** Verbindet Wurzel und relativen Posix-Pfad und stellt sicher, dass das Ergebnis darin bleibt. */
export function safeJoin(root: string, rel: string): string {
  const out = rel ? resolve(root, ...rel.split('/')) : resolve(root)
  if (!isInside(out, root)) throw new Error(t('Path leaves the root: {path}', { path: rel }))
  return out
}
