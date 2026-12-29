// Store and read project permissions (table project_permissions, JSON per project).
// Global permissions (level, sensitive list, "allowed everywhere") and the level per project are in the settings table:
// both are changed only by the UI (IPC), no MCP tool and no coordinator; settings don't go into the handoff.
import {
  DEFAULT_PERMISSION_LEVEL,
  SENSITIVE_ITEMS,
  type GlobalPermissions,
  type PermissionLevel,
  type ProjectPermissions,
  type SensitiveId,
  type WebPolicy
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

const webPolicy = (v: unknown): WebPolicy | null => (v === 'ask' || v === 'allow' ? v : null)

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
    websites: webPolicy(raw.websites),
    webForms: webPolicy(raw.webForms),
    simulators: webPolicy(raw.simulators),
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

/** Project permissions as stored (for the UI), with the project's level if different. */
export function getPermissions(projectId: string): ProjectPermissions {
  return { ...storedPermissions(projectId), levelOverride: getProjectLevel(projectId) }
}

// ---------- Levels and global permissions ----------

const GLOBAL_KEY = 'permissions.global'
const levelKey = (projectId: string) => `permissions.level.${projectId}`
const LEVELS: PermissionLevel[] = ['free', 'workspace', 'ask']
const isLevel = (v: unknown): v is PermissionLevel => LEVELS.includes(v as PermissionLevel)

/** Default without stored values: "Frei im Arbeitsordner", all sensitive entries on (applies to new and existing installations). */
export function defaultGlobalPermissions(): GlobalPermissions {
  return {
    level: DEFAULT_PERMISSION_LEVEL,
    sensitive: Object.fromEntries(SENSITIVE_ITEMS.map((x) => [x.id, true])) as Record<SensitiveId, boolean>,
    autoAllow: [],
    allowedDirs: [],
    allowTools: [],
    websites: 'ask',
    webForms: 'ask',
    simulators: 'ask',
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
    websites: webPolicy(raw.websites) ?? base.websites,
    webForms: webPolicy(raw.webForms) ?? base.webForms,
    simulators: webPolicy(raw.simulators) ?? base.simulators,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null
  }
}

export function getGlobalPermissions(): GlobalPermissions {
  return cleanGlobal(getRepo().getSetting<Partial<GlobalPermissions> | null>(GLOBAL_KEY, null))
}

/** Only via the UI (IPC "permissions.global.save") or "allow everywhere" on a permission card. */
export function saveGlobalPermissions(patch: Partial<Omit<GlobalPermissions, 'updatedAt'>>, actor = 'user'): GlobalPermissions {
  const repo = getRepo()
  const cur = getGlobalPermissions()
  const next = cleanGlobal({ ...cur, ...patch, sensitive: { ...cur.sensitive, ...(patch.sensitive ?? {}) }, updatedAt: nowIso() })
  repo.setSetting(GLOBAL_KEY, next)
  repo.addEvent('permissions.global.changed', { actor, keys: Object.keys(patch) })
  // Have all projects reload (permissions overview, harness mapping)
  emitUi({ type: 'projects.changed' })
  return next
}

/** Level of the project if it differs from the global one (null = global). */
export function getProjectLevel(projectId: string): PermissionLevel | null {
  const v = getRepo().getSetting<unknown>(levelKey(projectId), null)
  return isLevel(v) ? v : null
}

/** Only via the UI (IPC "permissions.setLevel"). */
export function setProjectLevel(projectId: string, level: PermissionLevel | null): ProjectPermissions {
  const repo = getRepo()
  if (!repo.getProject(projectId)) throw new Error(t('Project not found'))
  if (level !== null && !isLevel(level)) throw new Error(t('Unknown permission level'))
  repo.setSetting(levelKey(projectId), level)
  repo.addEvent('permissions.changed', { actor: 'user', keys: ['level'], level }, projectId)
  emitUi({ type: 'project.updated', projectId })
  return getPermissions(projectId)
}

/** Effective permissions for checks and harness: project permissions + "allowed everywhere", with effective level and sensitive list. */
export function effectivePermissions(projectId: string): ProjectPermissions {
  const p = getPermissions(projectId)
  const g = getGlobalPermissions()
  const level = p.levelOverride ?? g.level
  const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])]
  return {
    ...p,
    autoAllow: merge(p.autoAllow, g.autoAllow),
    allowedDirs: merge(p.allowedDirs, g.allowedDirs),
    allowTools: merge(p.allowTools, g.allowTools),
    // Disabled tools of local connectors count as "reject" (the proxy blocks HTTP)
    denyTools: merge(p.denyTools ?? [], disabledToolKeys(projectId)),
    // "Unrestricted" promises everything without asking, including forms
    websites: level === 'free' ? 'allow' : (p.websites ?? g.websites),
    webForms: level === 'free' ? 'allow' : (p.webForms ?? g.webForms),
    simulators: level === 'free' ? 'allow' : (p.simulators ?? g.simulators),
    level,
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

/** "Always allow in this project" from a permission card. */
export function rememberPermission(projectId: string, remember: NonNullable<PermissionCheck['remember']>): ProjectPermissions {
  const next = applyRemember(storedPermissions(projectId), remember)
  return savePermissions(projectId, next, 'permission_card')
}

/** "Always allow – everywhere" from a permission card (command pattern, folder, tool; network stays per project). */
export function rememberPermissionGlobal(remember: NonNullable<PermissionCheck['remember']>): GlobalPermissions {
  if (remember.kind === 'network') throw new Error(t('Network can only be allowed per project'))
  const g = getGlobalPermissions()
  const lists = applyRemember({ ...defaultPermissions('global'), autoAllow: g.autoAllow, allowedDirs: g.allowedDirs, allowTools: g.allowTools }, remember)
  return saveGlobalPermissions({ autoAllow: lists.autoAllow, allowedDirs: lists.allowedDirs, allowTools: lists.allowTools }, 'permission_card')
}

/** "Always allow all websites" from a website card: opening and viewing in all projects; forms keep asking. */
export function rememberAllWebsites(projectId: string): void {
  saveGlobalPermissions({ websites: 'allow' }, 'permission_card')
  // The project of the card may differ from the global choice: the answer applies there too
  if (storedPermissions(projectId).websites === 'ask') savePermissions(projectId, { websites: null }, 'permission_card')
}

/** "Always allow for all projects" from a simulator card; devices started outside the app keep asking. */
export function rememberAllSimulators(projectId: string): void {
  saveGlobalPermissions({ simulators: 'allow' }, 'permission_card')
  if (storedPermissions(projectId).simulators === 'ask') savePermissions(projectId, { simulators: null }, 'permission_card')
}

/** Folders that are always allowed for a thread (project and thread work folders). */
export function permissionContext(projectId: string, threadId: string | null): PermissionContext {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  const thread = threadId ? repo.getThread(threadId) : null
  const roots = [project?.path, thread?.worktreePath].filter((x): x is string => !!x)
  return { roots, cwd: thread?.worktreePath ?? project?.path ?? process.cwd(), readRoots: [skillsRoot()] }
}

/** For adapters: permissions if the context is set up (not in pure parser tests) – otherwise null. */
export function permissionsForRun(projectId: string): ProjectPermissions | null {
  try {
    getCtx()
    return effectivePermissions(projectId)
  } catch {
    return null
  }
}
