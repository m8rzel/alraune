// Eigene Migrationen für Phase 3: eingebautes Browser-Fenster und App-Steuerung per Bedienungshilfen (Gerüst).
// Nur anhängen, nie einen Eintrag ändern; name ist eindeutig und dauerhaft.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    // Dauerhafte Erlaubnis je Projekt und Website ("immer für dieses Projekt")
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
    // App-Steuerung: dauerhafte Erlaubnis je Projekt und App ("immer für dieses Projekt"); app = Bundle-ID oder Name klein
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
