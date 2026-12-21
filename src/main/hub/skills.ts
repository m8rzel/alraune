// Skills (Agent-Skills-Format: Ordner mit SKILL.md) harness-übergreifend. Leitstand hält eine eigene Bibliothek unter
// <dataDir>/skills/<name>/ und gibt die gewählten Skills jedem Lauf mit, ohne Konfigurationen der CLIs anzufassen:
// Claude Code lädt sie nativ (temporärer --add-dir mit .claude/skills), die übrigen Harnesses bekommen eine Übersicht
// (Name, Beschreibung, Pfad zur SKILL.md) im Systemkontext und lesen die Datei, wenn eine Aufgabe passt.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SKILL_NAME_RE, type ConnectorPick, type SkillCandidate, type SkillInput, type SkillPickItem, type SkillView } from '@shared/api/hub'
import { INBOX_PROJECT_ID } from '@shared/types'
import { getCtx, getRepo } from '../context'
import { nowIso } from '../db/db'
import { t } from '@shared/i18n'

const db = () => getRepo().db
export { SKILL_NAME_RE }
const MAX_SKILL_BYTES = 64 * 1024 * 1024
const MAX_DESCRIPTION = 1024

interface Row {
  name: string
  description: string
  source: string
  enabled: number
  off_harnesses: string
  created_at: string
  updated_at: string
}

export interface SkillRef {
  name: string
  description: string
  dir: string
}

export const skillsRoot = (): string => join(getCtx().dataDir, 'skills')
const skillDir = (name: string): string => join(skillsRoot(), name)

const jsonList = (v: unknown): string[] => {
  try {
    const x = JSON.parse(typeof v === 'string' && v ? v : '[]')
    return Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []
  } catch {
    return []
  }
}

// ---------- SKILL.md lesen und schreiben ----------

/** Frontmatter einer SKILL.md: name und description (einzeilig, in Anführungszeichen oder als Block mit > bzw. |). */
export function parseSkillMd(text: string): { name: string | null; description: string; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text.replace(/^﻿/, ''))
  if (!m) return { name: null, description: '', body: text }
  const lines = m[1].split(/\r?\n/)
  const field = (key: string): string | null => {
    const i = lines.findIndex((l) => new RegExp(`^${key}:`).test(l))
    if (i < 0) return null
    let v = lines[i].slice(key.length + 1).trim()
    if (v === '>' || v === '|' || v === '>-' || v === '|-') {
      const block: string[] = []
      for (let j = i + 1; j < lines.length && /^\s+\S|^\s*$/.test(lines[j]); j++) block.push(lines[j].trim())
      return block.join(v.startsWith('>') ? ' ' : '\n').trim()
    }
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    return v
  }
  return { name: field('name'), description: field('description') ?? '', body: m[2] }
}

const yamlStr = (s: string) => JSON.stringify(s.replace(/\s+/g, ' ').trim())

/** Übrige Kopfzeilen (license, metadata, allowed-tools …) einer bestehenden SKILL.md, ohne name und description. */
export function extraFrontmatter(text: string): string[] {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/^\uFEFF/, ''))
  if (!m) return []
  const out: string[] = []
  let skip = false
  for (const line of m[1].split(/\r?\n/)) {
    // eingerückte Zeilen gehören zum vorherigen Schlüssel
    if (/^\s/.test(line) || line === '') {
      if (!skip) out.push(line)
      continue
    }
    skip = /^(name|description):/.test(line)
    if (!skip) out.push(line)
  }
  return out
}

export function buildSkillMd(name: string, description: string, body: string, extra: string[] = []): string {
  return `---\nname: ${name}\ndescription: ${yamlStr(description)}\n${extra.map((l) => `${l}\n`).join('')}---\n\n${body.trim()}\n`
}

// ---------- Bibliothek ----------

function row(name: string): Row {
  const r = db().prepare('SELECT * FROM hub_skills WHERE name = ?').get(name) as Row | undefined
  if (!r) throw new Error(t('Skill not found'))
  return r
}

const SKIP_DIRS = /^(node_modules|\.git)$/

/** Größe so, wie importSkills kopiert: Verknüpfungen aufgelöst, node_modules/.git ausgelassen; bricht über dem Limit ab. */
function dirSize(dir: string, depth = 0): number {
  if (depth > 12) return Infinity
  let n = 0
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return 0 // nicht lesbar: fällt spätestens beim Kopieren auf
  }
  for (const name of names) {
    if (SKIP_DIRS.test(name)) continue
    const p = join(dir, name)
    let st
    try {
      st = statSync(p)
    } catch {
      continue
    }
    if (st.isDirectory()) n += dirSize(p, depth + 1)
    else if (st.isFile()) n += st.size
    if (n > MAX_SKILL_BYTES) return n
  }
  return n
}

function countFiles(dir: string): number {
  let n = 0
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) n += e.isDirectory() ? countFiles(join(dir, e.name)) : 1
  } catch {
    /* fehlt */
  }
  return n
}

function toView(r: Row): SkillView {
  const dir = skillDir(r.name)
  return {
    name: r.name,
    description: r.description,
    source: r.source,
    enabled: r.enabled === 1,
    offHarnesses: jsonList(r.off_harnesses),
    // Ständig im Kontext: Name und Beschreibung (der Rest nur, wenn die Harness den Skill öffnet)
    tokens: Math.ceil((r.name.length + r.description.length + 20) / 4),
    files: countFiles(dir),
    missing: !existsSync(join(dir, 'SKILL.md')),
    updatedAt: r.updated_at
  }
}

export function listSkills(): SkillView[] {
  return (db().prepare('SELECT * FROM hub_skills ORDER BY name').all() as Row[]).map(toView)
}

export function getSkill(name: string): SkillView & { body: string } {
  const r = row(name)
  let body = ''
  try {
    body = parseSkillMd(readFileSync(join(skillDir(name), 'SKILL.md'), 'utf8')).body.trim()
  } catch {
    /* Datei fehlt */
  }
  return { ...toView(r), body }
}

function validate(input: SkillInput): void {
  if (!SKILL_NAME_RE.test(input.name)) throw new Error(t('Name: only lowercase letters, digits and hyphens, at most 64 characters'))
  if (!input.description.trim()) throw new Error(t('Description missing: it decides when the harness uses the skill'))
  if (input.description.length > MAX_DESCRIPTION) throw new Error(t('Description at most {max} characters', { max: MAX_DESCRIPTION }))
}

/** Abwahl in Threads, Entwürfen und beim Koordinator folgt dem neuen Namen. */
function renameInOffLists(from: string, to: string | null): void {
  const rows = db().prepare("SELECT key FROM settings WHERE key LIKE 'threads.skillsOff.%' OR key LIKE 'drafts.skillsOff.%' OR key LIKE 'projects.coordinatorSkillsOff.%'").all() as { key: string }[]
  for (const { key } of rows) {
    const list = getRepo().getSetting<string[]>(key, [])
    if (list.includes(from)) getRepo().setSetting(key, [...new Set(list.flatMap((n) => (n !== from ? [n] : to ? [to] : [])))])
  }
}

/** Neu anlegen oder SKILL.md ändern (weitere Dateien im Ordner bleiben). Umbenennen verschiebt den Ordner. */
export function saveSkill(input: SkillInput): SkillView {
  validate(input)
  const now = nowIso()
  const prev = input.originalName ? (db().prepare('SELECT * FROM hub_skills WHERE name = ?').get(input.originalName) as Row | undefined) : undefined
  if (input.originalName && !prev) throw new Error(t('Skill not found'))
  if ((!prev || input.name !== prev.name) && db().prepare('SELECT 1 FROM hub_skills WHERE name = ?').get(input.name)) throw new Error(t('A skill “{name}” already exists', { name: input.name }))
  mkdirSync(skillsRoot(), { recursive: true })
  if (prev && input.name !== prev.name) {
    if (existsSync(skillDir(prev.name))) renameSync(skillDir(prev.name), skillDir(input.name))
    db().prepare('UPDATE hub_skills SET name = ? WHERE name = ?').run(input.name, prev.name)
    renameInOffLists(prev.name, input.name)
  }
  mkdirSync(skillDir(input.name), { recursive: true })
  const file = join(skillDir(input.name), 'SKILL.md')
  let extra: string[] = []
  try {
    extra = extraFrontmatter(readFileSync(file, 'utf8'))
  } catch {
    /* neu */
  }
  writeFileSync(file, buildSkillMd(input.name, input.description, input.body, extra))
  if (prev) db().prepare('UPDATE hub_skills SET description = ?, updated_at = ? WHERE name = ?').run(input.description.trim(), now, input.name)
  else db().prepare("INSERT INTO hub_skills (name, description, source, enabled, off_harnesses, created_at, updated_at) VALUES (?, ?, 'own', 1, '[]', ?, ?)").run(input.name, input.description.trim(), now, now)
  return toView(row(input.name))
}

export function setSkillEnabled(name: string, enabled: boolean): SkillView {
  row(name)
  db().prepare('UPDATE hub_skills SET enabled = ?, updated_at = ? WHERE name = ?').run(enabled ? 1 : 0, nowIso(), name)
  return toView(row(name))
}

export function setSkillOffHarnesses(name: string, harnesses: string[]): SkillView {
  row(name)
  const list = [...new Set(harnesses.filter((h) => /^[a-z0-9-]{1,40}$/.test(h)))].sort()
  db().prepare('UPDATE hub_skills SET off_harnesses = ?, updated_at = ? WHERE name = ?').run(JSON.stringify(list), nowIso(), name)
  return toView(row(name))
}

/** Entfernen: Ordner wandert in <dataDir>/skills-entfernt/ (wiederherstellbar), der Eintrag geht. */
export function deleteSkill(name: string): void {
  row(name)
  const dir = skillDir(name)
  if (existsSync(dir)) {
    const bin = join(getCtx().dataDir, 'skills-entfernt')
    mkdirSync(bin, { recursive: true })
    renameSync(dir, join(bin, `${name}-${Date.now()}`))
  }
  db().prepare('DELETE FROM hub_skills WHERE name = ?').run(name)
  renameInOffLists(name, null)
}

// ---------- Übernehmen aus den CLIs (nur lesend) ----------

/** Orte, an denen die CLIs Skills des Nutzers ablegen. */
export function skillSourceDirs(home = homedir()): { label: string; dir: string }[] {
  return [
    { label: 'Claude Code', dir: join(home, '.claude', 'skills') },
    { label: t('Agent Skills (Codex and others)'), dir: join(home, '.agents', 'skills') },
    { label: 'Codex', dir: join(home, '.codex', 'skills') },
    { label: 'Gemini CLI', dir: join(home, '.gemini', 'skills') },
    { label: 'OpenCode', dir: join(home, '.config', 'opencode', 'skills') },
    { label: 'OpenCode', dir: join(home, '.config', 'opencode', 'skill') }
  ]
}

/** Skills in den Ordnern der CLIs finden (eine Ebene tief, nur Ordner mit SKILL.md). Nichts wird verändert. */
export function scanSkillSources(home = homedir()): SkillCandidate[] {
  const have = new Set((db().prepare('SELECT name FROM hub_skills').all() as { name: string }[]).map((r) => r.name))
  const out: SkillCandidate[] = []
  const seen = new Set<string>()
  for (const src of skillSourceDirs(home)) {
    let entries: string[] = []
    try {
      entries = readdirSync(src.dir)
    } catch {
      continue
    }
    for (const e of entries.sort()) {
      const dir = join(src.dir, e)
      const md = join(dir, 'SKILL.md')
      let text: string
      try {
        if (!statSync(dir).isDirectory()) continue
        text = readFileSync(md, 'utf8')
      } catch {
        continue
      }
      let real = dir
      try {
        real = realpathSync(dir)
      } catch {
        /* bleibt */
      }
      if (seen.has(real)) continue
      seen.add(real)
      const p = parseSkillMd(text)
      const name = (p.name ?? e).trim()
      // gleicher Name aus einer weiteren CLI: nur der erste Fund ist übernehmbar
      const dupe = out.find((o) => o.name === name && !o.problem)
      out.push({
        path: dir,
        source: src.label,
        name,
        description: p.description.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION),
        exists: have.has(name),
        problem: !SKILL_NAME_RE.test(name)
          ? t('Name does not match the skill format')
          : !p.description
            ? t('SKILL.md without description')
            : dupe
              ? t('same name as in {source}', { source: dupe.source })
              : dirSize(dir) > MAX_SKILL_BYTES
                ? t('larger than 64 MB')
                : null
      })
    }
  }
  return out
}

/** Ausgewählte Kandidaten kopieren (Quellen werden neu gelesen, nur bekannte Orte). Bestehende gleichen Namens bleiben. */
export function importSkills(paths: string[], home = homedir()): { imported: SkillView[]; failed: { name: string; reason: string }[] } {
  const allowed = new Map(scanSkillSources(home).map((c) => [c.path, c]))
  const done: SkillView[] = []
  const failed: { name: string; reason: string }[] = []
  mkdirSync(skillsRoot(), { recursive: true })
  const taken = new Set<string>()
  for (const p of paths) {
    const c = allowed.get(p)
    if (!c || c.problem || c.exists || taken.has(c.name) || existsSync(skillDir(c.name))) continue
    taken.add(c.name)
    // Verknüpfungen auflösen, Abhängigkeits- und Git-Ordner auslassen
    try {
      cpSync(c.path, skillDir(c.name), {
        recursive: true,
        dereference: true,
        filter: (src) => !src.slice(c.path.length).split(/[/\\]/).some((part) => SKIP_DIRS.test(part))
      })
    } catch (e) {
      // kaputte Verknüpfung, fehlende Rechte …: halbe Kopie entfernen, Rest weiter übernehmen
      try {
        rmSync(skillDir(c.name), { recursive: true, force: true })
      } catch {
        /* Rest bleibt liegen; der Fehler unten genügt */
      }
      failed.push({ name: c.name, reason: e instanceof Error ? e.message : String(e) })
      continue
    }
    const now = nowIso()
    db().prepare('INSERT INTO hub_skills (name, description, source, enabled, off_harnesses, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run(c.name, c.description, c.source, '[]', now, now)
    done.push(toView(row(c.name)))
  }
  return { imported: done, failed }
}

/** Skill aus einem fertigen Ordner übernehmen (z. B. aus einer Quelle). Verknüpfungen und .git bleiben draußen. */
export function addSkillFromDir(from: string, name: string, description: string, source: string, copy: (from: string, to: string) => void): SkillView {
  if (!SKILL_NAME_RE.test(name)) throw new Error(t('“{name}” is not a valid skill name', { name }))
  if (db().prepare('SELECT 1 FROM hub_skills WHERE name = ?').get(name) || existsSync(skillDir(name))) throw new Error(t('A skill “{name}” already exists', { name }))
  mkdirSync(skillsRoot(), { recursive: true })
  try {
    copy(from, skillDir(name))
  } catch (e) {
    rmSync(skillDir(name), { recursive: true, force: true })
    throw e
  }
  const now = nowIso()
  db().prepare('INSERT INTO hub_skills (name, description, source, enabled, off_harnesses, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run(name, description, source, '[]', now, now)
  return toView(row(name))
}

// ---------- Auswahl im Plus-Menü (wie Connectors) ----------

const offKey = (pick: ConnectorPick): string =>
  pick.kind === 'thread' ? `threads.skillsOff.${pick.threadId}` : pick.kind === 'draft' ? `drafts.skillsOff.${pick.projectId}` : `projects.coordinatorSkillsOff.${pick.projectId}`

function offList(pick: ConnectorPick): string[] {
  return getRepo().getSetting<string[]>(offKey(pick), [])
}

function pickHarness(pick: ConnectorPick): string | null {
  if (pick.kind === 'thread') return getRepo().getThread(pick.threadId)?.harness ?? null
  if (pick.kind === 'draft') return pick.harness ?? null
  return coordinatorHarness(pick.projectId)
}

/** Der OpenCode-Koordinator darf nichts außerhalb des Projekts lesen (external_directory: deny). */
const COORDINATOR_NO_SKILLS = new Set(['opencode'])

let coordinatorHarness: (projectId: string) => string | null = () => null
export function setSkillsCoordinatorHarnessResolver(fn: (projectId: string) => string | null): void {
  coordinatorHarness = fn
}

export function skillsForPick(pick: ConnectorPick): SkillPickItem[] {
  if (pick.kind === 'thread' && !getRepo().getThread(pick.threadId)) throw new Error(t('Thread not found'))
  const off = offList(pick)
  const harness = pickHarness(pick)
  return (db().prepare('SELECT * FROM hub_skills WHERE enabled = 1 ORDER BY name').all() as Row[]).map((r) => {
    const v = toView(r)
    return {
      name: r.name,
      description: r.description,
      on: !off.includes(r.name),
      unavailable: v.missing
        ? t('SKILL.md missing')
        : pick.kind === 'coordinator' && harness && COORDINATOR_NO_SKILLS.has(harness)
          ? t('The OpenCode coordinator does not read files outside the project')
          : harness && v.offHarnesses.includes(harness)
            ? t('Turned off for this harness')
            : null,
      tokens: v.tokens
    }
  })
}

export function setSkillInPick(pick: ConnectorPick, name: string, on: boolean): SkillPickItem[] {
  row(name)
  if (pick.kind === 'thread' && !getRepo().getThread(pick.threadId)) throw new Error(t('Thread not found'))
  if (pick.kind !== 'thread' && !getRepo().getProject(pick.projectId) && pick.projectId !== INBOX_PROJECT_ID) throw new Error(t('Project not found'))
  const s = new Set(offList(pick))
  if (on) s.delete(name)
  else s.add(name)
  getRepo().setSetting(offKey(pick), [...s])
  return skillsForPick(pick)
}

/** Abwahl des Entwurfs der Startseite in den neuen Thread übernehmen. */
export function adoptDraftSkills(projectId: string, threadId: string): void {
  const draft: ConnectorPick = { kind: 'draft', projectId }
  const off = offList(draft)
  if (!off.length) return
  getRepo().setSetting(offKey({ kind: 'thread', threadId }), off)
  getRepo().setSetting(offKey(draft), [])
}

/** Skills für einen Lauf: eingeschaltet, nicht für die Harness ausgeschlossen, im Thread/Entwurf/Koordinator nicht abgewählt. */
export function activeSkills(pick: ConnectorPick, harness: string): SkillRef[] {
  if (pick.kind === 'coordinator' && COORDINATOR_NO_SKILLS.has(harness)) return []
  const off = offList(pick)
  return (db().prepare('SELECT * FROM hub_skills WHERE enabled = 1 ORDER BY name').all() as Row[])
    .filter((r) => !off.includes(r.name) && !jsonList(r.off_harnesses).includes(harness) && existsSync(join(skillDir(r.name), 'SKILL.md')))
    .map((r) => ({ name: r.name, description: r.description, dir: skillDir(r.name) }))
}

/** Übersicht für Harnesses ohne native Skill-Unterstützung in Leitstand (alles außer Claude Code). */
export function skillsContextNote(skills: SkillRef[]): string {
  if (!skills.length) return ''
  const lines = skills.map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, ' ')} (instructions: ${join(s.dir, 'SKILL.md')})`)
  return [
    '## Skills',
    'There are instructions for these tasks. If a task matches a skill, first read its SKILL.md (in full) and follow it; read other files in the same folder only when needed.',
    ...lines
  ].join('\n')
}
