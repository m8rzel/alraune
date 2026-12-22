// Store of the persistent website permissions (table browser_origin_grants). Without Electron, testable.
import type { BrowserOriginGrant } from '@shared/api/browser'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import type { GrantStore } from './origins'

interface GrantRow {
  project_id: string
  site: string
  created_at: string
  created_by: string | null
}

export const sqliteGrantStore: GrantStore = {
  hasGrant(projectId, site) {
    return !!getRepo().db.prepare('SELECT 1 FROM browser_origin_grants WHERE project_id = ? AND site = ?').get(projectId, site)
  },
  addGrant(projectId, site, createdBy) {
    getRepo()
      .db.prepare('INSERT OR IGNORE INTO browser_origin_grants (project_id, site, created_at, created_by) VALUES (?, ?, ?, ?)')
      .run(projectId, site, nowIso(), createdBy)
  }
}

export function listGrants(projectId: string): BrowserOriginGrant[] {
  const rows = getRepo().db.prepare('SELECT * FROM browser_origin_grants WHERE project_id = ? ORDER BY site').all(projectId) as GrantRow[]
  return rows.map((r) => ({ projectId: r.project_id, site: r.site, createdAt: r.created_at, createdBy: r.created_by }))
}

export function revokeGrant(projectId: string, site: string): void {
  getRepo().db.prepare('DELETE FROM browser_origin_grants WHERE project_id = ? AND site = ?').run(projectId, site)
}
