// Store of the persistent website permissions (table browser_origin_grants). Without Electron, testable.
import type { BrowserOriginGrant } from '@shared/api/browser'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import { effectivePermissions } from '../permissions/store'
import type { GrantStore } from './origins'

interface GrantRow {
  project_id: string
  site: string
  created_at: string
  created_by: string | null
}

const deniedKey = (windowKey: string) => `browser.denied.${windowKey}`
const deniedSites = (windowKey: string): string[] => {
  const v = getRepo().getSetting<unknown>(deniedKey(windowKey), [])
  return Array.isArray(v) ? v.map(String) : []
}

export const sqliteGrantStore: GrantStore = {
  hasGrant(projectId, site) {
    return !!getRepo().db.prepare('SELECT 1 FROM browser_origin_grants WHERE project_id = ? AND site = ?').get(projectId, site)
  },
  addGrant(projectId, site, createdBy) {
    getRepo()
      .db.prepare('INSERT OR IGNORE INTO browser_origin_grants (project_id, site, created_at, created_by) VALUES (?, ?, ?, ?)')
      .run(projectId, site, nowIso(), createdBy)
  },
  allowsAll(projectId) {
    // Without readable permissions, ask as a precaution
    try {
      return effectivePermissions(projectId).websites === 'allow'
    } catch {
      return false
    }
  },
  isDenied: (windowKey, site) => deniedSites(windowKey).includes(site),
  setDenied(windowKey, site, denied) {
    const cur = deniedSites(windowKey)
    if (cur.includes(site) === denied) return
    getRepo().setSetting(deniedKey(windowKey), denied ? [...cur, site] : cur.filter((s) => s !== site))
  }
}

export function listGrants(projectId: string): BrowserOriginGrant[] {
  const rows = getRepo().db.prepare('SELECT * FROM browser_origin_grants WHERE project_id = ? ORDER BY site').all(projectId) as GrantRow[]
  return rows.map((r) => ({ projectId: r.project_id, site: r.site, createdAt: r.created_at, createdBy: r.created_by }))
}

export function revokeGrant(projectId: string, site: string): void {
  getRepo().db.prepare('DELETE FROM browser_origin_grants WHERE project_id = ? AND site = ?').run(projectId, site)
}
