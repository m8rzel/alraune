// Projekt-Rechte speichern und lesen (Tabelle project_permissions, JSON je Projekt).
// Globale Rechte (Stufe, Heikel-Liste, „überall erlaubt“) und die Stufe je Projekt liegen in der Tabelle settings:
// beides ändert nur die Oberfläche (IPC), kein MCP-Werkzeug und kein Koordinator; settings gehen nicht in den Handoff.
import {
  DEFAULT_PERMISSION_LEVEL,
  SENSITIVE_ITEMS,
  type GlobalPermissions,
  type PermissionLevel,
  type ProjectPermissions,
  type SensitiveId
} from '@shared/api/phase2'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { nowIso } from '../db/db'
import { disabledToolKeys } from '../hub/connectors'
import { skillsRoot } from '../hub/skills'
import { applyRemember, defaultPermissions, normalizePatterns, type PermissionContext } from './rules'
import type { PermissionCheck } from '@shared/api/phase2'
import { t } from '@shared/i18n'

type Row = { data: string; updated_at: string }

function clean(projectId: string, raw: Partial<ProjectPermissions>, updatedAt: string | null): ProjectPermissions {
  const base = defaultPermissions(projectId)
  return {
    projectId,
    allowedDirs: raw.allowedDirs !== undefined ? normalizePatterns(raw.allowedDirs).map((d) => d.replace(/\/+$/, '') || '/') : base.allowedDirs,
    autoAllow: raw.autoAllow !== undefined ? normalizePatterns(raw.autoAllow) : base.autoAllow,
    alwaysAsk: raw.alwaysAsk !== undefined ? normalizePatterns(raw.alwaysAsk) : base.alwaysAsk,
    deny: raw.deny !== undefined ? normalizePatterns(raw.deny) : base.deny,
    allowTools: raw.allowTools !== undefined ? normalizePatterns(raw.allowTools) : base.allowTools,
    denyTools: raw.denyTools !== undefined ? normalizePatterns(raw.denyTools) : (base.denyTools ?? []),
    network: raw.network === 'allow' || raw.network === 'deny' || raw.network === 'ask' ? raw.network : base.network,
    updatedAt
  }
}

function storedPermissions(projectId: string): ProjectPermissions {
  const row = getRepo().db.prepare('SELECT data, updated_at FROM project_permissions WHERE project_id = ?').get(projectId) as Row | undefined
  if (!row) return defaultPermissions(projectId)
  try {
    return clean(projectId, JSON.parse(row.data), row.updated_at)
  } catch {
    return defaultPermissions(projectId)
  }
}

/** Projekt-Rechte wie gespeichert (für die Oberfläche), mit der Stufe des Projekts, falls abweichend. */
export function getPermissions(projectId: string): ProjectPermissions {
  return { ...storedPermissions(projectId), levelOverride: getProjectLevel(projectId) }
}

// ---------- Stufen und globale Rechte ----------

const GLOBAL_KEY = 'permissions.global'
const levelKey = (projectId: string) => `permissions.level.${projectId}`
const LEVELS: PermissionLevel[] = ['free', 'workspace', 'ask']
const isLevel = (v: unknown): v is PermissionLevel => LEVELS.includes(v as PermissionLevel)

/** Standard ohne gespeicherte Werte: „Frei im Arbeitsordner“, alle Heikel-Einträge an (gilt für neue und bestehende Installationen). */
export function defaultGlobalPermissions(): GlobalPermissions {
  return {
    level: DEFAULT_PERMISSION_LEVEL,
    sensitive: Object.fromEntries(SENSITIVE_ITEMS.map((x) => [x.id, true])) as Record<SensitiveId, boolean>,
    autoAllow: [],
    allowedDirs: [],
    allowTools: [],
    updatedAt: null
  }
}

function cleanGlobal(raw: Partial<GlobalPermissions> | null | undefined): GlobalPermissions {
  const base = defaultGlobalPermissions()
  if (!raw || typeof raw !== 'object') return base
  const sensitive = { ...base.sensitive }
  for (const x of SENSITIVE_ITEMS) if (typeof raw.sensitive?.[x.id] === 'boolean') sensitive[x.id] = raw.sensitive[x.id]
  return {
    level: isLevel(raw.level) ? raw.level : base.level,
    sensitive,
    autoAllow: raw.autoAllow !== undefined ? normalizePatterns(raw.autoAllow) : [],
    allowedDirs: raw.allowedDirs !== undefined ? normalizePatterns(raw.allowedDirs).map((d) => d.replace(/\/+$/, '') || '/') : [],
    allowTools: raw.allowTools !== undefined ? normalizePatterns(raw.allowTools) : [],
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null
  }
}

export function getGlobalPermissions(): GlobalPermissions {
  return cleanGlobal(getRepo().getSetting<Partial<GlobalPermissions> | null>(GLOBAL_KEY, null))
}

/** Nur über die Oberfläche (IPC „permissions.global.save“) bzw. „überall erlauben“ auf einer Rechtekarte. */
export function saveGlobalPermissions(patch: Partial<Omit<GlobalPermissions, 'updatedAt'>>, actor = 'user'): GlobalPermissions {
  const repo = getRepo()
  const cur = getGlobalPermissions()
  const next = cleanGlobal({ ...cur, ...patch, sensitive: { ...cur.sensitive, ...(patch.sensitive ?? {}) }, updatedAt: nowIso() })
  repo.setSetting(GLOBAL_KEY, next)
  repo.addEvent('permissions.global.changed', { actor, keys: Object.keys(patch) })
  // Alle Projekte neu laden lassen (Rechte-Übersicht, Harness-Abbildung)
  emitUi({ type: 'projects.changed' })
  return next
}

/** Stufe des Projekts, falls sie von der globalen abweicht (null = global). */
export function getProjectLevel(projectId: string): PermissionLevel | null {
  const v = getRepo().getSetting<unknown>(levelKey(projectId), null)
  return isLevel(v) ? v : null
}

/** Nur über die Oberfläche (IPC „permissions.setLevel“). */
export function setProjectLevel(projectId: string, level: PermissionLevel | null): ProjectPermissions {
  const repo = getRepo()
  if (!repo.getProject(projectId)) throw new Error(t('Project not found'))
  if (level !== null && !isLevel(level)) throw new Error(t('Unknown permission level'))
  repo.setSetting(levelKey(projectId), level)
  repo.addEvent('permissions.changed', { actor: 'user', keys: ['level'], level }, projectId)
  emitUi({ type: 'project.updated', projectId })
  return getPermissions(projectId)
}

/** Wirksame Rechte für Prüfung und Harness: Projekt-Rechte + „überall erlaubt“, mit wirksamer Stufe und Heikel-Liste. */
export function effectivePermissions(projectId: string): ProjectPermissions {
  const p = getPermissions(projectId)
  const g = getGlobalPermissions()
  const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])]
  return {
    ...p,
    autoAllow: merge(p.autoAllow, g.autoAllow),
    allowedDirs: merge(p.allowedDirs, g.allowedDirs),
    allowTools: merge(p.allowTools, g.allowTools),
    // Abgeschaltete Werkzeuge lokaler Connectors gelten wie „ablehnen“ (HTTP sperrt der Proxy)
    denyTools: merge(p.denyTools ?? [], disabledToolKeys(projectId)),
    level: p.levelOverride ?? g.level,
    sensitive: g.sensitive
  }
}

export function savePermissions(projectId: string, patch: Partial<Omit<ProjectPermissions, 'projectId' | 'updatedAt'>>, actor = 'user'): ProjectPermissions {
  const repo = getRepo()
  if (!repo.getProject(projectId)) throw new Error(t('Project not found'))
  const cur = storedPermissions(projectId)
  const now = nowIso()
  const next = clean(projectId, { ...cur, ...patch }, now)
  const { projectId: _p, updatedAt: _u, ...data } = next
  repo.db
    .prepare('INSERT INTO project_permissions (project_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
    .run(projectId, JSON.stringify(data), now)
  repo.addEvent('permissions.changed', { actor, keys: Object.keys(patch) }, projectId)
  emitUi({ type: 'project.updated', projectId })
  return { ...next, levelOverride: getProjectLevel(projectId) }
}

/** „Immer erlauben in diesem Projekt“ von einer Rechtekarte. */
export function rememberPermission(projectId: string, remember: NonNullable<PermissionCheck['remember']>): ProjectPermissions {
  const next = applyRemember(storedPermissions(projectId), remember)
  return savePermissions(projectId, next, 'permission_card')
}

/** „Immer erlauben – überall“ von einer Rechtekarte (Befehlsmuster, Ordner, Werkzeug; Netzwerk bleibt je Projekt). */
export function rememberPermissionGlobal(remember: NonNullable<PermissionCheck['remember']>): GlobalPermissions {
  if (remember.kind === 'network') throw new Error(t('Network can only be allowed per project'))
  const g = getGlobalPermissions()
  const lists = applyRemember({ ...defaultPermissions('global'), autoAllow: g.autoAllow, allowedDirs: g.allowedDirs, allowTools: g.allowTools }, remember)
  return saveGlobalPermissions({ autoAllow: lists.autoAllow, allowedDirs: lists.allowedDirs, allowTools: lists.allowTools }, 'permission_card')
}

/** Ordner, die für einen Thread immer erlaubt sind (Projekt- und Thread-Arbeitsordner). */
export function permissionContext(projectId: string, threadId: string | null): PermissionContext {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  const thread = threadId ? repo.getThread(threadId) : null
  const roots = [project?.path, thread?.worktreePath].filter((x): x is string => !!x)
  return { roots, cwd: thread?.worktreePath ?? project?.path ?? process.cwd(), readRoots: [skillsRoot()] }
}

/** Für Adapter: Rechte, falls der Kontext steht (in reinen Parser-Tests nicht) – sonst null. */
export function permissionsForRun(projectId: string): ProjectPermissions | null {
  try {
    getCtx()
    return effectivePermissions(projectId)
  } catch {
    return null
  }
}
