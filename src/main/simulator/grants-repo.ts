// Lasting device permissions per project (table simulator_device_grants). No Electron, testable.
import type { SimGrant } from '@shared/api/simulator'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import { effectivePermissions } from '../permissions/store'

interface GrantRow {
  project_id: string
  udid: string
  label: string
  created_at: string
  created_by: string | null
}

export function hasSimGrant(projectId: string, udid: string): boolean {
  return !!getRepo().db.prepare('SELECT 1 FROM simulator_device_grants WHERE project_id = ? AND udid = ?').get(projectId, udid)
}

/** Lasting permission for a device: stored for this one, or simulators allowed by setting or level. Never enough for a run started outside the app. */
export function simAllowed(projectId: string, udid: string): boolean {
  if (hasSimGrant(projectId, udid)) return true
  // Without readable permissions, ask as a precaution
  try {
    return effectivePermissions(projectId).simulators === 'allow'
  } catch {
    return false
  }
}

export function addSimGrant(projectId: string, udid: string, label: string, createdBy: string | null): void {
  getRepo()
    .db.prepare('INSERT OR IGNORE INTO simulator_device_grants (project_id, udid, label, created_at, created_by) VALUES (?, ?, ?, ?, ?)')
    .run(projectId, udid, label, nowIso(), createdBy)
}

export function listSimGrants(projectId: string): SimGrant[] {
  const rows = getRepo().db.prepare('SELECT * FROM simulator_device_grants WHERE project_id = ? ORDER BY label').all(projectId) as GrantRow[]
  return rows.map((r) => ({ projectId: r.project_id, udid: r.udid, label: r.label, createdAt: r.created_at, createdBy: r.created_by }))
}

export function deleteSimGrant(projectId: string, udid: string): void {
  getRepo().db.prepare('DELETE FROM simulator_device_grants WHERE project_id = ? AND udid = ?').run(projectId, udid)
}
