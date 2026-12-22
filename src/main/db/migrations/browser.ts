// Own migrations for phase 3: built-in browser window and app control via accessibility (scaffold).
// Only append, never change an entry; name is unique and permanent.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    // Permanent permission per project and website ("always for this project")
    name: 'browser-1-origin-grants',
    sql: `
      CREATE TABLE IF NOT EXISTS browser_origin_grants (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        site TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT,
        PRIMARY KEY (project_id, site)
      );
    `
  },
  {
    // App control: permanent permission per project and app ("always for this project"); app = bundle ID or name in lowercase
    name: 'browser-2-app-control-grants',
    sql: `
      CREATE TABLE IF NOT EXISTS app_control_grants (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        app TEXT NOT NULL,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT,
        PRIMARY KEY (project_id, app)
      );
    `
  }
]
