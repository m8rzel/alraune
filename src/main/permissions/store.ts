// Projekt-Rechte speichern und lesen (Tabelle project_permissions, JSON je Projekt).
import type { ProjectPermissions } from '@shared/api/phase2'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { nowIso } from '../db/db'
import { applyRemember, defaultPermissions, normalizePatterns, type PermissionContext } from './rules'
import type { PermissionCheck } from '@shared/api/phase2'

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

export function getPermissions(projectId: string): ProjectPermissions {
  const row = getRepo().db.prepare('SELECT data, updated_at FROM project_permissions WHERE project_id = ?').get(projectId) as Row | undefined
  if (!row) return defaultPermissions(projectId)
  try {
    return clean(projectId, JSON.parse(row.data), row.updated_at)
  } catch {
    return defaultPermissions(projectId)
  }
}

export function savePermissions(projectId: string, patch: Partial<Omit<ProjectPermissions, 'projectId' | 'updatedAt'>>, actor = 'user'): ProjectPermissions {
  const repo = getRepo()
  if (!repo.getProject(projectId)) throw new Error('Projekt nicht gefunden')
  const cur = getPermissions(projectId)
  const now = nowIso()
  const next = clean(projectId, { ...cur, ...patch }, now)
  const { projectId: _p, updatedAt: _u, ...data } = next
  repo.db
    .prepare('INSERT INTO project_permissions (project_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(project_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
    .run(projectId, JSON.stringify(data), now)
  repo.addEvent('permissions.changed', { actor, keys: Object.keys(patch) }, projectId)
  emitUi({ type: 'project.updated', projectId })
  return next
}

/** „Immer erlauben in diesem Projekt“ von einer Rechtekarte. */
export function rememberPermission(projectId: string, remember: NonNullable<PermissionCheck['remember']>): ProjectPermissions {
  const next = applyRemember(getPermissions(projectId), remember)
  return savePermissions(projectId, next, 'permission_card')
}

/** Ordner, die für einen Thread immer erlaubt sind (Projekt- und Thread-Arbeitsordner). */
export function permissionContext(projectId: string, threadId: string | null): PermissionContext {
  const repo = getRepo()
  const project = repo.getProject(projectId)
  const thread = threadId ? repo.getThread(threadId) : null
  const roots = [project?.path, thread?.worktreePath].filter((x): x is string => !!x)
  return { roots, cwd: thread?.worktreePath ?? project?.path ?? process.cwd() }
}

/** Für Adapter: Rechte, falls der Kontext steht (in reinen Parser-Tests nicht) – sonst null. */
export function permissionsForRun(projectId: string): ProjectPermissions | null {
  try {
    getCtx()
    return getPermissions(projectId)
  } catch {
    return null
  }
}
