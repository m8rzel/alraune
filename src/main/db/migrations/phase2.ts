// Own migrations for phase 2: permissions per project, quotas, model/effort and harness switch in the thread.
// Only append, never change an entry; name is unique and permanent.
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
