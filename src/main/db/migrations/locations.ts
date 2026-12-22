// Own migrations for phase 3: Docker and SSH locations.
// Only append, never change an entry; name is unique and permanent.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    name: 'locations-1-checks-containers',
    sql: `
      CREATE TABLE IF NOT EXISTS location_checks (
        project_id TEXT NOT NULL,
        location TEXT NOT NULL,
        result_json TEXT NOT NULL,
        checked_at TEXT NOT NULL,
        PRIMARY KEY (project_id, location)
      );
      CREATE TABLE IF NOT EXISTS location_containers (
        container TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        image TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `
  }
]
