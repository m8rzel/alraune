// Inhalt einer Quelle (Git-Repo): Plugins (.claude-plugin/marketplace.json), Skills (skills/<name>/SKILL.md) und
// Connectors (.mcp.json im Format von Claude Code). Eine Quelle braucht mindestens eins davon. Nur lesen, nichts ausführen.
// Format dokumentiert in docs/QUELLEN.md.

import { existsSync, lstatSync, readdirSync, readFileSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { SKILL_NAME_RE, type SourceConnectorDef, type SourceSkillDef } from '@shared/api/hub'
import { parseSkillMd } from './skills'

const CONNECTOR_NAME_RE = /^[A-Za-z0-9_-]{1,40}$/
const KEY_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/
/** ${VAR} oder ${VAR:-…}: Wert setzt der Nutzer selbst, er steht nicht im Repo. */
const PLACEHOLDER_RE = /\$\{[^}]*\}/

function readJson(file: string): Record<string, unknown> | null {
  try {
    if (!existsSync(file) || lstatSync(file).isSymbolicLink() || lstatSync(file).size > 2 * 1024 * 1024) return null
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Fremdes Repo: jeder Lesefehler (skills als Datei, SKILL.md als Ordner …) lässt nur diesen Eintrag weg. */
export function sourceSkills(dir: string): SourceSkillDef[] {
  const root = join(dir, 'skills')
  let entries: Dirent[]
  try {
    if (!existsSync(root) || !lstatSync(root).isDirectory()) return []
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  const out: SourceSkillDef[] = []
  for (const d of entries) {
    if (!d.isDirectory()) continue
    try {
      const md = join(root, d.name, 'SKILL.md')
      if (!existsSync(md) || !lstatSync(md).isFile() || lstatSync(md).size > 1024 * 1024) continue
      const parsed = parseSkillMd(readFileSync(md, 'utf8'))
      const name = parsed.name ?? d.name
      if (!SKILL_NAME_RE.test(name) || name !== d.name) continue
      out.push({ name, description: parsed.description.slice(0, 500) })
    } catch {
      /* unlesbar: weglassen */
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Befehl oder Adresse, die nur im Repo selbst funktioniert (Platzhalter wie ${CLAUDE_PLUGIN_ROOT}, relative Pfade):
 * übernommen wird nur die Befehlszeile, nicht die Dateien – solche Einträge bietet die Quelle nicht an.
 */
const repoBound = (v: string) => PLACEHOLDER_RE.test(v) || /^\.{1,2}[/\\]/.test(v)

/** Werte aus dem Repo: feste Werte werden übernommen, Platzhalter bleiben leer (Nutzer trägt sie ein). */
function pairs(v: unknown): { key: string; value: string | null }[] {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return []
  return Object.entries(v as Record<string, unknown>)
    .filter(([k, x]) => KEY_RE.test(k) && typeof x === 'string')
    .map(([key, x]) => ({ key, value: PLACEHOLDER_RE.test(x as string) || !(x as string) ? null : (x as string) }))
    .slice(0, 30)
}

export function sourceConnectors(dir: string): SourceConnectorDef[] {
  const m = readJson(join(dir, '.mcp.json'))
  const servers = m?.mcpServers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) return []
  const out: SourceConnectorDef[] = []
  for (const [name, raw] of Object.entries(servers as Record<string, unknown>)) {
    if (!CONNECTOR_NAME_RE.test(name) || !raw || typeof raw !== 'object') continue
    const s = raw as Record<string, unknown>
    const description = typeof s.description === 'string' ? s.description.slice(0, 300) : ''
    if (typeof s.url === 'string') {
      if (!/^https:\/\/[^\s@]+$/.test(s.url) || repoBound(s.url)) continue
      out.push({ name, description, transport: s.type === 'sse' ? 'sse' : 'http', url: s.url, command: null, args: [], headers: pairs(s.headers), env: [] })
    } else if (typeof s.command === 'string' && s.command.trim()) {
      const args = Array.isArray(s.args) ? s.args.filter((a): a is string => typeof a === 'string').slice(0, 50) : []
      if (repoBound(s.command) || args.some(repoBound)) continue
      out.push({ name, description, transport: 'stdio', url: null, command: s.command.trim(), args, headers: [], env: pairs(s.env).filter((e) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(e.key)) })
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export function hasSourceContent(dir: string): boolean {
  return sourceSkills(dir).length > 0 || sourceConnectors(dir).length > 0
}
