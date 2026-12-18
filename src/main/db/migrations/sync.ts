// Migrationen für Speicherort/Sync (src/main/sync/). Nur anhängen, nie einen Eintrag ändern.
// Legt nur leere Tabellen an: vorhandene Daten bleiben unberührt, „Nur lokal“ verhält sich wie bisher.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    name: 'sync-1-objects',
    sql: `
      -- Was dieses Gerät mit dem Server abgleicht. Schlüssel liegen hier nur verschlossen (wrapped_key mit dem
      -- Raum-Schlüssel, der wiederum nur für die Person verschlossen ist); nie im Klartext.
      CREATE TABLE IF NOT EXISTS sync_objects (
        object_id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        local_kind TEXT NOT NULL,
        local_id TEXT NOT NULL,
        wrapped_key TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS sync_objects_local ON sync_objects(local_kind, local_id);
      -- Welche Fassung jedes Datensatzes schon beim Server liegt (gesendet oder von dort geholt): nur Prüfsummen
      CREATE TABLE IF NOT EXISTS sync_pushed (
        object_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        hash TEXT NOT NULL,
        -- Zeitpunkt, zu dem diese Fassung hochgeladen wurde (vom ändernden Gerät gesetzt): spätere Fassung gewinnt
        at TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (object_id, record_id)
      );
    `
  }
]
