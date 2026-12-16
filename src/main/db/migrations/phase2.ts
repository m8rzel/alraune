// Eigene Migrationen für Phase 2: Rechte je Projekt, Kontingente, Modell/Aufwand und Harness-Wechsel im Thread.
// Nur anhängen, nie einen Eintrag ändern; name ist eindeutig und dauerhaft.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    name: 'phase2-1-permissions-sessions',
    sql: `
      CREATE TABLE IF NOT EXISTS project_permissions (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS thread_sessions (
        thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        harness TEXT NOT NULL,
        session_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (thread_id, harness)
      );
      CREATE TABLE IF NOT EXISTS harness_quota (
        harness TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `
  }
]
