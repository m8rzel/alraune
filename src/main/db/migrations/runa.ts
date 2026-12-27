// Runa (src/main/runa): mandates per project and her diary.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    name: 'runa-1-mandates',
    sql: `
  CREATE TABLE runa_mandates (
    project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    persona TEXT NOT NULL DEFAULT '',
    tone TEXT NOT NULL,
    goal TEXT NOT NULL,
    done TEXT NOT NULL DEFAULT '[]',
    rights TEXT NOT NULL,
    max_rounds INTEGER NOT NULL,
    round INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    note TEXT NOT NULL DEFAULT '',
    -- State of the project at the last look: unchanged = no model run
    fingerprint TEXT,
    last_look_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE runa_log (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    -- 1 = a model run on her own (counts toward the daily limit)
    own_run INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX runa_log_created ON runa_log(created_at);
  `
  },
  {
    name: 'runa-2-met',
    // Which points of the done list were proven at her last look (JSON list of booleans)
    sql: `ALTER TABLE runa_mandates ADD COLUMN met TEXT NOT NULL DEFAULT '[]';`
  }
]
