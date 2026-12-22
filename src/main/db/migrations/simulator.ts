// Migrations of the simulator (src/main/simulator). Only append, never change an entry; name is unique and permanent.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    // Lasting permission per project and simulator device ("always for this project")
    name: 'simulator-1-device-grants',
    sql: `
      CREATE TABLE IF NOT EXISTS simulator_device_grants (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        udid TEXT NOT NULL,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT,
        PRIMARY KEY (project_id, udid)
      );
    `
  }
]
