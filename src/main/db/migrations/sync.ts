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
  },
  {
    name: 'sync-2-files',
    sql: `
      -- Ausdrücklich angehängte Dateien abgeglichener Projekte: verschlüsselt in Teilen beim Server (docs/CRYPTO.md).
      -- up: eigene Datei wird hochgeladen; down: Datei eines anderen Geräts bzw. einer anderen Person wird geholt.
      -- file_key ist der Schlüssel der Datei (steht genauso verschlossen in der Nachricht, die mit dem Projekt abgeglichen wird).
      CREATE TABLE IF NOT EXISTS sync_files (
        blob_id TEXT PRIMARY KEY,
        direction TEXT NOT NULL,
        project_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        -- up: Quelldatei im Anhang-Ordner; down: Zielpfad nach dem Holen
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        size INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        file_key TEXT NOT NULL,
        part_size INTEGER NOT NULL,
        parts INTEGER NOT NULL,
        done_parts INTEGER NOT NULL DEFAULT 0,
        -- pending · done · cancelled · failed · skipped
        state TEXT NOT NULL,
        error TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sync_files_message ON sync_files(message_id);
      CREATE UNIQUE INDEX IF NOT EXISTS sync_files_source ON sync_files(direction, message_id, path);
    `
  },
  {
    name: 'sync-3-collab',
    sql: `
      -- Gleichzeitiges Bearbeiten (Yjs): Stand je Doc/Design und Objekt. state = ganzes Yjs-Dokument (lokal, Klartext wie
      -- der übrige Inhalt der Datenbank); stamp/content_hash: zuletzt übernommener lokaler Stand
      CREATE TABLE IF NOT EXISTS sync_crdt (
        object_id TEXT NOT NULL,
        doc_key TEXT NOT NULL,
        state BLOB NOT NULL,
        stamp TEXT NOT NULL DEFAULT '',
        content_hash TEXT NOT NULL DEFAULT '',
        dirty INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (object_id, doc_key)
      );
      -- Eigene, noch nicht hochgeladene Yjs-Änderungen
      CREATE TABLE IF NOT EXISTS sync_crdt_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        object_id TEXT NOT NULL,
        doc_key TEXT NOT NULL,
        body BLOB NOT NULL
      );
      -- Log-Einträge (Kennung, seq), die in diesem Stand stecken: Grundlage fürs Verdichten
      CREATE TABLE IF NOT EXISTS sync_crdt_entries (
        object_id TEXT NOT NULL,
        doc_key TEXT NOT NULL,
        entry_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        PRIMARY KEY (object_id, entry_id)
      );
      CREATE INDEX IF NOT EXISTS sync_crdt_entries_doc ON sync_crdt_entries(object_id, doc_key, seq);
    `
  },
  {
    name: 'sync-4-design-assets',
    sql: `
      -- Dateien von Designs (Bilder, Schriften …) im Abgleich: je Design und Pfad im Versionsordner die Prüfsumme und der
      -- Verweis auf die verschlüsselte Datei beim Server (Schlüssel wie in sync_files). stat = Größe:Änderungszeit der
      -- Datei, als sie gehasht wurde; leer = vom Abgleich erwartet, aber noch nicht hier (wird geholt, Platzhalter).
      CREATE TABLE IF NOT EXISTS sync_design_assets (
        artifact_id TEXT NOT NULL,
        path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        size INTEGER NOT NULL,
        stat TEXT NOT NULL DEFAULT '',
        blob_id TEXT NOT NULL,
        file_key TEXT NOT NULL,
        part_size INTEGER NOT NULL,
        PRIMARY KEY (artifact_id, path)
      );
      CREATE INDEX IF NOT EXISTS sync_design_assets_sha ON sync_design_assets(sha256);
    `
  },
  {
    name: 'sync-5-share-pieces',
    sql: `
      -- Einzeln geteilte Stücke (Artefakt, Doc, Chat): je Stück ein verstecktes Hüll-Projekt mit eigenem Sync-Objekt und
      -- eigenem Inhalts-Schlüssel (sync/pieces.ts). origin_id = wo das Stück vorher lag (Projekt oder „Ohne Projekt“),
      -- so wie es im verschlüsselten Projekt-Datensatz steht; angezeigt wird es dort, sonst unter „Ohne Projekt“.
      CREATE TABLE IF NOT EXISTS share_pieces (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        item_id TEXT NOT NULL,
        origin_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS share_pieces_item ON share_pieces(kind, item_id);
    `
  },
  {
    name: 'sync-6-share-pieces-trusted',
    sql: `
      -- origin_id einer Hülle gilt nur, wenn sie von mir stammt (selbst angelegt oder aus meinem privaten Bereich
      -- angekommen). Geteilte Stücke stehen beim Empfänger immer unter „Ohne Projekt“ – sonst blendete ein Absender sein
      -- Stück in ein Projekt ein, das beide haben (z. B. ein gemeinsam geteiltes).
      ALTER TABLE share_pieces ADD COLUMN trusted INTEGER NOT NULL DEFAULT 1;
      -- Auf diesem Gerät angelegt und noch nie abgeglichen (pieces.ts createHull setzt 1, das erste Sync-Objekt setzt 0):
      -- nur solche Hüllen räumt der Start auf. Alle anderen bleiben, auch wenn das Sync-Objekt später fehlt (Abmelden,
      -- Verlassen) – dann als lokale Kopie.
      ALTER TABLE share_pieces ADD COLUMN local INTEGER NOT NULL DEFAULT 0;
      -- Hüllen aus der Zeit davor, die schon abgeglichen werden (können empfangen sein): sicherheitshalber „Ohne Projekt“
      UPDATE share_pieces SET trusted = 0 WHERE project_id IN (SELECT local_id FROM sync_objects WHERE local_kind = 'project');
    `
  }
]
