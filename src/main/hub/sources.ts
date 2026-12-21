// Skills und Connectors aus eingetragenen Quellen (hub_marketplaces) übernehmen. Plugins laufen weiter über plugins.ts.
// Übernommen wird nur auf Klick; Connectors kommen ausgeschaltet an, damit nichts Fremdes von selbst startet.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ConnectorView, SourceConnector, SourceSkill, SkillView } from '@shared/api/hub'
import { getRepo } from '../context'
import { listConnectors, saveConnector } from './connectors'
import { copyTree, marketDir } from './plugins'
import { addSkillFromDir, parseSkillMd } from './skills'
import { sourceConnectors, sourceSkills } from './source-contents'
import { t } from '@shared/i18n'

const sourceNames = (): string[] => (getRepo().db.prepare('SELECT name FROM hub_marketplaces ORDER BY name').all() as { name: string }[]).map((r) => r.name)

function knownSource(source: string): string {
  if (!sourceNames().includes(source)) throw new Error(t('Source “{name}” not found', { name: source }))
  return marketDir(source)
}

export function listSourceSkills(): SourceSkill[] {
  const have = new Set((getRepo().db.prepare('SELECT name FROM hub_skills').all() as { name: string }[]).map((r) => r.name))
  return sourceNames().flatMap((source) => sourceSkills(marketDir(source)).map((s) => ({ ...s, source, installed: have.has(s.name) })))
}

export function installSourceSkill(source: string, name: string): SkillView {
  const dir = knownSource(source)
  const def = sourceSkills(dir).find((s) => s.name === name)
  if (!def) throw new Error(t('Skill “{name}” does not exist in “{source}”', { name, source }))
  const from = join(dir, 'skills', name)
  // Beschreibung frisch aus der Datei (die Liste kürzt)
  const description = existsSync(join(from, 'SKILL.md')) ? parseSkillMd(readFileSync(join(from, 'SKILL.md'), 'utf8')).description : def.description
  return addSkillFromDir(from, name, description, t('Source {name}', { name: source }), copyTree)
}

export function listSourceConnectors(): SourceConnector[] {
  const have = new Set(listConnectors().map((c) => c.name))
  return sourceNames().flatMap((source) => sourceConnectors(marketDir(source)).map((c) => ({ ...c, source, installed: have.has(c.name) })))
}

/** Legt den Connector ausgeschaltet an. Platzhalter-Werte bleiben weg und werden als „missing“ gemeldet. */
export function installSourceConnector(source: string, name: string): { connector: ConnectorView; missing: string[] } {
  const def = sourceConnectors(knownSource(source)).find((c) => c.name === name)
  if (!def) throw new Error(t('Connector “{name}” does not exist in “{source}”', { name, source }))
  const filled = (l: { key: string; value: string | null }[]) => l.filter((e) => e.value !== null).map((e) => ({ key: e.key, value: e.value! }))
  const missing = [...def.headers, ...def.env].filter((e) => e.value === null).map((e) => e.key)
  const connector = saveConnector(
    {
      name: def.name,
      transport: def.transport,
      url: def.url,
      command: def.command,
      args: def.args,
      headers: filled(def.headers),
      env: filled(def.env),
      enabled: false
    },
    { kind: 'source', label: source, verified: false }
  )
  return { connector, missing }
}
