// Eigene Migrationen für Phase 3: Arbeitsorte Docker und SSH.
// Nur anhängen, nie einen Eintrag ändern; name ist eindeutig und dauerhaft.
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
