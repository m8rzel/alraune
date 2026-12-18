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
  },
  {
    // Koordinator je Projekt mit frei wählbarer Harness und Aufwand. Bisher war er fest Claude Code: wer schon ein
    // Koordinator-Modell gesetzt hatte, behält Claude Code; alle anderen folgen dem globalen Standard (NULL).
    name: 'projects-2-coordinator-harness',
    sql: `
      ALTER TABLE projects ADD COLUMN coordinator_harness TEXT;
      ALTER TABLE projects ADD COLUMN coordinator_effort TEXT;
      UPDATE projects SET coordinator_harness = 'claude-code' WHERE coordinator_model IS NOT NULL;
    `
  },
  {
    // Sperre je Thread: Chats ohne Projekt ziehen einzeln auf ein anderes Gerät um (Projekte sperren als Ganzes).
    name: 'projects-3-thread-lock',
    sql: `
      ALTER TABLE threads ADD COLUMN locked_by_device TEXT;
      ALTER TABLE threads ADD COLUMN locked_at TEXT;
    `
  }
]
