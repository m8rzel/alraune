// Eigene Migrationen für Phase 4: Bibliothek, Docs, geplante Aufgaben, Connectors.
// Nur anhängen, nie einen Eintrag ändern; name ist eindeutig und dauerhaft.
import type { FeatureMigration } from './types'

export const migrations: FeatureMigration[] = [
  {
    name: 'hub-1-library-docs-schedules-connectors',
    sql: `
  CREATE TABLE hub_artifact_meta (
    artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    origin_url TEXT
  );

  CREATE TABLE hub_artifact_versions (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX hub_artifact_versions_nr ON hub_artifact_versions(artifact_id, version);

  CREATE TABLE hub_artifact_comments (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    body TEXT NOT NULL,
    delivered_to TEXT,
    thread_id TEXT,
    error TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX hub_artifact_comments_art ON hub_artifact_comments(artifact_id, created_at);

  CREATE TABLE hub_docs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX hub_docs_project ON hub_docs(project_id, updated_at);

  CREATE TABLE hub_doc_versions (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL REFERENCES hub_docs(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    author TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX hub_doc_versions_nr ON hub_doc_versions(doc_id, version);

  CREATE TABLE hub_doc_comments (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL REFERENCES hub_docs(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    quote TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    thread_id TEXT,
    sent_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX hub_doc_comments_doc ON hub_doc_comments(doc_id, created_at);

  CREATE TABLE hub_schedules (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    frequency TEXT NOT NULL,
    time TEXT NOT NULL,
    weekdays TEXT NOT NULL DEFAULT '[]',
    mode TEXT NOT NULL,
    prompt TEXT NOT NULL,
    harness TEXT,
    model TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    next_run_at TEXT,
    last_run_at TEXT,
    last_thread_id TEXT,
    last_status TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE hub_connectors (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    transport TEXT NOT NULL,
    url TEXT,
    command TEXT,
    args TEXT NOT NULL DEFAULT '[]',
    enabled INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'unknown',
    status_detail TEXT,
    tools TEXT NOT NULL DEFAULT '[]',
    checked_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- Werte von Kopfzeilen/Umgebung getrennt von der Konfiguration, verschlüsselt (Schlüsselbund über safeStorage).
  CREATE TABLE hub_connector_secrets (
    connector_id TEXT NOT NULL REFERENCES hub_connectors(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    value_enc TEXT NOT NULL,
    PRIMARY KEY (connector_id, kind, key)
  );
  `
  },
  {
    // OAuth für entfernte Connectors: Art der Anmeldung und nicht geheime Angaben (Ablauf, Aussteller, eigene Client-ID).
    // Token und Client-Daten liegen verschlüsselt in hub_connector_secrets (kind 'oauth').
    name: 'hub-2-connector-oauth',
    sql: `
  ALTER TABLE hub_connectors ADD COLUMN auth TEXT NOT NULL DEFAULT 'none';
  ALTER TABLE hub_connectors ADD COLUMN auth_meta TEXT NOT NULL DEFAULT '{}';
  `
  },
  {
    // Bereich je Connector: scope 'all' (alle Projekte, Standard – bestehende bleiben überall aktiv) oder 'only'
    // (nur die Projekte mit mode 'only'). Bei 'all' kann ein Projekt ihn mit mode 'off' abschalten.
    // „Ohne Projekt“ (prj_inbox) zählt wie ein Projekt. Zeilen verschwinden mit Connector oder Projekt.
    name: 'hub-3-connector-scopes',
    sql: `
  ALTER TABLE hub_connectors ADD COLUMN scope TEXT NOT NULL DEFAULT 'all';
  CREATE TABLE hub_connector_scopes (
    connector_id TEXT NOT NULL REFERENCES hub_connectors(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,
    PRIMARY KEY (connector_id, project_id)
  );
  `
  },
  {
    // Werkzeug-Schalter (abgeschaltete Werkzeuge: Harness sieht sie nicht, Aufrufe gesperrt) und Harness-Auswahl
    // (Harnesses, die den Connector nicht bekommen). tools speichert ab jetzt Werkzeug-Infos statt nur Namen.
    name: 'hub-4-connector-tools-harnesses',
    sql: `
  ALTER TABLE hub_connectors ADD COLUMN disabled_tools TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE hub_connectors ADD COLUMN off_harnesses TEXT NOT NULL DEFAULT '[]';
  `
  },
  {
    // Skills: Dateien unter <dataDir>/skills/<name>/, hier nur Herkunft und Schalter
    name: 'hub-5-skills',
    sql: `
  CREATE TABLE hub_skills (
    name TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    source TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    off_harnesses TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `
  },
  {
    // Plugins (Format von Claude Code) und Marktplätze: Dateien unter <dataDir>/plugins bzw. <dataDir>/marketplaces
    name: 'hub-6-plugins',
    sql: `
  CREATE TABLE hub_marketplaces (
    name TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    origin TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE hub_plugins (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    marketplace TEXT NOT NULL,
    version TEXT,
    description TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    off_harnesses TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `
  },
  {
    // Kommentar-Pins auf Design-Boards (Stelle im Board, Element als Hinweis) und Erledigt-Status.
    // Alte Kommentare: ohne Pin, offen.
    name: 'hub-7-comment-pins',
    sql: `
  ALTER TABLE hub_artifact_comments ADD COLUMN board_id TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN anchor TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN target TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN x REAL;
  ALTER TABLE hub_artifact_comments ADD COLUMN y REAL;
  ALTER TABLE hub_artifact_comments ADD COLUMN resolved_at TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN resolution TEXT;
  `
  },
  {
    // Antworten am Pin (Faden, auch von der Harness) und gesammelte Kommentare, die erst gebündelt rausgehen
    name: 'hub-8-comment-threads',
    sql: `
  ALTER TABLE hub_artifact_comments ADD COLUMN parent_id TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN author TEXT NOT NULL DEFAULT 'user';
  ALTER TABLE hub_artifact_comments ADD COLUMN draft INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX IF NOT EXISTS idx_hub_artifact_comments_parent ON hub_artifact_comments(parent_id);
  `
  },
  {
    // Wer eine Version angelegt hat („Du“, Harness-Name, „Koordinator“); alte Versionen: unbekannt
    name: 'hub-9-version-author',
    sql: `
  ALTER TABLE hub_artifact_versions ADD COLUMN author TEXT;
  `
  },
  {
    // Herkunft eines Connectors (MCP-Registry, selbst angelegt, aus Claude Code/Codex …, anderes Gerät); alte: unbekannt
    name: 'hub-10-connector-origin',
    sql: `
  ALTER TABLE hub_connectors ADD COLUMN origin TEXT NOT NULL DEFAULT '{}';
  `
  },
  {
    // Kommentare abgleichen (sync/comments.ts): Autor (Konto, E-Mail, Signatur), Bearbeiten, wer zuletzt erledigt/geöffnet
    // hat (state_*; state_at = Status wurde je gesetzt), Antworten an Doc-Kommentaren, Löschvermerke. Alte: ohne Autor = eigene.
    name: 'hub-11-comment-sync',
    sql: `
  ALTER TABLE hub_artifact_comments ADD COLUMN author_account TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN author_email TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN author_sig TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN edited_at TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN state_by TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN state_sig TEXT;
  ALTER TABLE hub_artifact_comments ADD COLUMN state_at TEXT;
  ALTER TABLE hub_doc_comments ADD COLUMN parent_id TEXT;
  ALTER TABLE hub_doc_comments ADD COLUMN author_account TEXT;
  ALTER TABLE hub_doc_comments ADD COLUMN author_email TEXT;
  ALTER TABLE hub_doc_comments ADD COLUMN author_sig TEXT;
  ALTER TABLE hub_doc_comments ADD COLUMN edited_at TEXT;
  ALTER TABLE hub_doc_comments ADD COLUMN state_by TEXT;
  ALTER TABLE hub_doc_comments ADD COLUMN state_sig TEXT;
  ALTER TABLE hub_doc_comments ADD COLUMN state_at TEXT;
  CREATE TABLE hub_comment_tombstones (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    doc_key TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    by_account TEXT,
    sig TEXT
  );
  CREATE INDEX hub_comment_tombstones_project ON hub_comment_tombstones(project_id);
  `
  },
  {
    name: 'hub-12-artifact-store',
    sql: `
  -- Speicher von Live-Artefakten (src/main/runtime/datastore.ts): ein Datensatz je Pfad <sammlung>/<id>[/<sammlung>/<id>…].
  -- value ist JSON {data, owner, by, at}; scope: 'store' oder 'storeadmin' (getrennte Yjs-Dokumente, docs/CRYPTO.md).
  CREATE TABLE artifact_store (
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'store',
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (artifact_id, path)
  );
  CREATE INDEX artifact_store_scope ON artifact_store(artifact_id, scope);
  `
  },
  {
    name: 'hub-13-schedule-interval-followup',
    sql: `
  -- Geplante Aufgaben: alle N Minuten (frequency 'interval') und Nachricht an einen bestehenden Thread (mode 'followup'),
  -- z. B. aus einem Chat angelegt („prüfe alle 10 Minuten …“). created_by: wer angelegt hat (thread:<id>, coordinator).
  ALTER TABLE hub_schedules ADD COLUMN interval_minutes INTEGER;
  ALTER TABLE hub_schedules ADD COLUMN target_thread_id TEXT;
  ALTER TABLE hub_schedules ADD COLUMN created_by TEXT;
  `
  }
]
