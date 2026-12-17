// Migrationen für Projekt-Werkzeuge (angeheftete Dateien). Nur anhängen, nie einen Eintrag ändern.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    // Angeheftete Dateien je Projekt: Pfad relativ zum Projektordner (nach realpath geprüft), wandert beim Gerätewechsel mit.
    name: 'projects-1-pins',
    sql: `
      CREATE TABLE IF NOT EXISTS project_pins (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, path)
      );
    `
  }
]
